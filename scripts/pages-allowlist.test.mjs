import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile, access, copyFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyAllowlistedSite } from './pages-allowlist-copy.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const allowlistPath = path.join(repoRoot, 'docs/pages-allowlist/allowlist.txt');
const temp = await mkdtemp(path.join(os.tmpdir(), 'kmo-pages-allowlist-'));
const localRefs = (source, fromFile) => {
  const refs = new Set();
  const add = (value) => {
    const clean = value.trim().replace(/[?#].*$/, '');
    if (!clean || /^(?:[a-z]+:|\/\/|#)/i.test(clean) || clean.startsWith('/')) return;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), clean));
    if (!resolved.startsWith('../')) refs.add(resolved);
  };
  for (const match of source.matchAll(/\b(?:src|href|action)\s*=\s*["']([^"']+)["']/gi)) add(match[1]);
  for (const match of source.matchAll(/\b(?:import|export)\s+(?:[^'";]*?\s+from\s*)?["']([^"']+)["']/g)) add(match[1]);
  for (const match of source.matchAll(/\bfetch\(\s*["']([^"']+)["']/g)) add(match[1]);
  return [...refs];
};
const assertDependenciesAllowlisted = async (root, entries) => {
  const dependencies = new Set();
  for (const entry of entries) {
    if (!/\.(?:html?|m?js)$/i.test(entry)) continue;
    const source = await readFile(path.join(root, ...entry.split('/')), 'utf8');
    for (const dependency of localRefs(source, entry)) {
      try {
        await access(path.join(root, ...dependency.split('/')));
        dependencies.add(dependency);
      } catch { /* Remote, generated, or optional paths are not repository dependencies. */ }
    }
  }
  const missing = [...dependencies].filter((dependency) => !entries.includes(dependency));
  assert.deepEqual(missing, [], `local dependencies must be allowlisted: ${missing.join(', ')}`);
  return dependencies;
};

try {
  const allowed = (await readFile(allowlistPath, 'utf8')).split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith('#'));
  assert(allowed.every((entry) => !entry.includes('\\')), 'allowlist paths must use POSIX separators');

  // Inspect actual allowlisted HTML and source files, so the check is derived from runtime references.
  const discoveredDependencies = await assertDependenciesAllowlisted(repoRoot, allowed);

  const site = path.join(temp, 'site');
  const output = path.join(temp, 'output');
  for (const entry of allowed) {
    const source = path.join(repoRoot, ...entry.split('/'));
    const dest = path.join(site, ...entry.split('/'));
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(source, dest);
  }
  const copyAllowlist = path.join(temp, 'allowlist.txt');
  await writeFile(copyAllowlist, allowed.join('\n'));
  const copied = await copyAllowlistedSite({ sourceRoot: site, destinationRoot: output, allowlistPath: copyAllowlist });
  assert.equal(copied, allowed.length, 'each allowlisted file is copied');
  for (const entry of allowed) await access(path.join(output, ...entry.split('/')));

  // Mutation: a newly referenced same-repository script must fail the dependency check.
  const mutatedPage = await readFile(path.join(site, 'booking.html'), 'utf8');
  const mutatedDependency = 'new-dep.js';
  await writeFile(path.join(site, mutatedDependency), '/* fixture */');
  await writeFile(path.join(site, 'booking.html'), `${mutatedPage}\n<script src="${mutatedDependency}"></script>`);
  await assert.rejects(assertDependenciesAllowlisted(site, allowed), /local dependencies must be allowlisted: new-dep\.js/, 'injected dependency mutation must fail');

  // Mutation: adding task files or .git content to the list must be rejected by the copier.
  for (const internal of ['CODEX_TASK_upload_security.md', 'CODEX_TASK_upload_security.txt', 'AGY_TASK-review.txt', 'HANDOFF-private.md', '.git/config']) {
    const mutatedAllowlist = path.join(temp, `allowlist-${path.basename(internal).replace('.', '-')}.txt`);
    await writeFile(mutatedAllowlist, `${allowed.join('\n')}\n${internal}\n`);
    await assert.rejects(
      copyAllowlistedSite({ sourceRoot: site, destinationRoot: path.join(temp, `output-${path.basename(internal)}`), allowlistPath: mutatedAllowlist }),
      /Internal path is forbidden/,
      `${internal} must be rejected even when allowlisted`,
    );
  }
  console.log(`PASS 4/4: ${allowed.length} allowlisted files copied; ${discoveredDependencies.size} local HTML/JavaScript dependencies checked; injected dependency and internal-path mutations rejected (POSIX paths).`);
} finally {
  await rm(temp, { recursive: true, force: true });
}
