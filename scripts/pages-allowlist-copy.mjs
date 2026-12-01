import { copyFile, mkdir, readFile, lstat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(scriptDir, '..');
const defaultAllowlist = path.join(repoRoot, 'docs/pages-allowlist/allowlist.txt');
const blockedRoots = new Set([
  '.git', '.github', 'bk01-pilot', 'docs', 'outputs', 'scripts', 'supabase',
  'supabase-hr', 'tests',
]);
const blockedNames = new Set(['.env', 'key.txt', 'HANDOFF.md']);
const blockedNamePatterns = [/^CODEX_TASK_/i, /^AGY_TASK/i, /^HANDOFF.*\.md$/i, /\.md$/i];

function parseAllowlist(text) {
  return text.split(/\r?\n/).map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
}

function validateRelativePosixPath(entry) {
  if (entry.includes('\\') || entry.startsWith('/') || /^[A-Za-z]:/.test(entry)) {
    throw new Error(`Allowlist path must be relative POSIX: ${entry}`);
  }
  const segments = entry.split('/');
  if (segments.some((segment) => !segment || segment === '.' || segment === '..')) {
    throw new Error(`Unsafe allowlist path: ${entry}`);
  }
  if (blockedRoots.has(segments[0]) || segments.some((segment) => blockedNames.has(segment) || blockedNamePatterns.some((pattern) => pattern.test(segment)))) {
    throw new Error(`Internal path is forbidden in Pages allowlist: ${entry}`);
  }
  if (segments.some((segment) => segment.startsWith('.env'))) {
    throw new Error(`Environment files are forbidden in Pages allowlist: ${entry}`);
  }
  return segments;
}

export async function copyAllowlistedSite({ sourceRoot, destinationRoot, allowlistPath = defaultAllowlist }) {
  const entries = parseAllowlist(await readFile(allowlistPath, 'utf8'));
  if (new Set(entries).size !== entries.length) throw new Error('Duplicate path in Pages allowlist');
  let copied = 0;
  for (const entry of entries) {
    const segments = validateRelativePosixPath(entry);
    let current = path.resolve(sourceRoot);
    for (const segment of segments) {
      current = path.join(current, segment);
      const info = await lstat(current);
      if (info.isSymbolicLink()) throw new Error(`Symlinks are forbidden in Pages allowlist: ${entry}`);
    }
    if (!(await lstat(current)).isFile()) throw new Error(`Allowlist entry must be a file: ${entry}`);
    const destination = path.resolve(destinationRoot, ...segments);
    if (!destination.startsWith(path.resolve(destinationRoot) + path.sep)) {
      throw new Error(`Destination escapes output directory: ${entry}`);
    }
    await mkdir(path.dirname(destination), { recursive: true });
    await copyFile(current, destination);
    copied += 1;
  }
  return copied;
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const sourceRoot = path.resolve(argument('--source') ?? repoRoot);
  const destinationRoot = path.resolve(argument('--destination') ?? path.join(repoRoot, '_site'));
  const copied = await copyAllowlistedSite({ sourceRoot, destinationRoot });
  console.log(`Copied ${copied} allowlisted files.`);
}
