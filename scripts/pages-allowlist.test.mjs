import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyAllowlistedSite } from './pages-allowlist-copy.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowlistPath = path.join(repoRoot, 'docs/pages-allowlist/allowlist.txt');
const requiredRoutes = [
  'booking.html', 'calendar.html', 'CustomerOrder.html', 'ShopeeOrder.html',
  'AdminOrderDashboard.html', 'bookingdashboard.html', 'admin-line-reply.html',
  'admin-products.html', 'admin-shop-config.html', 'admin-audit-log.html',
  'kmo-booking-api.js', 'payment.jpg', 'vehicle-intake/index.html',
  'vehicle-intake/history.html', 'vehicle-intake/assets/logo.jpg',
  'vehicle-intake/src/main.js', 'vehicle-intake/src/history.js',
  'vehicle-intake/src/pdf.js', 'vehicle-intake/src/supabase.js',
  'vehicle-intake/src/config.js', 'vehicle-intake/src/styles.css',
];

const temp = await mkdtemp(path.join(os.tmpdir(), 'kmo-pages-allowlist-'));
try {
  const site = path.join(temp, 'site');
  const output = path.join(temp, 'output');
  await mkdir(site, { recursive: true });
  for (const route of requiredRoutes) {
    const file = path.join(site, ...route.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, `fixture:${route}`);
  }
  for (const internal of ['HANDOFF.md', 'docs/private.md', 'supabase/migrations/private.sql', 'scripts/internal.mjs', 'tests/private.test.mjs', 'outputs/private.md', 'bk01-pilot/.env.local']) {
    const file = path.join(site, ...internal.split('/'));
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, 'internal fixture');
  }

  const allowed = (await readFile(allowlistPath, 'utf8')).split(/\r?\n/).filter((line) => line && !line.startsWith('#'));
  assert(requiredRoutes.every((route) => allowed.includes(route)), 'all referenced routes and local dependencies must be allowlisted');
  assert(allowed.every((entry) => !entry.includes('\\')), 'allowlist paths must use POSIX separators');
  const copied = await copyAllowlistedSite({ sourceRoot: site, destinationRoot: output, allowlistPath });
  assert.equal(copied, requiredRoutes.length, 'each required route and dependency is copied');
  for (const route of requiredRoutes) await access(path.join(output, ...route.split('/')));
  for (const internal of ['HANDOFF.md', 'docs/private.md', 'supabase/migrations/private.sql', 'scripts/internal.mjs', 'tests/private.test.mjs', 'outputs/private.md', 'bk01-pilot/.env.local']) {
    await assert.rejects(access(path.join(output, ...internal.split('/'))));
  }

  const mutatedAllowlist = path.join(temp, 'mutated-allowlist.txt');
  await writeFile(mutatedAllowlist, `${allowed.join('\n')}\nHANDOFF.md\n`);
  await assert.rejects(
    copyAllowlistedSite({ sourceRoot: site, destinationRoot: path.join(temp, 'mutated-output'), allowlistPath: mutatedAllowlist }),
    /Internal path is forbidden/,
    'adding an internal file to the allowlist must fail closed',
  );
  console.log('PASS 3/3: routes and dependencies copied; internal files excluded; mutated internal allowlist rejected (POSIX paths).');
} finally {
  await rm(temp, { recursive: true, force: true });
}
