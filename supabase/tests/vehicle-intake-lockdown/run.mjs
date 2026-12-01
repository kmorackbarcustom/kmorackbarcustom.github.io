import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const pgBin = 'D:/AI-Workspace/tools/pg17/pgsql/bin';
const tempRoot = 'D:/AI-Workspace/runtime/cache/temp';
const port = process.env.KMO_PG_TEST_PORT || '54341';
const dataDir = await mkdtemp(path.join(tempRoot, 'vehicle-intake-lockdown-'));
const psql = path.join(pgBin, 'psql.exe');
const pgCtl = path.join(pgBin, 'pg_ctl.exe');
const initdb = path.join(pgBin, 'initdb.exe');
const passed = [];
const failed = [];
const raw = [];
let started = false;
process.env.PGCLIENTENCODING = 'UTF8';

function tool(file, args, { input, allowFailure = false, stdio } = {}) {
  const result = spawnSync(file, args, { input, encoding: 'utf8', windowsHide: true, stdio, maxBuffer: 4 * 1024 * 1024 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  raw.push(`$ ${path.basename(file)} ${args.join(' ')}\n${output}`);
  if (result.error || (!allowFailure && result.status !== 0)) throw new Error(`${path.basename(file)} failed (${result.status}): ${output}`);
  return { status: result.status, output };
}
function args(db = 'postgres', extra = []) {
  return ['-X', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', db, '-v', 'ON_ERROR_STOP=1', ...extra];
}
function sql(statement, db = 'postgres') { return tool(psql, args(db, ['-At', '-c', statement])).output; }
function fileSql(file, db = 'postgres') { return tool(psql, args(db, ['-f', file])).output; }
function lastLine(value) { return value.split(/\r?\n/).filter(Boolean).at(-1); }
function record(name, ok, detail = '') {
  (ok ? passed : failed).push(name);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function noAnonPolicies(db) {
  return sql(`SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename='vehicle_intake_forms' AND ('anon'=ANY(roles) OR 'authenticated'=ANY(roles));`, db) === '0'
    && sql(`SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname IN ('Allow anon read vehicle images','Allow anon upload vehicle images','Allow anon delete vehicle images');`, db) === '0';
}
function bootstrap(db) {
  tool(path.join(pgBin, 'createdb.exe'), ['-h', '127.0.0.1', '-p', port, '-U', 'postgres', db]);
  tool(psql, args(db, ['-c', `CREATE SCHEMA storage; CREATE TABLE storage.buckets(id text PRIMARY KEY, name text NOT NULL, public boolean NOT NULL); CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), bucket_id text NOT NULL, name text NOT NULL); ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY; GRANT USAGE ON SCHEMA storage TO anon, authenticated, service_role; GRANT ALL ON storage.objects TO anon, authenticated, service_role;` ]));
}
function hiddenFromAnon(name, query, db) {
  record(name, lastLine(sql(`SET ROLE anon; ${query}`, db)) === '0');
}
function deleteBlockedByRls(name, statement, verifyCount, db) {
  const result = tool(psql, args(db, ['-c', statement]), { allowFailure: true });
  const stillPresent = lastLine(sql(verifyCount, db)) === '1';
  record(name, stillPresent && (result.status !== 0 || /DELETE 0/.test(result.output)), result.output.split(/\r?\n/).at(-1));
}

try {
  tool(initdb, ['-D', dataDir, '-U', 'postgres', '--auth-local=trust', '--auth-host=trust', '--encoding=UTF8', '--no-instructions']);
  tool(pgCtl, ['-D', dataDir, '-l', path.join(dataDir, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c listen_addresses=127.0.0.1`, '-w', 'start'], { stdio: 'ignore' });
  started = true;
  const version = sql('SHOW server_version;');
  console.log(`POSTGRES ${version} port=${port} bind=127.0.0.1`);
  if (!version.startsWith('17.')) throw new Error(`Expected PostgreSQL 17; got ${version}`);
  sql('CREATE ROLE anon NOLOGIN; CREATE ROLE authenticated NOLOGIN; CREATE ROLE service_role NOLOGIN BYPASSRLS;');

  bootstrap('fresh_setup');
  fileSql(path.join(repo, 'vehicle-intake/sql/setup.sql'), 'fresh_setup');
  fileSql(path.join(repo, 'vehicle-intake/sql/setup.sql'), 'fresh_setup');
  record('fresh setup is idempotent and creates no anon/authenticated policies', noAnonPolicies('fresh_setup'));
  record('fresh setup keeps vehicle bucket private', sql("SELECT public FROM storage.buckets WHERE id='vehicle-intake-images';", 'fresh_setup') === 'f');

  bootstrap('legacy_upgrade');
  const legacySetup = tool('git.exe', ['show', '991057c3:vehicle-intake/sql/setup.sql']).output;
  tool(psql, args('legacy_upgrade', ['-f', '-']), { input: legacySetup });
  sql(`GRANT ALL ON public.vehicle_intake_forms TO anon, authenticated, service_role; GRANT ALL ON storage.objects TO anon, authenticated, service_role;`, 'legacy_upgrade');
  sql(`CREATE POLICY "Keep product image reads" ON storage.objects FOR SELECT TO anon USING (bucket_id='product-images'); INSERT INTO storage.buckets(id,name,public) VALUES ('product-images','product-images',true); INSERT INTO storage.objects(bucket_id,name) VALUES ('vehicle-intake-images','vehicle/test.jpg'),('product-images','product/test.jpg'); INSERT INTO public.vehicle_intake_forms(customer_name,customer_phone,vehicle_brand,vehicle_model,license_plate) VALUES ('Fixture','000','Honda','CBR','TEST');`, 'legacy_upgrade');
  const migration = path.join(repo, 'supabase/migrations/20261201100000_vehicle_intake_lockdown.sql');
  fileSql(migration, 'legacy_upgrade');
  fileSql(migration, 'legacy_upgrade');
  record('migration removes every known anon policy', noAnonPolicies('legacy_upgrade'));
  record('migration keeps bucket private', sql("SELECT public FROM storage.buckets WHERE id='vehicle-intake-images';", 'legacy_upgrade') === 'f');
  record('migration leaves other bucket policy unchanged', sql("SELECT count(*) FROM pg_policies WHERE schemaname='storage' AND tablename='objects' AND policyname='Keep product image reads' AND cmd='SELECT' AND roles=ARRAY['anon']::name[] AND qual='(bucket_id = ''product-images''::text)';", 'legacy_upgrade') === '1');
  hiddenFromAnon('anon SELECT vehicle forms denied by RLS', "SELECT count(*) FROM public.vehicle_intake_forms;", 'legacy_upgrade');
  const insertForm = tool(psql, args('legacy_upgrade', ['-c', "SET ROLE anon; INSERT INTO public.vehicle_intake_forms(customer_name,customer_phone,vehicle_brand,vehicle_model,license_plate) VALUES ('Anon','0','Honda','CBR','ANON');"]), { allowFailure: true });
  record('anon INSERT vehicle forms denied by RLS', insertForm.status !== 0 && /row-level security/i.test(insertForm.output));
  deleteBlockedByRls('anon DELETE vehicle forms denied by RLS', "SET ROLE anon; DELETE FROM public.vehicle_intake_forms;", "SET ROLE service_role; SELECT count(*) FROM public.vehicle_intake_forms;", 'legacy_upgrade');
  hiddenFromAnon('anon SELECT vehicle images denied by RLS', "SELECT count(*) FROM storage.objects WHERE bucket_id='vehicle-intake-images';", 'legacy_upgrade');
  const insertImage = tool(psql, args('legacy_upgrade', ['-c', "SET ROLE anon; INSERT INTO storage.objects(bucket_id,name) VALUES ('vehicle-intake-images','anon.jpg');"]), { allowFailure: true });
  record('anon INSERT vehicle images denied by RLS', insertImage.status !== 0 && /row-level security/i.test(insertImage.output));
  deleteBlockedByRls('anon DELETE vehicle images denied by RLS', "SET ROLE anon; DELETE FROM storage.objects WHERE bucket_id='vehicle-intake-images';", "SET ROLE service_role; SELECT count(*) FROM storage.objects WHERE bucket_id='vehicle-intake-images';", 'legacy_upgrade');
  record('service_role can still read intake data and storage objects', lastLine(sql("SET ROLE service_role; SELECT (SELECT count(*) FROM public.vehicle_intake_forms)=1 AND (SELECT count(*) FROM storage.objects WHERE bucket_id='vehicle-intake-images')=1;", 'legacy_upgrade')) === 't');
} catch (error) {
  failed.push('harness runtime');
  console.error(`HARNESS ERROR ${error.stack ?? error}`);
} finally {
  try {
    if (started) tool(pgCtl, ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
  } catch (error) {
    failed.push('portable PostgreSQL shutdown');
    console.error(`PG_STOP ERROR ${error.message}`);
  }
  await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(`SUMMARY passed=${passed.length} failed=${failed.length}`);
console.log(`RAW EVIDENCE\n${raw.join('\n\n')}`);
if (failed.length) process.exitCode = 1;
