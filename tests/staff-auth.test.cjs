const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

async function withCleanAuthState(run) {
  const hadPrompt = Object.prototype.hasOwnProperty.call(global, 'prompt');
  const previousPrompt = global.prompt;
  local.clear();
  session.clear();
  try {
    await run();
  } finally {
    local.clear();
    session.clear();
    if (hadPrompt) global.prompt = previousPrompt;
    else delete global.prompt;
  }
}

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

test('401 retry drops an aborted request signal', async () => {
  local.set('kmo_staff_session', 'expired-token');
  global.prompt = () => 'one-time-passcode';
  const controller = new AbortController();
  controller.abort();
  let retrySignal = Symbol('not-requested');
  global.fetch = async (url, options) => {
    if (String(url).endsWith('/auth/session')) return response(200, { session: 'fresh-token' });
    if (options.headers.get('x-staff-session') === 'expired-token') return response(401);
    retrySignal = options.signal;
    return response(200, { ok: true });
  };
  const result = await auth.staffFetch('orders', { signal: controller.signal });
  assert.equal(result.status, 200);
  assert.equal(retrySignal, undefined);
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

test('parallel first requests share one passcode prompt and session issuance', async () => {
  local.clear();
  let prompts = 0;
  let sessionCalls = 0;
  global.prompt = () => { prompts++; return 'one-time-passcode'; };
  global.fetch = async (url) => {
    if (String(url).endsWith('/auth/session')) {
      sessionCalls++;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return response(200, { session: 'shared-session' });
    }
    return response(200, {});
  };
  auth.configure({ baseUrl: 'https://example.test/internal-proxy', anonKey: 'public-key' });
  const results = await Promise.all([
    auth.staffFetch('orders'),
    auth.staffFetch('shop_faqs'),
  ]);
  assert.equal(results.length, 2);
  assert.equal(prompts, 1);
  assert.equal(sessionCalls, 1);
  global.prompt = undefined;
});

test('audit log inline script executes and installs logout while clearing legacy keys', async () => {
  const page = fs.readFileSync(path.join(__dirname, '..', 'admin-audit-log.html'), 'utf8');
  const script = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
    .map((match) => match[1])
    .find((body) => body.includes('StaffAuth.configure'));
  assert.ok(script, 'inline staff-auth script exists');

  const pageLocal = new Map([['kmo_staff_key', 'old-raw-key']]);
  const pageSession = new Map([['kmo_audit_staff_key', 'old-raw-key']]);
  const nodes = new Map();
  const makeNode = () => ({
    value: '', textContent: '', innerHTML: '', style: {}, dataset: {},
    listeners: {},
    classList: { add() {}, remove() {}, contains() { return false; } },
    addEventListener(type, handler) { this.listeners[type] = handler; }, appendChild(child) { this.children.push(child); },
    setAttribute() {}, replaceChildren() {}, children: [],
  });
  const document = {
    readyState: 'complete',
    body: makeNode(),
    documentElement: makeNode(),
    getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode()); return nodes.get(id); },
    createElement() { return makeNode(); },
    querySelector() { return null; },
    addEventListener() {},
  };
  const storage = (map) => ({
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  });
  const sandbox = {
    document,
    localStorage: storage(pageLocal),
    sessionStorage: storage(pageSession),
    location: { reload() {} },
    fetch: async () => ({ ok: true, status: 200, headers: { get() { return null; } }, json: async () => ({}) }),
    Headers,
    URL,
    Date,
    Intl,
    console,
    CustomEvent: class CustomEvent {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'staff-auth.js'), 'utf8'), sandbox);
  assert.doesNotThrow(() => vm.runInNewContext(script, sandbox, { filename: 'admin-audit-log.html inline' }));
  assert.ok(nodes.has('kmoStaffLogout'), 'logout button was inserted by the real inline script');
  assert.equal(pageLocal.has('kmo_staff_key'), false);
  assert.equal(pageSession.has('kmo_audit_staff_key'), false);
  let suppliedInput;
  sandbox.StaffAuth.sessionFetch = async (_url, _options, input) => {
    suppliedInput = input;
    return { status: 200, ok: true, json: async () => ({ records: [] }) };
  };
  const passcodeInput = document.getElementById('staffPasscode');
  passcodeInput.value = 'typed-passcode';
  await passcodeInput.listeners.change();
  assert.equal(suppliedInput, passcodeInput, 'the typed input reaches shared session auth');
});

