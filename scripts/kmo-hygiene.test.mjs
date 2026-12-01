import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const contextPath = 'docs/agent-upgrade/PROJECT_CONTEXT.md';
const contextFile = path.join(repoRoot, contextPath);

function git(args, cwd = repoRoot) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  return result;
}

function trackedCredentialHits(files, credential) {
  const hits = [];
  for (const [file, content] of files) {
    const rows = content.split(/\r?\n/);
    rows.forEach((row, index) => {
      if (row.toLowerCase().includes(credential.toLowerCase())) hits.push(`${file}:${index + 1}`);
    });
  }
  return hits;
}

function trackedTextFiles() {
  const listing = git(['ls-files', '-z']);
  assert.equal(listing.status, 0, 'git ls-files must succeed');
  const files = new Map();
  for (const file of listing.stdout.split('\0').filter(Boolean)) {
    if (/(^|\/)(\.env[^/]*|key\.txt)$/i.test(file)) continue;
    let content;
    try { content = requireText(file); } catch { continue; }
    if (content !== null) files.set(file, content);
  }
  return files;
}

function requireText(file) {
  const data = readFileSync(path.join(repoRoot, ...file.split('/')));
  if (data.includes(0)) return null;
  return data.toString('utf8');
}

const base = git(['show', `HEAD:${contextPath}`]);
assert.equal(base.status, 0, 'base context must be readable from Git without printing it');
const oldContext = base.stdout;
const approvedLine = oldContext.split(/\r?\n/)[44];
const credential = approvedLine.match(/kmo\d+/i)?.[0];
assert.ok(credential, 'the approved source line must contain the expected credential form');

const currentFiles = trackedTextFiles();
assert.equal(trackedCredentialHits(currentFiles, credential).length, 0, 'credential must be absent from all tracked working-tree files');

// Simulate reverting the approved line in memory only; the scanner must detect it.
const revertedContext = currentFiles.get(contextPath).split(/\r?\n/);
revertedContext[44] = approvedLine;
const simulatedRevert = new Map(currentFiles);
simulatedRevert.set(contextPath, revertedContext.join('\n'));
assert.deepEqual(trackedCredentialHits(simulatedRevert, credential), [`${contextPath}:45`], 'reintroducing the old line must make the scan fail');

const temp = await mkdtemp(path.join(os.tmpdir(), 'kmo-env-ignore-'));
try {
  const currentIgnore = await readFile(path.join(repoRoot, '.gitignore'), 'utf8');
  const baseIgnore = git(['show', 'HEAD:.gitignore']);
  assert.equal(baseIgnore.status, 0, 'base ignore file must be readable from Git');
  git(['init', '-q'], temp);
  await writeFile(path.join(temp, '.gitignore'), currentIgnore);
  for (const rel of ['bk01-pilot/.env.local', '.env', '.env.production', '.env.example', 'sample.env.example']) {
    const full = path.join(temp, rel);
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, 'fixture');
  }
  const ignored = (rel) => git(['check-ignore', '-q', '--no-index', rel], temp).status === 0;
  for (const rel of ['bk01-pilot/.env.local', '.env', '.env.production']) assert.equal(ignored(rel), true, `${rel} must be ignored`);
  for (const rel of ['.env.example', 'sample.env.example']) assert.equal(ignored(rel), false, `${rel} must remain trackable`);

  // Mutate the actual test repository's ignore rule to the pre-change version.
  await writeFile(path.join(temp, '.gitignore'), baseIgnore.stdout);
  assert.equal(ignored('bk01-pilot/.env.local'), false, 'reverting the .env* rule must make the ignore check fail');
} finally {
  await rm(temp, { recursive: true, force: true });
}

console.log('PASS 5/5: tracked credential absent; in-memory revert detected; env patterns correct; example files allowed; reverted ignore rule detected.');
