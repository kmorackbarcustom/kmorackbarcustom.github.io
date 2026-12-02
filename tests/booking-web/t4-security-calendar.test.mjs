import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const bookingHtml = await readFile(new URL('../../booking.html', import.meta.url), 'utf8');
const dashboardHtml = await readFile(new URL('../../bookingdashboard.html', import.meta.url), 'utf8');
const calendarHtml = await readFile(new URL('../../calendar.html', import.meta.url), 'utf8');
const customerOrderHtml = await readFile(new URL('../../CustomerOrder.html', import.meta.url), 'utf8');
const shopeeOrderHtml = await readFile(new URL('../../ShopeeOrder.html', import.meta.url), 'utf8');

function extractFunction(source, signature, nextMarker) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, `missing ${signature}`);
  const end = source.indexOf(nextMarker, start);
  assert.notEqual(end, -1, `missing end marker ${nextMarker}`);
  return source.slice(start, end).trimEnd();
}

function renderDashboardBooking(booking) {
  const list = {
    innerHTML: '',
    querySelectorAll() { return []; }
  };
  const context = {
    allBookings: [booking], currentFilter: 'all',
    document: { getElementById: () => list },
    getProductionBadgeClass: () => 'pending', formatDate: () => 'date', renderCartMeta: () => '',
    Number, Date, console
  };
  const escape = extractFunction(dashboardHtml, 'function escapeHtml(value)', 'function formatMoney(value)');
  const actions = extractFunction(dashboardHtml, 'function getActionButtons(booking)', '// Update Status');
  const render = extractFunction(dashboardHtml, 'function renderBookings()', '// Get Badge Class');
  context.PLACEHOLDER_IMG = 'placeholder';
  vm.runInNewContext(`${escape}\n${actions}\n${render}\nrenderBookings();`, context);
  return { html: list.innerHTML, escapeHtml: context.escapeHtml };
}

const payloads = [
  '<img src=x onerror="window.__x=1">',
  '"><script>window.__x=1</script>',
  "' onmouseover='window.__x=1' data-x='"
];

test('booking dashboard renders every customer controlled field as escaped text and attributes', () => {
  const fields = ['job_id', 'production_status', 'customer_name', 'phone', 'brand', 'model', 'product'];
  for (const field of fields) for (const payload of payloads) {
    const { html: rendered, escapeHtml } = renderDashboardBooking({
      id: 123, job_id: 'KLI-1', production_status: 'รอเริ่มงาน', customer_name: 'สมชาย',
      phone: '0000000000', brand: 'Honda', model: 'ADV', product: 'Rack',
      appointment_date: '2026-12-01', pickup_date: '2026-12-03', images: [],
      [field]: payload
    });
    assert.ok(rendered.includes(escapeHtml(payload)), `${field} payload is retained as encoded text`);
    assert.ok(!rendered.includes(payload), `${field} payload is not emitted as markup`);
    assert.doesNotMatch(rendered, /onclick\s*=/i, 'rendered booking actions contain no inline handlers');
  }
});

test('booking dashboard escapes external image URLs and uses data actions for booking IDs', () => {
  const payload = '" onerror="window.__x=1';
  const { html: rendered, escapeHtml } = renderDashboardBooking({
    id: `1\" onclick=\"window.__x=1`, job_id: 'KLI-1', production_status: 'รอเริ่มงาน',
    customer_name: 'A', phone: '0', brand: '', model: '', product: '',
    appointment_date: '2026-12-01', pickup_date: '2026-12-03', images: [payload]
  });
  assert.ok(rendered.includes(`data-src="${escapeHtml(payload)}"`));
  assert.ok(rendered.includes('data-action="lightbox"'));
  assert.ok(rendered.includes(`data-booking-id="${escapeHtml('1" onclick="window.__x=1')}"`));
  assert.doesNotMatch(rendered, /onclick\s*=["']/i);
});

test('CustomerOrder and ShopeeOrder escape both quote forms in HTML helpers', () => {
  const helpers = [
    [customerOrderHtml, 'function e(s)', 'function decodeCartMeta(value)', 'e'],
    [shopeeOrderHtml, 'function esc(s)', 'async function rpc(name, payload)', 'esc']
  ];
  for (const [source, signature, nextMarker, name] of helpers) {
    const context = { value: `'"><img src=x onerror="window.__x=1">` };
    const helper = extractFunction(source, signature, nextMarker);
    vm.runInNewContext(`${helper}\nresult = ${name}(value);`, context);
    assert.equal(context.result, '&#39;&quot;&gt;&lt;img src=x onerror=&quot;window.__x=1&quot;&gt;');
  }
});

test('booking calendar and image previews render external values through DOM properties', () => {
  const calendarRender = extractFunction(bookingHtml, 'function renderCalendar()', '// Select Date');
  const imagePreview = extractFunction(bookingHtml, 'function renderPreviews()', 'function removeImage(index)');
  assert.doesNotMatch(calendarRender, /cell\.innerHTML\s*=/);
  assert.match(calendarRender, /label\.textContent\s*=\s*labelText/);
  assert.doesNotMatch(imagePreview, /item\.innerHTML\s*=/);
  assert.match(imagePreview, /image\.src\s*=\s*e\.target\.result/);
  assert.match(imagePreview, /removeButton\.addEventListener\('click'/);
});

test('booking calendar advances from day 1 and stays contiguous for valid dates 29 to 31', () => {
  const changeMonth = extractFunction(bookingHtml, 'function changeMonth(delta)', '// Set Min Pickup Date');
  const context = {
    currentMonth: null, selectedDate: '2026-01-31', availabilityData: { stale: true },
    document: { getElementById: () => ({ value: 'selected' }) }, loadCalendar() {}
  };
  for (let year = 2026; year <= 2028; year++) for (let month = 0; month < 12; month++) {
    const lastDay = new Date(year, month + 1, 0).getDate();
    for (const day of [29, 30, 31].filter(value => value <= lastDay)) for (const delta of [-1, 1]) {
      context.currentMonth = new Date(year, month, day);
      vm.runInNewContext(`${changeMonth}\nchangeMonth(${delta});`, context);
      const expected = new Date(year, month + delta, 1);
      assert.equal(context.currentMonth.getFullYear(), expected.getFullYear(), `${year}-${month + 1}-${day} ${delta}: year`);
      assert.equal(context.currentMonth.getMonth(), expected.getMonth(), `${year}-${month + 1}-${day} ${delta}: month`);
      assert.equal(context.currentMonth.getDate(), 1, 'month anchor is always day 1');
    }
  }
});

test('calendar page uses numeric month arithmetic and wraps year boundaries', async () => {
  const changeMonth = extractFunction(calendarHtml, 'function changeMonth(dir)', '// ===== เริ่มต้น =====');
  const container = { classList: { add() {}, remove() {} }, innerHTML: '' };
  let loadCount = 0;
  const context = {
    currentMonth: 0, currentYear: 2026, bookingData: {}, loadFailed: false,
    document: { getElementById: () => container },
    setTimeout(callback) { callback(); }, loadBookings() { loadCount++; }
  };
  for (let year = 2026; year <= 2028; year++) for (let month = 0; month < 12; month++) for (const dir of [-1, 1]) {
    context.currentYear = year;
    context.currentMonth = month;
    vm.runInNewContext(`${changeMonth}\nchangeMonth(${dir});`, context);
    const expected = new Date(year, month + dir, 1);
    assert.equal(context.currentYear, expected.getFullYear());
    assert.equal(context.currentMonth, expected.getMonth());
  }
  assert.equal(loadCount, 72);
});