test('remaining staff-auth inline pages execute and install logout', () => {
  for (const filename of [
    'AdminOrderDashboard.html', 'bookingdashboard.html', 'admin-products.html',
    'admin-shop-config.html', 'admin-line-reply.html',
  ]) {
    const page = fs.readFileSync(path.join(__dirname, '..', filename), 'utf8');
    const script = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
      .map((match) => match[1])
      .find((body) => body.includes('StaffAuth.configure'));
    assert.ok(script, `${filename} inline staff-auth script exists`);

    const pageLocal = new Map([['kmo_staff_key', 'old-raw-key']]);
    const pageSession = new Map([['kmo_products_staff_key', 'old-raw-key']]);
    const nodes = new Map();
    const makeNode = () => ({
      value: '', textContent: '', innerHTML: '', style: {}, dataset: {},
      listeners: {}, children: [], classList: { add() {}, remove() {}, contains() { return false; } },
      addEventListener(type, handler) { this.listeners[type] = handler; },
      appendChild(child) { this.children.push(child); }, append() {},
      setAttribute() {}, replaceChildren() {}, focus() { this.focused = true; }, click() {},
      querySelector() { return makeNode(); }, querySelectorAll() { return []; },
    });
    const document = {
      readyState: 'complete', visibilityState: 'visible', body: makeNode(), documentElement: makeNode(),
      getElementById(id) { if (!nodes.has(id)) nodes.set(id, makeNode()); return nodes.get(id); },
      createElement() { return makeNode(); }, querySelector() { return makeNode(); },
      querySelectorAll() { return []; }, addEventListener() {},
    };
    const storage = (map) => ({
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => map.set(key, String(value)),
      removeItem: (key) => map.delete(key),
    });
    const chain = new Proxy({}, { get: (_target, prop) => prop === 'then' ? undefined : () => chain });
    const sandbox = {
      document,
      localStorage: storage(pageLocal), sessionStorage: storage(pageSession),
      location: { href: 'https://example.test/', reload() {} },
      navigator: { clipboard: { writeText: async () => {} } },
      fetch: async (url) => {
        const isSession = String(url).endsWith('/auth/session');
        return {
          ok: true, status: 200,
          headers: { get(name) { return isSession && name.toLowerCase() === 'x-staff-session' ? 'test-session' : null; } },
          json: async () => isSession ? { session: 'test-session' } : [],
          text: async () => '[]', blob: async () => new Blob(),
        };
      },
      Headers, URL, Date, Intl, console, CustomEvent: class CustomEvent {},
      setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {},
      React: { useState: (value) => [value, () => {}], useEffect() {}, useCallback: (fn) => fn, createElement: () => ({}) },
      ReactDOM: { render() {}, createRoot: () => ({ render() {} }) },
      supabase: { createClient: () => chain },
      localize: () => {}, alert() {}, prompt: () => 'synthetic-passcode',
    };
    sandbox.window = sandbox;
    sandbox.globalThis = sandbox;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'staff-auth.js'), 'utf8'), sandbox);
    assert.doesNotThrow(() => vm.runInNewContext(script, sandbox, { filename: `${filename} inline` }), filename);
    assert.ok(nodes.has('kmoStaffLogout'), `${filename} logout button installed`);
    assert.equal(pageLocal.has('kmo_staff_key'), false, `${filename} local legacy key cleared`);
    assert.equal(pageSession.has('kmo_products_staff_key'), false, `${filename} session legacy key cleared`);
    if (filename === 'admin-line-reply.html') {
      nodes.get('sendBtn').listeners.click();
      assert.equal(nodes.get('staffPasscode').focused, true, 'line-reply action focuses the passcode field when unauthenticated');
      assert.match(nodes.get('replyStatus').textContent, /กรอกรหัส/);
    }
    if (filename === 'admin-shop-config.html') {
      nodes.get('shopInfoForm').listeners.submit({ preventDefault() {} });
      assert.equal(nodes.get('staffPasscode').focused, true, 'shop settings focuses passcode when unauthenticated');
      assert.match(nodes.get('shopInfoStatus').textContent, /กรอกรหัส/);
    }
  }
});

