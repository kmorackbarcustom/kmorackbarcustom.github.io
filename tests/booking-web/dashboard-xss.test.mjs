import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const dashboardHtml = await readFile(new URL('../../bookingdashboard.html', import.meta.url), 'utf8');

function extractFunction(source, signature, nextMarker) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `missing ${signature}`);
  const end = source.indexOf(nextMarker, start);
  assert.notEqual(end, -1, `missing end marker ${nextMarker}`);
  return source.slice(start, end).trimEnd();
}

function makeButton(attributes, tagName) {
  const button = {
    tagName,
    dataset: {},
    listeners: {},
    disabled: /\sdisabled(?:\s|$)/i.test(attributes),
    addEventListener(type, callback) { this.listeners[type] = callback; }
  };
  for (const [, key, value] of attributes.matchAll(/\b(data-[\w-]+)="([^"]*)"/g)) {
    const datasetKey = key.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
    button.dataset[datasetKey] = value
      .replace(/&quot;/g, '"').replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  }
  return button;
}

function makeList() {
  return {
    html: '',
    buttons: [],
    images: [],
    set innerHTML(html) {
      this.html = html;
      this.buttons = [...html.matchAll(/<button\b([^>]*)>/gi)].map(match => makeButton(match[1], 'button'));
      this.images = [...html.matchAll(/<img\b([^>]*)>/gi)].map(match => makeButton(match[1], 'img'));
    },
    get innerHTML() { return this.html; },
    querySelectorAll(selector) {
      if (selector === '.booking-img-thumb[data-src]') return this.images.filter(image => image.dataset.src !== undefined);
      if (selector === '[data-action="lightbox"]') return this.images.filter(image => image.dataset.action === 'lightbox');
      if (selector === '[data-action="status"], [data-action="cancel"]') {
        return this.buttons.filter(button => ['status', 'cancel'].includes(button.dataset.action));
      }
      return [];
    }
  };
}

function renderDashboardBooking(booking, overrides = {}) {
  const list = makeList();
  const calls = { status: [], cancel: [], lightbox: [] };
  const context = {
    allBookings: [booking], currentFilter: 'all',
    document: { getElementById: () => list },
    getProductionBadgeClass: () => 'pending', formatDate: () => 'date',
    resolveBookingImageSrc: async () => null,
    openLightboxForBooking: (...args) => calls.lightbox.push(args),
    updateStatus: (...args) => calls.status.push(args),
    cancelBooking: (...args) => calls.cancel.push(args),
    Number, Date, console,
    ...overrides
  };
  const escape = extractFunction(dashboardHtml, 'function escapeHtml(value)', 'function formatMoney(value)');
  const money = extractFunction(dashboardHtml, 'function formatMoney(value)', 'function renderCartMeta(meta, total)');
  const cart = extractFunction(dashboardHtml, 'function renderCartMeta(meta, total)', '// Fetch Bookings');
  const actions = extractFunction(dashboardHtml, 'function getActionButtons(booking)', '// Update Status');
  const render = extractFunction(dashboardHtml, 'function renderBookings()', '// Get Badge Class');
  context.PLACEHOLDER_IMG = 'placeholder';
  vm.runInNewContext(`${escape}\n${money}\n${cart}\n${actions}\n${render}\nrenderBookings();`, context);
  return { html: list.innerHTML, list, calls, context, escapeHtml: context.escapeHtml };
}

function booking(overrides = {}) {
  return {
    id: 123, job_id: 'KLI-1', production_status: 'กำลังทำ', customer_name: 'สมชาย',
    phone: '0000000000', brand: 'Honda', model: 'ADV', product: 'Rack',
    appointment_date: '2026-12-01', pickup_date: '2026-12-03', images: [], cart_meta: null,
    ...overrides
  };
}

const payload = '<img src=x onerror="window.__x=1">';

test('booking dashboard escapes each customer controlled text field', () => {
  for (const field of ['job_id', 'production_status', 'customer_name', 'phone', 'brand', 'model', 'product']) {
    const { html, escapeHtml } = renderDashboardBooking(booking({ [field]: payload }));
    assert.ok(html.includes(escapeHtml(payload)), `${field} stays visible as encoded text`);
    assert.ok(!html.includes(payload), `${field} is not emitted as markup`);
  }
  assert.doesNotMatch(renderDashboardBooking(booking()).html, /onclick\s*=/i);
});

test('booking images and booking IDs use escaped data attributes without inline handlers', () => {
  const imageUrl = '" onerror="window.__x=1';
  const bookingId = '123" onclick="window.__x=1';
  const { html, escapeHtml } = renderDashboardBooking(booking({ id: bookingId, images: [imageUrl] }));
  assert.ok(html.includes(`data-src="${escapeHtml(imageUrl)}"`));
  assert.ok(html.includes(`data-booking-id="${escapeHtml(bookingId)}"`));
  assert.doesNotMatch(html, /\bonclick\s*=\s*["']/i);
});

test('renderCartMeta escapes customer controlled cart names in the rendered card', () => {
  const cartName = '<svg onload="window.__x=1">';
  const { html, escapeHtml } = renderDashboardBooking(booking({
    cart_meta: { items: [{ name: cartName, quantity: 1, subtotal: 50 }] }, estimated_total: 50
  }));
  assert.ok(html.includes(escapeHtml(cartName)));
  assert.ok(!html.includes(cartName));
});

test('status and cancel listeners pass the numeric booking ID and original status', () => {
  const { list, calls, context } = renderDashboardBooking(booking());
  const statusButtons = list.buttons.filter(item => item.dataset.action === 'status');
  assert.equal(statusButtons.find(item => item.dataset.status === 'กำลังทำ').disabled, true);
  for (const button of statusButtons.filter(item => !item.disabled)) {
    button.listeners.click();
  }
  list.buttons.find(item => item.dataset.action === 'cancel').listeners.click();
  assert.deepEqual(calls.status, [[123, 'รอเริ่มงาน'], [123, 'เสร็จ']]);
  assert.deepEqual(calls.cancel, [[123]]);

  context.renderBookings();
  const refreshedButtons = list.buttons.filter(item => item.dataset.action === 'status' && !item.disabled);
  refreshedButtons[0].listeners.click();
  assert.deepEqual(calls.status.at(-1), [123, 'รอเริ่มงาน'], 'a rerender binds one working listener per button');
});

test('lightbox listener passes the numeric booking ID and image index', () => {
  const { list, calls } = renderDashboardBooking(booking({ images: ['https://example.test/a.jpg', 'https://example.test/b.jpg'] }));
  list.images[1].listeners.click();
  assert.deepEqual(calls.lightbox, [[123, 1]]);
});
