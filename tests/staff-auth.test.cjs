const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const local = new Map();
const session = new Map();
global.localStorage = {
  getItem: (key) => local.get(key) ?? null,
  setItem: (key, value) => local.set(key, String(value)),
  removeItem: (key) => local.delete(key),
};
global.sessionStorage = {
  getItem: (key) => session.get(key) ?? null,
  setItem: (key, value) => session.set(key, String(value)),
  removeItem: (key) => session.delete(key),
};
const auth = require('../staff-auth.js');

function response(status, body = {}, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

test('clears legacy raw passcode keys and stores only the issued session', async () => {
  local.set('kmo_staff_key', 'raw-passcode');
  session.set('kmo_products_staff_key', 'raw-passcode');
  global.fetch = async (_url, options) => {
    assert.equal(options.headers['x-staff-key'], 'correct-passcode');
    return response(200, { session: 'v2.session-token' }, { 'x-staff-session': 'v2.session-token' });
  };
  auth.configure({ baseUrl: 'https://example.test/functions/v1/internal-proxy', anonKey: 'public-key' });
  assert.equal(local.has('kmo_staff_key'), false);
  assert.equal(session.has('kmo_products_staff_key'), false);
  const input = { value: 'correct-passcode' };
  assert.equal(await auth.ensureSession(input), 'v2.session-token');
  assert.equal(input.value, '');
  assert.deepEqual([...local.entries()], [['kmo_staff_session', 'v2.session-token']]);
});

test('401 clears session, asks once, and retries once without storing passcode', async () => {
  local.set('kmo_staff_session', 'expired-token');
  let calls = 0;
  global.prompt = () => 'one-time-passcode';
  global.fetch = async (url, options) => {
    calls++;
    if (String(url).endsWith('/auth/session')) {
      assert.equal(options.headers['x-staff-key'], 'one-time-passcode');
      return response(200, { session: 'fresh-token' });
    }
    if (options.headers.get('x-staff-session') === 'expired-token') return response(401);
    return response(200, { ok: true });
  };
  const result = await auth.staffFetch('orders');
  assert.equal(result.status, 200);
  assert.equal(calls, 3);
  assert.equal(local.has('kmo_staff_key'), false);
  assert.equal(local.get('kmo_staff_session'), 'fresh-token');
  global.prompt = undefined;
});

test('a second 401 clears the replacement token and stops without looping', async () => {
  local.set('kmo_staff_session', 'expired-token');
  let calls = 0;
  let prompts = 0;
  global.prompt = () => { prompts++; return 'one-time-passcode'; };
  global.fetch = async (url) => {
    calls++;
    if (String(url).endsWith('/auth/session')) return response(200, { session: 'rejected-token' });
    return response(401);
  };
  const result = await auth.staffFetch('orders');
  assert.equal(result.status, 401);
  assert.equal(calls, 3);
  assert.equal(prompts, 1);
  assert.equal(local.has('kmo_staff_session'), false);
  global.prompt = undefined;
});

test('renewal response replaces stored session and logout clears both storage scopes', async () => {
  local.set('kmo_staff_session', 'current-token');
  global.fetch = async (_url, options) => {
    assert.equal(options.headers.get('x-staff-session'), 'current-token');
    return response(200, {}, { 'x-staff-session': 'renewed-token' });
  };
  await auth.staffFetch('bookings');
  assert.equal(local.get('kmo_staff_session'), 'renewed-token');
  local.set('kmo_staff_key', 'raw');
  session.set('kmo-admin-inbox-session', 'legacy');
  auth.logout();
  assert.equal(local.has('kmo_staff_session'), false);
  assert.equal(local.has('kmo_staff_key'), false);
  assert.equal(session.has('kmo-admin-inbox-session'), false);
});

test('all staff-auth pages use the shared session and never persist passcodes', () => {
  const pages = [
    'AdminOrderDashboard.html', 'bookingdashboard.html', 'admin-products.html',
    'admin-shop-config.html', 'admin-audit-log.html', 'admin-line-reply.html',
    'vehicle-intake/src/supabase.js',
  ];
  for (const page of pages) {
    const source = fs.readFileSync(path.join(__dirname, '..', page), 'utf8');
    assert.match(source, /StaffAuth/);
    assert.doesNotMatch(source, /(?:localStorage|sessionStorage)\.setItem\([^\n]*(?:passcode|staffKey|staffKeyInput)/i, page);
    assert.doesNotMatch(source, /['"]x-staff-key['"]\s*:/, page);
  }
});