test('inbox function wrapper has no obsolete staffKey argument and audit expiry copy is localized', () => {
  const inbox = fs.readFileSync(path.join(__dirname, '..', 'admin-line-reply.html'), 'utf8');
  assert.ok(inbox.includes('function callFunction(action, payload, asBlob = false, signal)'), 'obsolete staffKey parameter is absent');
  assert.doesNotMatch(inbox, /callFunction\([^\n]*staffKey/);
  const auditLog = fs.readFileSync(path.join(__dirname, '..', 'admin-audit-log.html'), 'utf8');
  assert.ok(auditLog.includes('สิทธิ์เข้าใช้งานหมดอายุ กรุณากรอกรหัสอีกครั้ง'), 'audit expiry message is localized');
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

test('proxy 401 responses with current and legacy error text remain wrong-passcode errors', async () => {
  await withCleanAuthState(async () => {
    auth.configure({ baseUrl: 'https://example.test/internal-proxy', anonKey: 'public-key' });
    for (const body of [
      { error: 'Unauthorized' },
      { error: 'Unauthorized: Invalid x-staff-key' },
    ]) {
      global.fetch = async () => response(401, body);
      await assert.rejects(
        auth.ensureSession({ value: 'synthetic' }, true),
        { message: 'รหัสเข้าใช้งานไม่ถูกต้อง' },
      );
    }
  });
});

test('other 401 and 403 responses report a stale page and preserve an existing session', async () => {
  await withCleanAuthState(async () => {
    auth.configure({ baseUrl: 'https://example.test/internal-proxy', anonKey: 'public-key' });
    const cases = [
      response(401, { message: 'Invalid JWT' }),
      response(401, { code: 401 }),
      new Response('', { status: 401 }),
      new Response('<html>unauthorized</html>', { status: 401 }),
      response(403, { message: 'Forbidden' }),
    ];
    for (const result of cases) {
      local.set(auth.SESSION_KEY, 'existing-session');
      global.fetch = async () => result;
      await assert.rejects(
        auth.ensureSession({ value: 'synthetic' }, true),
        { message: 'ไม่ใช่รหัสผิด — หน้านี้เก่าหรือระบบใช้งานไม่ได้ กรุณาเปิดลิงก์ใหม่จากหน้าร้านแล้วลองอีกครั้ง' },
      );
      assert.equal(local.get(auth.SESSION_KEY), 'existing-session');
    }
  });
});

test('missing prompt and a prompt error report that the browser cannot show the passcode dialog', async () => {
  await withCleanAuthState(async () => {
    auth.configure({ baseUrl: 'https://example.test/internal-proxy', anonKey: 'public-key' });
    for (const prompt of [undefined, () => { throw new Error('prompt unavailable'); }]) {
      global.prompt = prompt;
      await assert.rejects(
        auth.ensureSession(null, true),
        { message: 'เบราว์เซอร์นี้ไม่แสดงกล่องกรอกรหัส กรุณารีเฟรช หรือเปิดหน้านี้ด้วย Chrome' },
      );
    }
  });
});

test('canceling the passcode prompt keeps the existing required-passcode message', async () => {
  await withCleanAuthState(async () => {
    auth.configure({ baseUrl: 'https://example.test/internal-proxy', anonKey: 'public-key' });
    global.prompt = () => null;
    await assert.rejects(
      auth.ensureSession(null, true),
      { message: 'ต้องกรอกรหัสเข้าใช้งาน' },
    );
  });
});

test('session endpoint server errors and network failures report that the system is not ready', async () => {
  await withCleanAuthState(async () => {
    auth.configure({ baseUrl: 'https://example.test/internal-proxy', anonKey: 'public-key' });
    for (const fetch of [
      async () => response(500, { error: 'Internal Server Error' }),
      async () => response(429, { error: 'Too Many Requests' }),
      async () => { throw new Error('network unavailable'); },
    ]) {
      global.fetch = fetch;
      await assert.rejects(
        auth.ensureSession({ value: 'synthetic' }, true),
        { message: 'ระบบยังไม่พร้อม กรุณาลองใหม่อีกครั้ง' },
      );
    }
  });
});
