import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import test from 'node:test';

const src = await readFile(new URL('../vehicle-intake/src/supabase.js', import.meta.url), 'utf8');
const pageFiles = await Promise.all(['index.html', 'history.html'].map(name => readFile(new URL(`../vehicle-intake/${name}`, import.meta.url), 'utf8')));

test('vehicle intake pages load shared staff session auth', () => {
  for (const html of pageFiles) assert.match(html, /\.\.\/staff-auth\.js/);
  assert.match(src, /StaffAuth\.configure\(/);
  assert.match(src, /StaffAuth\.staffFetch\(/);
  assert.doesNotMatch(src, /localStorage|sessionStorage|kmo_staff_key|prompt\s*\(|x-staff-key/i);
});

test('table and storage requests go through staff proxy, including legacy public image URLs', async () => {
  const calls = [];
  let directFetchCalls = 0;
  const context = {
    SUPABASE_URL: 'https://project.example',
    SUPABASE_ANON_KEY: 'public-test-key',
    StaffAuth: {
      configure() {},
      async staffFetch(endpoint, options) {
        calls.push({ endpoint, options });
        if (endpoint.startsWith('storage/')) return new Response(new Blob(['image']), { status: 200 });
        if (options.method === 'POST' && endpoint === 'vehicle_intake_forms') return new Response('[{"id":"fixture"}]', { status: 201 });
        if (endpoint.startsWith('vehicle_intake_forms')) return new Response('[{"id":"fixture","image_urls":[]}]', { status: 200 });
        return new Response('', { status: 204 });
      },
    },
    fetch() { directFetchCalls++; throw new Error('direct fetch bypassed staff proxy'); },
    URL,
    URLSearchParams,
    Blob,
    crypto: { randomUUID: () => 'uuid' },
    console,
  };
  let code = src.replace("import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js'", 'const { SUPABASE_URL, SUPABASE_ANON_KEY } = globalThis');
  code = code.replaceAll('export async function ', 'async function ');
  code += '\nglobalThis.api = { uploadImage, resolveImageSrc, createIntakeForm, searchIntakeForms, getIntakeFormById, deleteIntakeForm, updateIntakeForm };';
  vm.runInNewContext(code, context, { filename: 'vehicle-intake/src/supabase.js' });
  const api = context.api;
  const file = { name: 'bike.jpg', type: 'image/jpeg' };
  const storedUrl = await api.uploadImage(file, 'vehicle/TEST');
  assert.match(storedUrl, /\/object\/public\/vehicle-intake-images\//);
  await api.resolveImageSrc(storedUrl);
  await api.resolveImageSrc('https://project.example/storage/v1/object/public/vehicle-intake-images/old/photo.jpg');
  await api.createIntakeForm({ image_urls: [storedUrl] });
  await api.searchIntakeForms({ query: 'TEST' });
  await api.getIntakeFormById('fixture');
  await api.updateIntakeForm('fixture', { note: 'updated' });
  await api.deleteIntakeForm('fixture');
  assert.equal(directFetchCalls, 0);
  assert.ok(calls.length >= 8);
  assert.ok(calls.every(call => !call.endpoint.startsWith('https://') && !call.endpoint.includes('/rest/v1/')));
  assert.ok(calls.some(call => call.endpoint.startsWith('storage/v1/object/vehicle-intake-images/old/photo.jpg')));
  assert.ok(calls.some(call => call.endpoint === 'vehicle_intake_forms'));
});
