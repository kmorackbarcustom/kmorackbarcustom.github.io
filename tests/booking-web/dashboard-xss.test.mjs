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
    addEventListener(type, callback) {
      (this.listeners[type] ??= []).push(callback);
    },
    click() {
      for (const callback of this.listeners.click ?? []) callback();
    }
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
  const { html, list, escapeHtml } = renderDashboardBooking(booking({ id: bookingId, images: [imageUrl] }));
  assert.ok(html.includes(`data-src="${escapeHtml(imageUrl)}"`));
  const bookingIdAttributes = [...html.matchAll(/\bdata-booking-id="([^"]*)"/g)].map(match => match[1]);
  assert.equal(bookingIdAttributes.length, 5, 'image, three status buttons, and cancel each carry the booking ID');
  assert.deepEqual(bookingIdAttributes, Array(5).fill(escapeHtml(bookingId)));
  assert.ok(!html.includes(bookingId), 'the raw booking ID is absent from rendered HTML');
  assert.equal(list.images.length, 1);
  assert.doesNotMatch(html, /\bonclick\s*=\s*["']/i);
});

test('renderCartMeta escapes cart name and quantity payloads and uses item ID when name is absent', () => {
  const cartName = '<svg onload="window.__x=1">';
  const quantity = '<img src=x onerror="window.__x=2">';
  const itemId = '<svg onload="window.__x=3">';
  const { html, escapeHtml } = renderDashboardBooking(booking({
    cart_meta: { items: [
      { name: cartName, quantity: 1, subtotal: 50 },
      { name: 'Cart quantity', quantity, subtotal: 25 },
      { id: itemId, quantity: 1, subtotal: 10 }
    ] }, estimated_total: 85
  }));
  assert.ok(html.includes(escapeHtml(cartName)));
  assert.ok(!html.includes(cartName));
  assert.ok(html.includes(escapeHtml(quantity)), 'a customer controlled quantity is encoded');
  assert.ok(!html.includes(quantity));
  assert.ok(html.includes(escapeHtml(itemId)), 'item.id is rendered when item.name is absent');
  assert.ok(!html.includes(itemId));
});

test('status and cancel clicks fire once before and after rerender', () => {
  const { list, calls, context } = renderDashboardBooking(booking());
  const clickStatusAndCancel = () => {
    const statusButtons = list.buttons.filter(item => item.dataset.action === 'status');
    assert.equal(statusButtons.find(item => item.dataset.status === 'กำลังทำ').disabled, true);
    for (const button of statusButtons.filter(item => !item.disabled)) {
      assert.equal(button.listeners.click.length, 1, 'each active status button has one listener');
      button.click();
    }
    const cancelButton = list.buttons.find(item => item.dataset.action === 'cancel');
    assert.equal(cancelButton.listeners.click.length, 1, 'cancel has one listener');
    cancelButton.click();
  };

  clickStatusAndCancel();
  assert.deepEqual(calls.status, [[123, 'รอเริ่มงาน'], [123, 'เสร็จ']]);
  assert.deepEqual(calls.cancel, [[123]]);

  context.renderBookings();
  clickStatusAndCancel();
  assert.deepEqual(calls.status, [
    [123, 'รอเริ่มงาน'], [123, 'เสร็จ'], [123, 'รอเริ่มงาน'], [123, 'เสร็จ']
  ]);
  assert.deepEqual(calls.cancel, [[123], [123]]);
});

test('lightbox clicks fire once and keep the booking ID and image index after rerender', () => {
  const { list, calls, context } = renderDashboardBooking(booking({ images: ['https://example.test/a.jpg', 'https://example.test/b.jpg'] }));
  const clickImages = () => {
    assert.equal(list.images.length, 2);
    for (const [index, image] of list.images.entries()) {
      assert.equal(image.listeners.click.length, 1, 'each image has one lightbox listener');
      image.click();
      assert.deepEqual(calls.lightbox.at(-1), [123, index]);
    }
  };
  clickImages();
  assert.deepEqual(calls.lightbox, [[123, 0], [123, 1]]);

  context.renderBookings();
  clickImages();
  assert.deepEqual(calls.lightbox, [[123, 0], [123, 1], [123, 0], [123, 1]]);
});
