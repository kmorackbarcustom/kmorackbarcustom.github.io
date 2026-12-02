import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(testDir, '../../..');
const pgBin = process.env.KMO_PG_BIN;
const cacheRoot = process.env.KMO_PG_CACHE_DIR ?? path.join(os.tmpdir(), 'kmo-booking-rpc-pg-cache');
await mkdir(cacheRoot, { recursive: true });
const dataDir = await mkdtemp(path.join(cacheRoot, 'kmo-pg17-'));
const port = process.env.KMO_PG_TEST_PORT ?? process.env.KMO_BOOKING_RPC_PORT ?? '54329';
const pgTool = (name) => pgBin
  ? path.join(pgBin, `${name}${process.platform === 'win32' ? '.exe' : ''}`)
  : `${name}${process.platform === 'win32' ? '.exe' : ''}`;
const psql = pgTool('psql');
const pgCtl = pgTool('pg_ctl');
const initdb = pgTool('initdb');
const passed = [];
const failed = [];
const raw = [];
let phase = '';
process.env.PGCLIENTENCODING = 'UTF8';

function tool(file, args, { input, allowFailure = false, stdio } = {}) {
  const r = spawnSync(file, args, { input, encoding: 'utf8', windowsHide: true, stdio, maxBuffer: 12 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  raw.push(`$ ${path.basename(file)} ${args.join(' ')}\n${out}`);
  if (r.error || (!allowFailure && r.status !== 0)) throw new Error(`${path.basename(file)} failed (${r.status}): ${out}`);
  return { status: r.status, out };
}

function psqlArgs(extra = []) { return ['-X', '-h', '127.0.0.1', '-p', port, '-U', 'postgres', '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', ...extra]; }
function sql(text) { return tool(psql, psqlArgs(['-At', '-c', text])).out; }
function fileSql(file) { return tool(psql, psqlArgs(['-f', file])).out; }
function record(name, ok, detail = '') {
  name = `${phase}${name}`;
  (ok ? passed : failed).push({ name, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function sqlLiteral(s) { return `'${String(s).replaceAll("'", "''")}'`; }
function sqlText(s) { return `convert_from(decode('${Buffer.from(s, 'utf8').toString('hex')}','hex'),'UTF8')`; }
function jsonAscii(value) { return JSON.stringify(value).replace(/[\u0080-\uFFFF]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`); }
function uuid(i) { return `00000000-0000-4000-8000-${BigInt(i).toString(16).padStart(12, '0')}`; }
function plus(date, days) { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); }
function dow(date) { return new Date(`${date}T00:00:00Z`).getUTCDay(); }
function findDow(start, target, strictlyAfter = false) {
  let d = start;
  while ((strictlyAfter && d === start) || dow(d) !== target) d = plus(d, 1);
  return d;
}
function payload(appointment, pickup, extra = {}) {
  return { customer_name: 'T3 synthetic', phone: '0000000000', source: 'line', brand: 'TEST',
    product: 'T3 fixture', appointment_date: appointment, pickup_date: pickup, ...extra };
}
function call(appointment, pickup, request = randomUUID(), extra = {}) {
  const body = jsonAscii(payload(appointment, pickup, extra));
  return `SELECT public.create_booking(${sqlLiteral(body)}::jsonb, '${request}'::uuid);`;
}
function asyncPsql(statement) {
  return new Promise(resolve => {
    const child = spawn(psql, psqlArgs(['-At', '-v', 'VERBOSITY=verbose', '-c', statement]), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = ''; let stderr = '';
    child.stdout.setEncoding('utf8').on('data', s => stdout += s);
    child.stderr.setEncoding('utf8').on('data', s => stderr += s);
    child.on('close', code => resolve({ code, stdout: stdout.trim(), stderr: stderr.trim() }));
  });
}
function checkExpectedError(result, code) { return result.code !== 0 && `${result.stdout}\n${result.stderr}`.includes(code); }
function checkSqlstate(result, code) { return result.code !== 0 && new RegExp(`\\b${code}\\b`).test(`${result.stdout}\n${result.stderr}`); }
function parseJsonOutput(output) { try { return JSON.parse(output.trim().split(/\r?\n/).at(-1)); } catch { return null; } }
function sectionBlocks(source) {
  return source.split(/(?=^-- ==== )/m).filter(s => s.startsWith('-- ==== '));
}
function sqlId(value) { return `"${value.replaceAll('"', '""')}"`; }
function baselinePolicySql(source) {
  const statements = [];
  for (const block of sectionBlocks(source)) {
    const rls = block.match(/^-- ==== rls public\.(\w+) ====/m);
    if (rls) {
      if (!['bookings', 'holidays'].includes(rls[1])) continue;
      const meta = block.match(/rls_enabled=(true|false)[^\r\n]*acl=\{([^}]*)\}/m);
      if (!meta) throw new Error(`Cannot parse baseline RLS metadata for ${rls[1]}`);
      const table = rls[1];
      const roles = [...meta[2].matchAll(/(?:^|,)([^=,]+)=/g)].map(m => m[1]).filter(role => role !== 'postgres');
      if (meta[1] === 'true') statements.push(`ALTER TABLE public.${table} ENABLE ROW LEVEL SECURITY;`);
      if (roles.length) statements.push(`GRANT ALL ON TABLE public.${table} TO ${roles.map(sqlId).join(', ')};`);
      continue;
    }
    const policy = block.match(/^-- ==== policy public\.(\w+) (.+) ====/m);
    if (!policy) continue;
    if (!['bookings', 'holidays'].includes(policy[1])) continue;
    const meta = block.match(/permissive=(PERMISSIVE|RESTRICTIVE) cmd=(SELECT|INSERT|UPDATE|DELETE|ALL) roles=\{([^}]*)\}/m);
    const using = block.match(/^-- USING: (.*)$/m)?.[1];
    const check = block.match(/^-- WITH CHECK: (.*)$/m)?.[1];
    if (!meta || using === undefined || check === undefined) throw new Error(`Cannot parse baseline policy ${policy[2]}`);
    const roles = meta[3].split(',').filter(Boolean).map(sqlId).join(', ');
    const clauses = [`CREATE POLICY ${sqlId(policy[2])} ON public.${policy[1]} AS ${meta[1]} FOR ${meta[2]} TO ${roles}`];
    if (using !== '-') clauses.push(`USING (${using})`);
    if (check !== '-') clauses.push(`WITH CHECK (${check})`);
    statements.push(`${clauses.join(' ')};`);
  }
  if (!statements.length) throw new Error('No baseline RLS/policy definitions parsed');
  return `${statements.join('\n')}\n`;
}
async function sha(file) { return createHash('sha256').update(await readFile(file)).digest('hex'); }
async function loadBaseline() {
  const base = path.join(repo, 'supabase/baseline/live-20261115');
  const tables = await readFile(path.join(base, 'tables.sql'), 'utf8');
  const functions = await readFile(path.join(base, 'functions.sql'), 'utf8');
  const triggers = await readFile(path.join(base, 'triggers.sql'), 'utf8');
  const policies = await readFile(path.join(base, 'policies-rls.sql'), 'utf8');
  const tableBlocks = sectionBlocks(tables).filter(b => /^-- ==== (?:columns|constraint|index) public\.(?:bookings|holidays)\b/m.test(b));
  const constrainedIndexes = new Set(tableBlocks.filter(b => b.startsWith('-- ==== constraint ')).map(b => b.match(/^-- ==== constraint public\.\w+ ([^ ]+) ====/m)?.[1]).filter(Boolean));
  const selectedTables = tableBlocks.filter(b => !b.startsWith('-- ==== index ') || !constrainedIndexes.has(b.match(/^-- ==== index public\.\w+ ([^ ]+) ====/m)?.[1])).join('\n');
  const names = ['generate_job_id', 'get_booking_availability', 'kmo_sync_customer_from_booking', 'kmo_today', 'notify_telegram_booking', 'update_updated_at'];
  const selectedFunctions = sectionBlocks(functions).filter(b => names.some(n => b.startsWith(`-- ==== function public.${n}(`))).join('\n');
  const selectedTriggers = sectionBlocks(triggers).filter(b => /^-- ==== trigger public\.bookings\b/m.test(b)).join('\n');
  for (const [name, data] of [['baseline-tables.sql', tables], ['baseline-functions.sql', functions], ['baseline-triggers.sql', triggers],
      ['baseline-policies-rls.sql', await readFile(path.join(base, 'policies-rls.sql'), 'utf8')]]) {
    const hash = createHash('sha256').update(data).digest('hex');
    console.log(`BASELINE SHA256 ${name} ${hash}`);
  }
  for (const [label, body] of [['tables', selectedTables], ['functions', selectedFunctions], ['triggers', selectedTriggers]]) {
    if (!body.trim()) throw new Error(`No baseline ${label} blocks selected`);
  }
  const setup = await readFile(path.join(testDir, 'setup.sql'), 'utf8');
  const defs = path.join(dataDir, 'baseline-definitions.sql');
  await writeFile(defs, `${setup}\n${selectedTables}\n`);
  const policiesFile = path.join(dataDir, 'baseline-policies.sql');
  await writeFile(policiesFile, baselinePolicySql(policies));
  const remainingDefs = path.join(dataDir, 'baseline-functions-triggers.sql');
  await writeFile(remainingDefs, `${selectedFunctions}\n${selectedTriggers}\n`);
  fileSql(defs); fileSql(policiesFile); fileSql(remainingDefs);
  fileSql(path.join(testDir, 'assertions.sql'));
  const baselineRefs = await sql(`SELECT count(*) FROM public.bookings;`);
  record('baseline definitions loaded from source blocks', baselineRefs === '0', `tables/functions/triggers extracted from baseline files; bookings=${baselineRefs}`);
}

async function snapshotBaseline() {
  sql(`CREATE TABLE test_support.functions_before AS SELECT p.oid, p.proname, pg_get_function_identity_arguments(p.oid) args, md5(pg_get_functiondef(p.oid)) hash FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public';
    CREATE TABLE test_support.generate_job_id_before AS SELECT p.proargtypes::text argtypes, p.prorettype, p.prosecdef, coalesce(p.proconfig::text,'NULL') proconfig, coalesce(p.proacl::text,'NULL') proacl, md5(pg_get_functiondef(p.oid)) hash FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname='generate_job_id';
    CREATE TABLE test_support.triggers_before AS SELECT c.relname, t.tgname, md5(pg_get_triggerdef(t.oid)) hash FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND NOT t.tgisinternal;
    CREATE TABLE test_support.policies_before AS SELECT schemaname, tablename, policyname, permissive, roles::text roles, cmd, coalesce(qual,'') qual, coalesce(with_check,'') check_expr, md5(concat_ws('|',permissive,roles::text,cmd,coalesce(qual,''),coalesce(with_check,''))) hash FROM pg_policies WHERE schemaname='public' AND tablename IN ('bookings','holidays');
    INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('BASELINE-AVAILABILITY', date '2026-11-16', date '2026-11-18');
    CREATE TABLE test_support.availability_before AS SELECT * FROM public.get_booking_availability(date '2026-11-16', date '2026-11-18');`);
}
async function snapshotPostT3() {
  sql(`CREATE TABLE test_support.functions_before_t3b AS SELECT p.oid, p.proname, md5(pg_get_functiondef(p.oid)) hash FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public';
    CREATE TABLE test_support.create_booking_before AS SELECT p.proargtypes::text argtypes, p.prorettype, p.prosecdef, coalesce(p.proconfig::text,'NULL') proconfig, coalesce(p.proacl::text,'NULL') proacl, md5(pg_get_functiondef(p.oid)) hash FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.oid='public.create_booking(jsonb,uuid)'::regprocedure;`);
}
function createBookingMetaMatches() {
  return sql(`SELECT count(*) FROM test_support.create_booking_before b JOIN pg_proc p ON p.oid='public.create_booking(jsonb,uuid)'::regprocedure WHERE p.proargtypes::text=b.argtypes AND p.prorettype=b.prorettype AND p.prosecdef=b.prosecdef AND coalesce(p.proconfig::text,'NULL')=b.proconfig AND coalesce(p.proacl::text,'NULL')=b.proacl`) === '1';
}
async function comparePostT3(label) {
  const changed = sql(`SELECT
    (SELECT count(*) FROM test_support.functions_before_t3b b LEFT JOIN pg_proc p ON p.oid=b.oid WHERE (p.oid IS NULL OR md5(pg_get_functiondef(p.oid))<>b.hash) AND b.proname NOT IN ('create_booking','generate_job_id')) +
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace LEFT JOIN test_support.functions_before_t3b b ON b.oid=p.oid WHERE n.nspname='public' AND b.oid IS NULL AND p.proname NOT IN ('create_booking','generate_job_id'));`);
  record(`${label}: non-target functions unchanged`, changed === '0', `changed/added/removed=${changed}`);
}
function createBookingHashMatches() {
  return sql(`SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure))=(SELECT hash FROM test_support.create_booking_before);`) === 't';
}
async function compareBaseline(label, ignoreGenerateJobId = false) {
  const generateFilter = ignoreGenerateJobId ? "AND f.proname <> 'generate_job_id'" : '';
  const diffs = sql(`SELECT
   (SELECT count(*) FROM test_support.functions_before f LEFT JOIN pg_proc p ON p.oid=f.oid WHERE (p.oid IS NULL OR md5(pg_get_functiondef(p.oid))<>f.hash) ${generateFilter}) +
   (SELECT count(*) FROM test_support.triggers_before t LEFT JOIN pg_trigger g ON g.tgname=t.tgname LEFT JOIN pg_class c ON c.oid=g.tgrelid AND c.relname=t.relname WHERE g.oid IS NULL OR md5(pg_get_triggerdef(g.oid))<>t.hash) +
   (SELECT count(*) FROM test_support.policies_before b LEFT JOIN pg_policies p ON p.schemaname=b.schemaname AND p.tablename=b.tablename AND p.policyname=b.policyname WHERE p.policyname IS NULL OR md5(concat_ws('|',p.permissive,p.roles::text,p.cmd,coalesce(p.qual,''),coalesce(p.with_check,'')))<>b.hash) +
   (SELECT count(*) FROM pg_policies p LEFT JOIN test_support.policies_before b ON p.schemaname=b.schemaname AND p.tablename=b.tablename AND p.policyname=b.policyname WHERE p.schemaname='public' AND p.tablename IN ('bookings','holidays') AND b.policyname IS NULL);`);
  const availability = sql(`SELECT count(*) FROM ((SELECT * FROM test_support.availability_before EXCEPT SELECT * FROM public.get_booking_availability(date '2026-11-16', date '2026-11-18')) UNION ALL (SELECT * FROM public.get_booking_availability(date '2026-11-16', date '2026-11-18') EXCEPT SELECT * FROM test_support.availability_before)) x;`);
  record(`${label}: legacy definitions unchanged`, diffs === '0', `changed definitions=${diffs}`);
  record(`${label}: legacy availability unchanged`, availability === '0', `row differences=${availability}`);
}
async function migrateTwice(migration) {
  fileSql(migration); fileSql(migration);
  record('migration applies twice', true, 'two PostgreSQL 17 executions completed');
}
async function runShopConfigExecuteLockdown() {
  phase = '[T1 shop-config] ';
  const historicalSessionTtl = path.join(repo, 'supabase/migrations/20260815210000_configurable_session_ttl.sql');
  const migration = path.join(repo, 'supabase/migrations/20261201080000_shop_config_rpc_execute_lockdown.sql');
  // Use the latest function definition directly: the earlier migration's void
  // return type cannot be replaced with boolean by CREATE OR REPLACE in PG17.
  fileSql(historicalSessionTtl);
  await migrateTwice(migration);

  const anon = await asyncPsql("SET ROLE anon; SELECT public.update_shop_config_setting('ai_persona_prompt','anon-mutation');");
  const authenticated = await asyncPsql("SET ROLE authenticated; SELECT public.update_shop_config_setting('ai_persona_prompt','authenticated-mutation');");
  record('anon execute denied with SQLSTATE 42501', checkSqlstate(anon, '42501'), `sqlstate 42501=${checkSqlstate(anon, '42501')}`);
  record('authenticated execute denied with SQLSTATE 42501', checkSqlstate(authenticated, '42501'), `sqlstate 42501=${checkSqlstate(authenticated, '42501')}`);

  const acl = sql(`SELECT
    NOT EXISTS (
      SELECT 1 FROM pg_proc p,
        aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
      WHERE p.oid='public.update_shop_config_setting(text,text)'::regprocedure
        AND a.grantee=0 AND a.privilege_type='EXECUTE'
    )
    AND NOT has_function_privilege('anon','public.update_shop_config_setting(text,text)','EXECUTE')
    AND NOT has_function_privilege('authenticated','public.update_shop_config_setting(text,text)','EXECUTE')
    AND has_function_privilege('service_role','public.update_shop_config_setting(text,text)','EXECUTE')
    AND has_function_privilege('postgres','public.update_shop_config_setting(text,text)','EXECUTE');`);
  record('PUBLIC has no EXECUTE; service_role and postgres retain it', acl === 't', `ACL assertion=${acl}`);

  const service = await asyncPsql("SET ROLE service_role; SELECT public.update_shop_config_setting('ai_persona_prompt','service-role-marker');");
  const stored = sql("SELECT value FROM public.system_settings WHERE key='ai_persona_prompt';");
  record('service_role writes shop config through SECURITY DEFINER RPC', service.code === 0 && stored === 'service-role-marker', `call=${service.code === 0}, stored marker=${stored === 'service-role-marker'}`);

  // Normalize checkout line endings before exact migration-text mutation checks.
  const source = (await readFile(migration, 'utf8')).replace(/\r\n/g, '\n');
  const revoke = 'REVOKE EXECUTE ON FUNCTION public.update_shop_config_setting(text, text)\n  FROM PUBLIC, anon, authenticated;';
  if (!source.includes(revoke)) throw new Error('Cannot create T1 mutation: exact revoke statement not found');
  const mutant = path.join(dataDir, 'T1-mutation-remove-revoke.sql');
  await writeFile(mutant, source.replace(revoke, ''));
  sql("GRANT EXECUTE ON FUNCTION public.update_shop_config_setting(text, text) TO PUBLIC, anon, authenticated, service_role;");
  fileSql(mutant);
  const mutantAnon = await asyncPsql("SET ROLE anon; SELECT public.update_shop_config_setting('ai_persona_prompt','mutation-marker');");
  const mutantDenialCheck = checkSqlstate(mutantAnon, '42501');
  record('mutation red: removing revoke breaks anon permission-denied assertion', !mutantDenialCheck && mutantAnon.code === 0,
    `expected denied=false, mutant call succeeded=${mutantAnon.code === 0}`);

  const grant = 'GRANT EXECUTE ON FUNCTION public.update_shop_config_setting(text, text)\n  TO service_role, postgres;';
  if (!source.includes(grant)) throw new Error('Cannot create T1 mutation: exact grant statement not found');
  const grantMutant = path.join(dataDir, 'T1-mutation-remove-service-grant.sql');
  await writeFile(grantMutant, source.replace(grant, ''));
  sql("REVOKE EXECUTE ON FUNCTION public.update_shop_config_setting(text, text) FROM service_role;");
  fileSql(grantMutant);
  const mutantService = await asyncPsql("SET ROLE service_role; SELECT public.update_shop_config_setting('ai_persona_prompt','mutation-marker');");
  record('mutation red: removing service_role grant breaks proxy RPC assertion', checkSqlstate(mutantService, '42501'),
    `expected denied=true, SQLSTATE 42501=${checkSqlstate(mutantService, '42501')}`);
  phase = '';
}
function functionMetaMatches() {
  return sql(functionMetaSql()) === '1';
}
function functionMetaSql() {
  return `SELECT count(*) FROM test_support.generate_job_id_before b JOIN pg_proc p ON p.proname='generate_job_id' JOIN pg_namespace n ON n.oid=p.pronamespace AND n.nspname='public' WHERE p.proargtypes::text=b.argtypes AND p.prorettype=b.prorettype AND p.prosecdef=b.prosecdef AND coalesce(p.proconfig::text,'NULL')=b.proconfig AND coalesce(p.proacl::text,'NULL')=b.proacl`;
}
function originalGenerateDefinition(functions) {
  const block = sectionBlocks(functions).find(b => b.startsWith('-- ==== function public.generate_job_id(p_platform text)'));
  if (!block) throw new Error('Cannot find baseline generate_job_id block');
  return block.slice(block.indexOf('CREATE OR REPLACE FUNCTION'));
}
async function clearFixtures() {
  sql('TRUNCATE public.bookings, public.booking_requests, public.booking_job_counters, public.holidays RESTART IDENTITY CASCADE; TRUNCATE net._calls RESTART IDENTITY; UPDATE net._config SET fail=false;');
}
async function parallelBatch(date, count, startId) {
  const results = await Promise.all(Array.from({ length: count }, (_, i) => asyncPsql(call(date, plus(date, 3), uuid(startId + i)))));
  const successes = results.filter(r => r.code === 0);
  const full = results.filter(r => checkExpectedError(r, 'KMO_DAY_FULL'));
  return { successes, full, results };
}
async function probeD2(today) {
  await clearFixtures();
  const date = findDow(today, 1);
  const r = await parallelBatch(date, 20, 18000);
  return r.successes.length === 3 && r.full.length === 17;
}
async function probeLock(today) {
  await clearFixtures();
  const day = plus(findDow(today, 1), 63);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('PLOCK-1','${day}','${plus(day,3)}'),('PLOCK-2','${day}','${plus(day,3)}');`);
  const a = holdOpen(call(day, plus(day, 3), uuid(18001)));
  await delay(700);
  const b = await asyncPsql(call(day, plus(day, 3), uuid(18002)));
  const ar = await a;
  return ar.code === 0 && checkExpectedError(b, 'KMO_DAY_FULL');
}
async function probeDateStyle(today) {
  await clearFixtures();
  const day = plus(findDow(today, 1), 77);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('PDS-1','${day}','${plus(day,3)}'),('PDS-2','${day}','${plus(day,3)}');`);
  const a = holdOpen(`SET DateStyle='ISO, YMD'; ${call(day, plus(day, 3), uuid(18003))}`);
  await delay(700);
  const b = await asyncPsql(`SET DateStyle='SQL, DMY'; ${call(day, plus(day, 3), uuid(18004))}`);
  const ar = await a;
  return ar.code === 0 && checkExpectedError(b, 'KMO_DAY_FULL');
}
async function probeTuesday(today) {
  await clearFixtures();
  const day = findDow(plus(today, 1), 2);
  return checkExpectedError(await asyncPsql(call(day, plus(day,3), uuid(18005))), 'KMO_APPOINT_CLOSED_WEEKDAY');
}
async function probeCap(today) {
  await clearFixtures();
  const day = findDow(plus(today, 1), 1);
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('PCAP-1','${day}','${plus(day,3)}'),('PCAP-2','${day}','${plus(day,3)}'),('PCAP-3','${day}','${plus(day,3)}');`);
  return checkExpectedError(await asyncPsql(call(day, plus(day,3), uuid(18006))), 'KMO_DAY_FULL');
}
async function probeWorkdayRules(today) {
  await clearFixtures();
  const monday = findDow(plus(today, 7), 1), wed = plus(monday, 2);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${wed}','mutant workday fixture');`);
  const holiday = checkExpectedError(await asyncPsql(call(monday, wed, uuid(18101))), 'KMO_MIN_WORKDAYS');
  await clearFixtures();
  const tue = plus(monday, 1);
  const closedDay = checkExpectedError(await asyncPsql(call(monday, tue, uuid(18102))), 'KMO_MIN_WORKDAYS');
  return holiday && closedDay;
}
async function probeWorkdayBoundaries(today) {
  await clearFixtures();
  const thu = findDow(plus(today, 7), 4), fri = plus(thu, 1);
  return (await asyncPsql(call(thu, fri, uuid(18103)))).code === 0;
}
async function probeAppointmentHoliday(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${day}','mutant appointment fixture');`);
  return checkExpectedError(await asyncPsql(call(day, plus(day, 3), uuid(18104))), 'KMO_APPOINT_HOLIDAY');
}
async function probePastAppointment(today) {
  await clearFixtures();
  const day = plus(today, -1);
  return checkExpectedError(await asyncPsql(call(day, plus(day, 3), uuid(18105))), 'KMO_APPOINT_PAST');
}
async function probeReplayBeforeValidation(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1), req = uuid(18106);
  const first = parseJsonOutput(sql(call(day, plus(day, 3), req)));
  const invalid = await asyncPsql(call(plus(today, -1), plus(today, 2), req, { customer_name: '' }));
  const replay = parseJsonOutput(invalid.stdout);
  return first?.replay === false && invalid.code === 0 && replay?.replay === true && replay?.job_id === first.job_id;
}
async function probeBadRequests(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1), pickup = plus(day, 3);
  const expect = async (body, req) => checkExpectedError(await asyncPsql(`SELECT public.create_booking(${sqlLiteral(jsonAscii(body))}::jsonb, '${req}'::uuid);`), 'KMO_BAD_REQUEST');
  if (!checkExpectedError(await asyncPsql(`SELECT public.create_booking(${sqlLiteral(jsonAscii(payload(day, pickup)))}::jsonb, NULL);`), 'KMO_BAD_REQUEST')) return false;
  if (!checkExpectedError(await asyncPsql(`SELECT public.create_booking(NULL, '${uuid(18107)}'::uuid);`), 'KMO_BAD_REQUEST')) return false;
  if (!checkExpectedError(await asyncPsql(`SELECT public.create_booking('[]'::jsonb, '${uuid(18108)}'::uuid);`), 'KMO_BAD_REQUEST')) return false;
  for (const key of ['customer_name','phone','brand','product','source','appointment_date']) {
    const body = payload(day, pickup); delete body[key];
    if (!await expect(body, uuid(18110 + ['customer_name','phone','brand','product','source','appointment_date'].indexOf(key)))) return false;
  }
  return checkExpectedError(await asyncPsql(call(day, pickup, uuid(18120), { pickup_date: null })), 'KMO_PICKUP_MISSING')
    && checkExpectedError(await asyncPsql(call(day, pickup, uuid(18121), { pickup_date: '' })), 'KMO_PICKUP_MISSING');
}
async function probeBadDateAndTotal(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1), pickup = plus(day, 3);
  const badDate = await asyncPsql(call('abc', pickup, uuid(18122)));
  const infinityDate = checkExpectedError(await asyncPsql(call('infinity', pickup, uuid(18123))), 'KMO_BAD_REQUEST')
    && checkExpectedError(await asyncPsql(call(day, 'infinity', uuid(18124))), 'KMO_BAD_REQUEST');
  const badTotals = [];
  for (const value of ['NaN','Infinity','-Infinity']) badTotals.push(checkExpectedError(await asyncPsql(call(day, pickup, randomUUID(), { estimated_total: value })), 'KMO_BAD_REQUEST'));
  const negative = checkExpectedError(await asyncPsql(call(day, pickup, uuid(18125), { estimated_total: '-1' })), 'KMO_BAD_REQUEST');
  return checkExpectedError(badDate, 'KMO_BAD_REQUEST') && infinityDate && badTotals.every(Boolean) && negative;
}
async function probePickupRules(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1);
  const before = checkExpectedError(await asyncPsql(call(day, plus(day, -1), uuid(18126))), 'KMO_PICKUP_BEFORE_APPOINT');
  const same = checkExpectedError(await asyncPsql(call(day, day, uuid(18127))), 'KMO_MIN_WORKDAYS');
  const twoDays = (await asyncPsql(call(findDow(plus(today, 7), 4), plus(findDow(plus(today, 7), 4), 1), uuid(18128)))).code === 0;
  const oneWorkday = checkExpectedError(await asyncPsql(call(day, plus(day, 1), uuid(18129))), 'KMO_MIN_WORKDAYS');
  return before && same && twoDays && oneWorkday;
}
async function probeFarPickup(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1);
  const req = uuid(18130), result = await asyncPsql(call(day, '9999-12-31', req));
  return checkExpectedError(result, 'KMO_BAD_REQUEST') && checkSqlstate(result, 'P0001')
    && sql(`SELECT count(*) FROM public.bookings WHERE pickup_date=date '9999-12-31';`) === '0'
    && sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${req}';`) === '0';
}

async function probeDifferentDayCap(today) {
  await clearFixtures();
  const full = findDow(plus(today, 7), 1), free = plus(full, 7);
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('OTHER-1','${full}','${plus(full,3)}'),('OTHER-2','${full}','${plus(full,3)}'),('OTHER-3','${full}','${plus(full,3)}');`);
  return (await asyncPsql(call(free, plus(free,3), uuid(18131)))).code === 0;
}
async function probeStoredBooking(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1), request = uuid(18132);
  const result = parseJsonOutput(sql(call(day, plus(day,3), request, {
    customer_name: '  Name  ', phone: '  123  ', brand: '  Brand  ', product: '  Product  ',
  })));
  if (!result) return false;
  const stored = sql(`SELECT customer_name||'|'||phone||'|'||brand||'|'||product||'|'||queue_status||'|'||production_status||'|'||id FROM public.bookings WHERE job_id=${sqlLiteral(result.job_id)};`);
  const ym = sql("SELECT to_char(now() AT TIME ZONE 'Asia/Bangkok','YYMM');");
  return /^KLI-\d{4}-\d{4}$/.test(result.job_id) && result.booking_id > 0
    && stored === `Name|123|Brand|Product|ยืนยัน|รอเริ่มงาน|${result.booking_id}`
    && result.job_id.startsWith(`KLI-${ym}-`);
}
async function probeFullRow(today, report = false) {
  await clearFixtures();
  const appointment = findDow(plus(today, 7), 1), pickup = plus(appointment, 3), request = uuid(18145);
  const meta = { cart: { shop: 'กม.โอ', items: [{ sku: 'T3b-Ω', qty: 2, enabled: true, note: null }], tags: ['หนึ่ง', 'special\\value'] }, total: 12345.67 };
  const original = {
    source: 'facebook', customer_name: '  ชื่อ|ผู้จอง  ', phone: '  081-234-5678  ', line_uid: 'U-r4-line-unique',
    brand: '  แบรนด์ Honda  ', model: `รุ่น O'Reilly "ADV" \\ 50% 🏍️`, product: '  บริการ R4  ', color: 'สีม่วง/Gold',
    appointment_date: appointment, pickup_date: pickup, estimated_total: 12345.67,
    source_page: '/booking/r4?campaign=purple', cart_meta: meta,
  };
  const check = (label, value) => { if (report) record(`probeFullRow ${label}`, value); return value; };
  let first;
  try { first = parseJsonOutput(sql(call(appointment, pickup, request, original))); } catch { return false; }
  if (!first || first.replay !== false || !/^KFB-\d{4}-\d{4}$/.test(first.job_id ?? '') || !(first.booking_id > 0)) return false;
  const ym = sql("SELECT to_char(now() AT TIME ZONE 'Asia/Bangkok','YYMM');");
  const expected = {
    job_id: first.job_id, source: 'facebook', customer_name: 'ชื่อ|ผู้จอง', phone: '081-234-5678', line_uid: original.line_uid,
    brand: 'แบรนด์ Honda', model: original.model, product: 'บริการ R4', color: original.color,
    appointment_date: appointment, pickup_date: pickup, queue_status: 'ยืนยัน', production_status: 'รอเริ่มงาน',
    cart_meta: meta, estimated_total: 12345.67, source_page: original.source_page,
  };
  const row = () => sql(`SELECT to_jsonb(b)::text FROM public.bookings b WHERE b.id=${Number(first.booking_id)};`);
  const requestJob = sql(`SELECT job_id FROM public.booking_requests WHERE request_id='${request}';`);
  if (!check('booking_id matches stored row id', sql(`SELECT id FROM public.bookings WHERE id=${Number(first.booking_id)};`) === String(first.booking_id))) return false;
  if (!check('booking_requests.job_id matches response', requestJob === first.job_id)) return false;
  let ok = check('job_id / KFB format', first.job_id.startsWith(`KFB-${ym}-`));
  const fields = Object.keys(expected);
  const stored = JSON.parse(row());
  for (const field of fields) {
    const same = field === 'cart_meta'
      ? sql(`SELECT cart_meta IS NOT DISTINCT FROM ${sqlLiteral(jsonAscii(meta))}::jsonb FROM public.bookings WHERE id=${Number(first.booking_id)};`) === 't'
      : field === 'queue_status' || field === 'production_status'
        ? sql(`SELECT encode(convert_to(${field},'UTF8'),'hex')=${sqlLiteral(Buffer.from(expected[field], 'utf8').toString('hex'))} FROM public.bookings WHERE id=${Number(first.booking_id)};`) === 't'
        : String(stored[field] ?? '') === String(expected[field] ?? '');
    ok = check(field, same) && ok;
  }
  const normalizeJson = value => Array.isArray(value) ? value.map(normalizeJson)
    : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, normalizeJson(value[key])])) : value;
  const compareReplayRow = (expectedRow, id, label) => {
    const actual = JSON.parse(sql(`SELECT to_jsonb(b)::text FROM public.bookings b WHERE b.id=${Number(id)};`));
    let all = true;
    for (const field of Object.keys(expectedRow)) {
      const same = field === 'cart_meta'
        ? JSON.stringify(normalizeJson(actual[field])) === JSON.stringify(normalizeJson(expectedRow[field]))
        : String(actual[field] ?? '') === String(expectedRow[field] ?? '');
      all = check(`${label} ${field}`, same) && all;
    }
    return all;
  };
  const replayPayload = { ...original, source: 'instagram', customer_name: '  Replay name  ', phone: '  999-0000  ',
    line_uid: 'U-r4-replay', brand: '  Replay brand  ', model: 'Replay model #2', product: '  Replay product  ',
    color: 'Replay color', appointment_date: plus(appointment, 7), pickup_date: plus(pickup, 7), estimated_total: 9876.54,
    source_page: '/different/replay', cart_meta: { replay: [false, 99, 'ต่าง'] } };
  const replay = parseJsonOutput(sql(call(replayPayload.appointment_date, replayPayload.pickup_date, request, replayPayload)));
  const prelockUnchanged = compareReplayRow(expected, first.booking_id, 'pre-lock replay keeps');
  ok = check('pre-lock replay true and original IDs', replay?.replay === true && replay.job_id === first.job_id && replay.booking_id === first.booking_id) && ok;
  ok = check('pre-lock replay preserves every column', prelockUnchanged) && ok;

  await clearFixtures();
  const lockRequest = uuid(18146);
  const lockDay = findDow(plus(today, 21), 1), lockPickupDay = plus(lockDay, 3);
  const aPayload = { ...original, appointment_date: lockDay, pickup_date: lockPickupDay };
  const a = holdOpen(call(lockDay, lockPickupDay, lockRequest, aPayload));
  await delay(700);
  const bPayload = { ...replayPayload, appointment_date: lockDay, pickup_date: plus(lockPickupDay, 7) };
  const b = await asyncPsql(call(lockDay, bPayload.pickup_date, lockRequest, bPayload));
  const ar = await a, firstLock = parseJsonOutput(ar.stdout), replayLock = parseJsonOutput(b.stdout);
  const lockRow = firstLock?.booking_id ? JSON.parse(sql(`SELECT to_jsonb(b)::text FROM public.bookings b WHERE b.id=${Number(firstLock.booking_id)};`)) : null;
  const lockExpected = { ...expected, job_id: firstLock?.job_id, appointment_date: lockDay, pickup_date: lockPickupDay };
  let lockFieldsSame = Boolean(lockRow);
  for (const field of Object.keys(lockExpected)) {
    const same = field === 'cart_meta'
      ? sql(`SELECT cart_meta IS NOT DISTINCT FROM ${sqlLiteral(jsonAscii(meta))}::jsonb FROM public.bookings WHERE id=${Number(firstLock?.booking_id)};`) === 't'
      : field === 'queue_status' || field === 'production_status'
        ? sql(`SELECT encode(convert_to(${field},'UTF8'),'hex')=${sqlLiteral(Buffer.from(lockExpected[field], 'utf8').toString('hex'))} FROM public.bookings WHERE id=${Number(firstLock?.booking_id)};`) === 't'
        : String(lockRow?.[field] ?? '') === String(lockExpected[field] ?? '');
    lockFieldsSame = check(`post-lock replay keeps ${field}`, same) && lockFieldsSame;
  }
  ok = check('post-lock replay true and original IDs', ar.code === 0 && b.code === 0 && replayLock?.replay === true && replayLock.job_id === firstLock?.job_id && replayLock.booking_id === firstLock?.booking_id) && ok;
  const reqJob = firstLock?.job_id ? sql(`SELECT job_id FROM public.booking_requests WHERE request_id='${lockRequest}';`) : '';
  ok = check('post-lock replay preserves every column', lockFieldsSame && reqJob === firstLock?.job_id) && ok;
  return ok;
}
async function probeBlankRequired(today, report = false) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1), pickup = plus(day, 3);
  const fields = ['customer_name','phone','brand','product','source','appointment_date'];
  const check = (name, value) => { if (report) record(`probeBlankRequired ${name}`, value); return value; };
  let ok = true, seq = 18200;
  for (const field of fields) for (const blank of ['', '   ']) {
    const req = uuid(seq++), body = payload(day, pickup);
    body[field] = blank;
    const beforeBookings = sql('SELECT count(*) FROM public.bookings;'), beforeRequests = sql('SELECT count(*) FROM public.booking_requests;');
    const result = await asyncPsql(`SELECT public.create_booking(${sqlLiteral(jsonAscii(body))}::jsonb, '${req}'::uuid);`);
    const code = field === 'pickup_date' ? 'KMO_PICKUP_MISSING' : 'KMO_BAD_REQUEST';
    const passed = checkExpectedError(result, code)
      && sql('SELECT count(*) FROM public.bookings;') === beforeBookings
      && sql('SELECT count(*) FROM public.booking_requests;') === beforeRequests;
    ok = check(`${field} ${JSON.stringify(blank)} -> ${code}, no rows`, passed) && ok;
  }
  for (const blank of ['', '   ']) {
    const req = uuid(seq++), body = payload(day, pickup); body.pickup_date = blank;
    const beforeBookings = sql('SELECT count(*) FROM public.bookings;'), beforeRequests = sql('SELECT count(*) FROM public.booking_requests;');
    const result = await asyncPsql(`SELECT public.create_booking(${sqlLiteral(jsonAscii(body))}::jsonb, '${req}'::uuid);`);
    const passed = checkExpectedError(result, 'KMO_PICKUP_MISSING')
      && sql('SELECT count(*) FROM public.bookings;') === beforeBookings
      && sql('SELECT count(*) FROM public.booking_requests;') === beforeRequests;
    ok = check(`pickup_date ${JSON.stringify(blank)} -> KMO_PICKUP_MISSING, no rows`, passed) && ok;
  }
  return ok;
}
async function probeInsertAndFirstResponse(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1), request = uuid(18133);
  const first = parseJsonOutput(sql(call(day, plus(day,3), request)));
  const replay = parseJsonOutput(sql(call(day, plus(day,3), request)));
  const rows = sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${request}';`);
  const bookingId = sql(`SELECT id FROM public.bookings WHERE job_id=${sqlLiteral(first?.job_id ?? '')};`);
  return first?.replay === false && replay?.replay === true && rows === '1' && Number(bookingId) === first?.booking_id;
}
async function probeUnmatchedUniqueViolation(today) {
  await clearFixtures();
  sql(`CREATE FUNCTION test_support.force_unique_violation() RETURNS trigger LANGUAGE plpgsql AS $fn$ BEGIN RAISE unique_violation; END $fn$;
    CREATE TRIGGER force_unique_violation BEFORE INSERT ON public.bookings FOR EACH ROW EXECUTE FUNCTION test_support.force_unique_violation();`);
  const day = findDow(plus(today, 7), 1);
  const result = await asyncPsql(call(day, plus(day,3), uuid(18134)));
  sql('DROP TRIGGER force_unique_violation ON public.bookings; DROP FUNCTION test_support.force_unique_violation();');
  return result.code !== 0 && /23505|unique_violation/i.test(`${result.stdout}\n${result.stderr}`);
}
async function probeSecurityAndSearchPath(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1);
  const anon = await asyncPsql(`SET ROLE anon; ${call(day, plus(day,3), uuid(18135))}`);
  const config = sql(`SELECT coalesce(array_to_string(proconfig,','),'') FROM pg_proc WHERE oid='public.create_booking(jsonb,uuid)'::regprocedure;`);
  return anon.code === 0 && config.includes('search_path=public, pg_temp');
}
// Same path every weekday: make "today" open by swapping the closed weekday to one outside today..today+3, probe, then restore.
async function withTodayOpen(today, body, { restore = true, closedDow = (dow(today) + 4) % 7 } = {}) {
  const readDef = "SELECT pg_get_functiondef('public.kmo_closed_weekdays()'::regprocedure);";
  const before = sql(readDef);
  sql(`CREATE OR REPLACE FUNCTION public.kmo_closed_weekdays() RETURNS integer[] LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $f$ SELECT ARRAY[${closedDow}]::integer[] $f$;`);
  let value;
  try { value = await body(); } finally { if (restore) sql(`${before};`); }
  return { value, restored: sql(readDef) === before, before };
}
async function probeTodayBoundary(today, opts = {}) {
  await clearFixtures();
  const { value, restored } = await withTodayOpen(today, async () => (await asyncPsql(call(today, plus(today,3), uuid(18136)))).code === 0, opts);
  if (!restored && opts.restore !== false) throw new Error('kmo_closed_weekdays was not restored byte-for-byte');
  return value;
}
// Detects broken variants of the probe itself, on the final function: closed day = today, and no restore.
async function probeTodayBoundarySelfCheck(today) {
  const real = await probeTodayBoundary(today);
  const wrongDay = await probeTodayBoundary(today, { closedDow: dow(today) });
  await clearFixtures();
  const noRestore = await withTodayOpen(today, async () => true, { restore: false });
  sql(`${noRestore.before};`);
  const fixed = sql("SELECT pg_get_functiondef('public.kmo_closed_weekdays()'::regprocedure);") === noRestore.before;
  return real === true && wrongDay === false && noRestore.restored === false && fixed;
}
async function probeCurrentDate(today) {
  await clearFixtures();
  const dates = sql("SELECT (now() AT TIME ZONE 'Etc/GMT+12')::date || '|' || (now() AT TIME ZONE 'Pacific/Kiritimati')::date;").split('|');
  const [behind, ahead] = dates;
  if (behind < today) return checkExpectedError(await asyncPsql(`SET TIME ZONE 'Etc/GMT+12'; ${call(behind, plus(behind,3), uuid(18137))}`), 'KMO_APPOINT_PAST');
  if (ahead > today) {
    const result = await asyncPsql(`SET TIME ZONE 'Pacific/Kiritimati'; ${call(today, plus(today,3), uuid(18137))}`);
    return !checkExpectedError(result, 'KMO_APPOINT_PAST');
  }
  throw new Error(`No PostgreSQL session timezone differs from Bangkok today ${today}`);
}
async function probeLockPickup(today) {
  await clearFixtures();
  const day = plus(findDow(today, 1), 91);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('LPU-1','${day}','${plus(day,3)}'),('LPU-2','${day}','${plus(day,3)}');`);
  const a = holdOpen(call(day, plus(day, 3), uuid(18138)));
  await delay(700);
  const b = await asyncPsql(call(day, plus(day, 4), uuid(18139)));
  const ar = await a;
  const count = sql(`SELECT count(*) FROM public.bookings WHERE appointment_date='${day}';`);
  return ar.code === 0 && checkExpectedError(b, 'KMO_DAY_FULL') && count === '3';
}
async function probeReplayAfterLock(today) {
  await clearFixtures();
  const day = plus(findDow(today, 1), 98), req = uuid(18140);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('RPL-1','${day}','${plus(day,3)}'),('RPL-2','${day}','${plus(day,3)}');`);
  const a = holdOpen(call(day, plus(day, 3), req));
  await delay(700);
  const b = await asyncPsql(call(day, plus(day, 3), req));
  const ar = await a, replay = parseJsonOutput(b.stdout);
  const reqRows = sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${req}';`);
  const dayRows = sql(`SELECT count(*) FROM public.bookings WHERE appointment_date='${day}';`);
  return ar.code === 0 && b.code === 0 && replay?.replay === true && replay.job_id === parseJsonOutput(ar.stdout)?.job_id
    && replay.booking_id === parseJsonOutput(ar.stdout)?.booking_id && reqRows === '1' && dayRows === '3';
}
async function probeCanceledCapacity(today) {
  await clearFixtures();
  const day = findDow(plus(today, 7), 1);
  const canceled = sqlText('\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01');
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date,queue_status,production_status) VALUES
    ('MC-1','${day}','${plus(day,3)}',${canceled},${canceled}),('MC-2','${day}','${plus(day,3)}',${canceled},${canceled}),('MC-3','${day}','${plus(day,3)}',${canceled},${canceled});`);
  const freed = (await asyncPsql(call(day, plus(day,3), uuid(18141)))).code === 0;
  await clearFixtures();
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('MA-1','${day}','${plus(day,3)}'),('MA-2','${day}','${plus(day,3)}'),('MA-3','${day}','${plus(day,3)}');`);
  const activeFull = checkExpectedError(await asyncPsql(call(day, plus(day,3), uuid(18142))), 'KMO_DAY_FULL');
  return freed && activeFull;
}
async function probeReplayAcrossDays(today) {
  await clearFixtures();
  const dayA = plus(findDow(today, 1), 105), dayB = plus(dayA, 7), req = uuid(18143);
  const a = holdOpen(call(dayA, plus(dayA,3), req), 1);
  await delay(300);
  const b = await asyncPsql(call(dayB, plus(dayB,3), req));
  const ar = await a, replay = parseJsonOutput(b.stdout);
  return ar.code === 0 && b.code === 0 && replay?.replay === true && replay.job_id === parseJsonOutput(ar.stdout)?.job_id
    && sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${req}';`) === '1';
}
async function runConcurrency(today, { final = false } = {}) {
  let start = findDow(today, 1); // Monday; all dates are fresh and valid.
  let roundsOK = true;
  for (let round = 0; round < 5; round++) {
    await clearFixtures();
    const date = plus(start, round * 7);
    const r = await parallelBatch(date, 20, 1000 + round * 100);
    const ok = r.successes.length === 3 && r.full.length === 17;
    roundsOK &&= ok;
    record(`D2 parallel round ${round + 1}`, ok, `success=${r.successes.length}, KMO_DAY_FULL=${r.full.length}`);
    if (!ok) raw.push(`D2 round ${round + 1} raw errors\n${r.results.filter(x => x.code !== 0).slice(0, 3).map(x => x.stderr).join('\n')}`);
  }
  record('D2 five rounds exact 3/17', roundsOK, '20 independent psql sessions per round');

  await clearFixtures();
  const seeded = plus(start, 42);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('SEED-1','${seeded}','${plus(seeded, 3)}'),('SEED-2','${seeded}','${plus(seeded, 3)}');`);
  const withTwo = await parallelBatch(seeded, 20, 2000);
  record('D2 two existing slots', withTwo.successes.length === 1 && withTwo.full.length === 19,
    `success=${withTwo.successes.length}, KMO_DAY_FULL=${withTwo.full.length}`);

  await clearFixtures();
  const canceled = plus(start, 49);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date, queue_status, production_status) VALUES ('CANCEL-1','${canceled}','${plus(canceled, 3)}',${sqlText('ยกเลิก')},${sqlText('ยกเลิก')}),('CANCEL-2','${canceled}','${plus(canceled, 3)}','ยืนยัน',${sqlText('ยกเลิก')});`);
  const afterCanceled = await parallelBatch(canceled, 20, 3000);
  record('D2 canceled rows release slots', afterCanceled.successes.length === 3 && afterCanceled.full.length === 17,
    `success=${afterCanceled.successes.length}, KMO_DAY_FULL=${afterCanceled.full.length}`);

  // Prove the capacity assertion catches a deliberately broken shared predicate.
  await clearFixtures();
  const mutantDay = plus(start, 56);
  const mutant = `BEGIN; CREATE OR REPLACE FUNCTION public.booking_uses_slot(queue_status text, production_status text) RETURNS boolean LANGUAGE sql IMMUTABLE AS $$ SELECT false $$; INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('M1','${mutantDay}','${plus(mutantDay,3)}'),('M2','${mutantDay}','${plus(mutantDay,3)}'),('M3','${mutantDay}','${plus(mutantDay,3)}'); SELECT test_support.expect_error(${sqlLiteral(call(mutantDay, plus(mutantDay, 3), uuid(9999)))}, 'KMO_DAY_FULL'); ROLLBACK;`;
  const detector = tool(psql, psqlArgs(['-c', mutant]), { allowFailure: true });
  const caught = detector.status !== 0 && detector.out.includes('ASSERTION_FAILED') && detector.out.includes('call succeeded');
  record('intentional mutant rejected by D2 assertion', caught, `expected failing command exit=${detector.status}; assertion caught bad capacity predicate`);
  if (!final) await migrateTwice(path.join(repo, 'supabase/migrations/20261116090000_booking_rpc_hardening.sql'));

  // Distinct dates exercise the atomic prefix/month counters independently of the per-day lock.
  await clearFixtures();
  const dates = [];
  let d = plus(today, 1);
  while (dates.length < 20) { if (dow(d) !== 2) dates.push(d); d = plus(d, 1); }
  const ids = await Promise.all(dates.map((date, i) => asyncPsql(call(date, plus(date, 3), uuid(4000 + i)))));
  const parsed = ids.filter(r => r.code === 0).map(r => { try { return JSON.parse(r.stdout); } catch { return null; } });
  const uniqueIds = new Set(parsed.map(x => x?.job_id));
  record('job ID concurrency: 20 distinct days', parsed.length === 20 && uniqueIds.size === 20,
    `success=${parsed.length}, unique=${uniqueIds.size}`);
  return { start, roundsOK };
}

// Deterministic proofs (no reliance on scheduling luck): session A holds its transaction open
// (implicit tx of a multi-statement -c, pg_sleep before commit) while session B arrives.
const holdOpen = (statement, seconds = 2) => asyncPsql(`${statement} SELECT pg_sleep(${seconds});`);
const delay = ms => new Promise(r => setTimeout(r, ms));
async function runLockProofs(today) {
  await clearFixtures();
  const day = plus(findDow(today, 1), 63);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('LOCK-1','${day}','${plus(day, 3)}'),('LOCK-2','${day}','${plus(day, 3)}');`);
  const a = holdOpen(call(day, plus(day, 3), uuid(8001)));
  await delay(700);
  const b = await asyncPsql(call(day, plus(day, 3), uuid(8002)));
  const aRes = await a;
  const active = sql(`SELECT count(*) FROM public.bookings WHERE appointment_date='${day}';`);
  record('lock proof: B waits for uncommitted A and sees the full day', aRes.code === 0 && checkExpectedError(b, 'KMO_DAY_FULL') && active === '3',
    `A=${aRes.code}, B full=${checkExpectedError(b, 'KMO_DAY_FULL')}, rows=${active}`);

  // Lock key must not depend on DateStyle: B uses a different DateStyle than A yet must still serialize behind A.
  await clearFixtures();
  const dsDay = plus(findDow(today, 1), 77);
  sql(`INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('DS-1','${dsDay}','${plus(dsDay, 3)}'),('DS-2','${dsDay}','${plus(dsDay, 3)}');`);
  const dsA = holdOpen(`SET DateStyle='ISO, YMD'; ${call(dsDay, plus(dsDay, 3), uuid(8004))}`);
  await delay(700);
  const dsB = await asyncPsql(`SET DateStyle='SQL, DMY'; ${call(dsDay, plus(dsDay, 3), uuid(8005))}`);
  const dsARes = await dsA;
  record('lock proof: advisory lock key is DateStyle-independent', dsARes.code === 0 && checkExpectedError(dsB, 'KMO_DAY_FULL'),
    `A=${dsARes.code}, B full=${checkExpectedError(dsB, 'KMO_DAY_FULL')}`);

  const pickupLock = await probeLockPickup(today);
  record('lock proof: same appointment serializes different pickup dates', pickupLock);

  const replayAfterLock = await probeReplayAfterLock(today);
  record('idempotency proof: same-day waiter replays committed booking after lock', replayAfterLock);

  await clearFixtures();
  const dayA = plus(findDow(today, 1), 70);
  const dayB = plus(dayA, 7);
  const req = uuid(8003);
  const first = holdOpen(call(dayA, plus(dayA, 3), req));
  await delay(700);
  const second = await asyncPsql(call(dayB, plus(dayB, 3), req));
  await first;
  const replay = parseJsonOutput(second.stdout);
  const rowsB = sql(`SELECT count(*) FROM public.bookings WHERE appointment_date='${dayB}';`);
  const reqRows = sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${req}';`);
  record('idempotency proof: same request_id on two days concurrently replays, no duplicate row',
    second.code === 0 && replay?.replay === true && rowsB === '0' && reqRows === '1', `B replay=${replay?.replay}, dayB rows=${rowsB}, request rows=${reqRows}`);
}

async function runDateRules(today) {
  await clearFixtures();
  const validPickup = plus(today, 3);
  const badRequest = asyncPsql(call(plus(today, 7), plus(today, 10), uuid(5001), { customer_name: '' }));
  record('D3 KMO_BAD_REQUEST', checkExpectedError(await badRequest, 'KMO_BAD_REQUEST'));
  record('D3 KMO_PICKUP_MISSING', checkExpectedError(await asyncPsql(call(plus(today, 7), null, uuid(5002))), 'KMO_PICKUP_MISSING'));

  const past = plus(today, -1);
  record('D3 KMO_APPOINT_PAST', checkExpectedError(await asyncPsql(call(past, plus(past, 3), uuid(5003))), 'KMO_APPOINT_PAST'));
  const tuesday = findDow(plus(today, 1), 2);
  record('D3 KMO_APPOINT_CLOSED_WEEKDAY', checkExpectedError(await asyncPsql(call(tuesday, plus(tuesday, 3), uuid(5004))), 'KMO_APPOINT_CLOSED_WEEKDAY'));
  const holidayDay = findDow(plus(today, 1), 1);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${holidayDay}','fixture');`);
  record('D3 KMO_APPOINT_HOLIDAY', checkExpectedError(await asyncPsql(call(holidayDay, plus(holidayDay, 3), uuid(5005))), 'KMO_APPOINT_HOLIDAY'));

  const monday = findDow(plus(today, 1), 1);
  const mondayOther = plus(monday, 7);
  record('D3 KMO_PICKUP_BEFORE_APPOINT', checkExpectedError(await asyncPsql(call(mondayOther, plus(mondayOther, -1), uuid(5006))), 'KMO_PICKUP_BEFORE_APPOINT'));
  const wednesday = findDow(plus(today, 1), 3);
  record('D3 KMO_MIN_WORKDAYS', checkExpectedError(await asyncPsql(call(wednesday, wednesday, uuid(5007))), 'KMO_MIN_WORKDAYS'));
  const dayFull = plus(wednesday, 7);
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('FULL1','${dayFull}','${plus(dayFull,3)}'),('FULL2','${dayFull}','${plus(dayFull,3)}'),('FULL3','${dayFull}','${plus(dayFull,3)}');`);
  record('D3 KMO_DAY_FULL', checkExpectedError(await asyncPsql(call(dayFull, plus(dayFull, 3), uuid(5008))), 'KMO_DAY_FULL'));

  const sameDayOk = today !== plus(findDow(today, 2), 0) && dow(today) !== 2;
  if (sameDayOk) {
    const sameDay = await asyncPsql(call(today, plus(today, 2), uuid(5009)));
    record('D3 appointment today accepted', sameDay.code === 0, sameDay.code === 0 ? sameDay.stdout : sameDay.stderr);
  } else console.log('SKIP D3 appointment today: Bangkok today is the weekly closed day');

  const monTue = plus(monday, 14);
  record('D3 Monday to Tuesday counts one workday', checkExpectedError(await asyncPsql(call(monTue, plus(monTue, 1), uuid(5013))), 'KMO_MIN_WORKDAYS'));
  record('D3 infinity date rejected as KMO_BAD_REQUEST', checkExpectedError(await asyncPsql(call('infinity', plus(today, 9), uuid(5014))), 'KMO_BAD_REQUEST'));
  const thu = findDow(plus(today, 1), 4);
  const fri = plus(thu, 1);
  const thuFri = await asyncPsql(call(thu, fri, uuid(5010)));
  record('D3 Thursday to Friday counts two workdays', thuFri.code === 0, thuFri.code === 0 ? thuFri.stdout : thuFri.stderr);
  const monWed = await asyncPsql(call(plus(monday, 7), plus(monday, 9), uuid(5011)));
  record('D3 Monday to Wednesday skips Tuesday', monWed.code === 0, monWed.code === 0 ? monWed.stdout : monWed.stderr);

  const pickupTue = findDow(plus(today, 1), 5); // next Friday
  const tuesdayPickup = plus(pickupTue, 4);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${tuesdayPickup}','pickup-only fixture');`);
  const pickupAllowed = await asyncPsql(call(pickupTue, tuesdayPickup, uuid(5012)));
  record('D3 Tuesday and holiday pickup allowed', pickupAllowed.code === 0, pickupAllowed.code === 0 ? pickupAllowed.stdout : pickupAllowed.stderr);

  const usage = sql(`SELECT used || ':' || cap || ':' || is_closed || ':' || coalesce(closed_reason,'null') FROM public.get_booking_day_usage('${dayFull}','${dayFull}');`);
  record('calendar usage reports full day and closure reason', usage === '3:3:false:null', `got ${usage}`);
  record('calendar usage rejects ranges over 366 days', checkExpectedError(await asyncPsql(`SELECT * FROM public.get_booking_day_usage('${today}','${plus(today,366)}');`), 'KMO_BAD_RANGE'));
}

function referenceWorkdays(appointment, pickup, holidays = new Set()) {
  let count = 0;
  for (let day = appointment; day <= pickup; day = plus(day, 1)) {
    if (dow(day) !== 2 && !holidays.has(day)) count++;
  }
  return count;
}
async function runHolidayWorkdays(today) {
  await clearFixtures();
  const monday = findDow(plus(today, 7), 1);
  const wed = plus(monday, 2);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${wed}','middle pickup holiday');`);
  record('T3b special holiday inside Mon-Wed rejects with one workday', checkExpectedError(await asyncPsql(call(monday, wed, uuid(5201))), 'KMO_MIN_WORKDAYS'));

  await clearFixtures();
  const thu = plus(monday, 3), fri = plus(monday, 4), sat = plus(monday, 5);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${plus(monday,2)}','before range'),('${sat}','after range');`);
  record('T3b holiday outside [appointment,pickup] does not reduce count', (await asyncPsql(call(thu, fri, uuid(5202)))).code === 0);

  await clearFixtures();
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${plus(monday,1)}','Tuesday overlap');`);
  record('T3b holiday overlapping Tuesday counts once', checkExpectedError(await asyncPsql(call(monday, plus(monday,1), uuid(5203))), 'KMO_MIN_WORKDAYS'));

  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${wed}','removable holiday');`);
  sql(`DELETE FROM public.holidays WHERE date='${wed}';`);
  record('T3b removing holiday immediately restores normal count', (await asyncPsql(call(monday, wed, uuid(5204)))).code === 0);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${wed}','re-added middle pickup holiday');`);
  record('T3b adding holiday immediately changes current count', checkExpectedError(await asyncPsql(call(monday, wed, uuid(5205))), 'KMO_MIN_WORKDAYS'));

  const farStarted = performance.now();
  const far = await asyncPsql(call(plus(monday, 7), '9999-12-31', uuid(5206)));
  const farMs = Math.round(performance.now() - farStarted);
  record('T3b year 9999 pickup returns under two seconds without overflow', far.code === 0 && parseJsonOutput(far.stdout)?.replay === false && farMs < 2000, `${farMs}ms; ${far.code === 0 ? far.stdout : far.stderr}`);

  const cases = [];
  for (let start = 0; start < 8; start++) for (let span = 0; span < 9; span++) {
    const appointment = plus(monday, start), pickup = plus(appointment, span);
    if (dow(appointment) === 2) continue;
    const holidaySet = new Set([plus(appointment, (start + span) % (span + 1))]);
    if (holidaySet.has(appointment)) holidaySet.clear();
    cases.push({ appointment, pickup, holidaySet, expected: referenceWorkdays(appointment, pickup, holidaySet) >= 2 });
  }
  let matched = 0;
  for (let i = 0; i < cases.length; i++) {
    const { appointment, pickup, holidaySet, expected } = cases[i];
    await clearFixtures();
    if (holidaySet.size) sql(`INSERT INTO public.holidays(date,reason) VALUES ${[...holidaySet].map(d => `('${d}','reference fixture')`).join(',')};`);
    const result = await asyncPsql(call(appointment, pickup, uuid(5300 + i)));
    if ((result.code === 0) === expected) matched++;
  }
  record('T3b fixed edge-case date table matches JS reference', matched === cases.length, `${matched}/${cases.length}`);
  const randomCases = Array.from({ length: 48 }, (_, i) => {
    const appointment = plus(monday, (i * 17) % 56), span = (i * 11) % 15, pickup = plus(appointment, span);
    const holidaySet = new Set([plus(appointment, (i * 7) % (span + 1))]);
    if (holidaySet.has(appointment)) holidaySet.clear();
    return { appointment, pickup, holidaySet, expected: referenceWorkdays(appointment, pickup, holidaySet) >= 2 };
  }).filter(c => dow(c.appointment) !== 2);
  matched = 0;
  for (let i = 0; i < randomCases.length; i++) {
    const { appointment, pickup, holidaySet, expected } = randomCases[i];
    await clearFixtures();
    if (holidaySet.size) sql(`INSERT INTO public.holidays(date,reason) VALUES ${[...holidaySet].map(d => `('${d}','fixed random fixture')`).join(',')};`);
    const result = await asyncPsql(call(appointment, pickup, uuid(5400 + i)));
    if ((result.code === 0) === expected) matched++;
  }
  record('T3b fixed-seed multiweek date table matches JS reference', matched === randomCases.length, `${matched}/${randomCases.length}`);
}

async function runIdempotencyAndIds(today) {
  await clearFixtures();
  const date = findDow(plus(today, 1), 1);
  const request = uuid(6001);
  const first = parseJsonOutput(sql(call(date, plus(date, 3), request)));
  const second = parseJsonOutput(sql(call(date, plus(date, 3), request)));
  const concurr = await Promise.all(Array.from({ length: 10 }, () => asyncPsql(call(date, plus(date, 3), request))));
  const objects = concurr.filter(r => r.code === 0).map(r => { try { return JSON.parse(r.stdout); } catch { return null; } });
  const same = objects.length === 10 && objects.every(o => o?.job_id === first.job_id && o?.booking_id === first.booking_id && o?.replay === true);
  const count = sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${request}';`);
  record('idempotency sequential + ten concurrent', first.replay === false && second.replay === true && same && count === '1',
    `same job_id=${first.job_id}, rows=${count}, concurrent replay=${objects.filter(o=>o?.replay).length}/10`);

  const ym = sql("SELECT to_char(now() AT TIME ZONE 'Asia/Bangkok','YYMM');");
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('KLI-${ym}-0100','${date}','${plus(date,3)}');`);
  const next = sql("SELECT public.kmo_next_job_id('line');");
  record('job ID continues from existing max and Bangkok month', next === `KLI-${ym}-0101`, `expected KLI-${ym}-0101, got ${next}`);
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('KLI-${ym}-9999','${date}','${plus(date,3)}');
    INSERT INTO public.booking_job_counters(prefix,ym,last_seq) VALUES ('KLI','${ym}',9998)
    ON CONFLICT (prefix,ym) DO UPDATE SET last_seq=9998;`);
  const overflow = sql("SELECT public.kmo_next_job_id('line');");
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES (${sqlLiteral(overflow)},'${date}','${plus(date,3)}');`);
  record('job IDs keep all digits after sequence 9999 and remain unique',
    overflow === `KLI-${ym}-10000` &&
    sql(`SELECT count(DISTINCT job_id) FROM public.bookings WHERE job_id IN ('KLI-${ym}-9999','${overflow}');`) === '2',
    `counter=${overflow}, unique rows=2`);

  const overflowFixture = `DELETE FROM public.bookings WHERE job_id IN ('KLI-${ym}-9999','KLI-${ym}-10000');
INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('KLI-${ym}-9999','${date}','${plus(date,3)}');
INSERT INTO public.booking_job_counters(prefix,ym,last_seq) VALUES ('KLI','${ym}',9998)
  ON CONFLICT (prefix,ym) DO UPDATE SET last_seq=9998;`;
  const overflowControl = path.join(dataDir, 'overflow-control.sql');
  await writeFile(overflowControl, `BEGIN;
${overflowFixture}
SELECT test_support.assert(public.kmo_next_job_id('line') = 'KLI-${ym}-10000', 'five digit job ID invariant');
ROLLBACK;
`);
  const overflowControlResult = tool(psql, psqlArgs(['-f', overflowControl]));
  record('five digit job ID invariant passes on real function with clean fixture', overflowControlResult.status === 0);

  const overflowMutant = path.join(dataDir, 'mutant-job-id-lpad.sql');
  await writeFile(overflowMutant, `BEGIN;
${overflowFixture}
SELECT test_support.assert(
  replace(pg_get_functiondef('public.kmo_next_job_id(text)'::regprocedure), 'CASE WHEN v_seq > 9999 THEN v_seq::text ELSE lpad(v_seq::text, 4, ''0'') END', 'lpad(v_seq::text, 4, ''0'')')
    <> pg_get_functiondef('public.kmo_next_job_id(text)'::regprocedure),
  'overflow mutant replacement must change function definition'
);
SELECT replace(pg_get_functiondef('public.kmo_next_job_id(text)'::regprocedure), 'CASE WHEN v_seq > 9999 THEN v_seq::text ELSE lpad(v_seq::text, 4, ''0'') END', 'lpad(v_seq::text, 4, ''0'')') \\gexec
SELECT test_support.assert(public.kmo_next_job_id('line') = 'KLI-${ym}-10000', 'five digit job ID invariant');
ROLLBACK;
`);
  const overflowMutantResult = tool(psql, psqlArgs(['-f', overflowMutant]), { allowFailure: true });
  record('mutant rejected: five digit sequence truncated by lpad', overflowMutantResult.status !== 0 && overflowMutantResult.out.includes('ASSERTION_FAILED: five digit job ID invariant'),
    overflowMutantResult.out.split(/\r?\n/).find(line => line.includes('ASSERTION_FAILED')) || `exit=${overflowMutantResult.status}`);
  const overflowMismatch = path.join(dataDir, 'mutant-job-id-lpad-no-match.sql');
  await writeFile(overflowMismatch, `BEGIN;
${overflowFixture}
SELECT test_support.assert(
  replace(pg_get_functiondef('public.kmo_next_job_id(text)'::regprocedure), 'deliberately wrong search text', 'lpad(v_seq::text, 4, ''0'')')
    <> pg_get_functiondef('public.kmo_next_job_id(text)'::regprocedure),
  'overflow mutant replacement must change function definition'
);
ROLLBACK;
`);
  const overflowMismatchResult = tool(psql, psqlArgs(['-f', overflowMismatch]), { allowFailure: true });
  record('overflow mutant replacement mismatch fails loudly', overflowMismatchResult.status !== 0 && overflowMismatchResult.out.includes('ASSERTION_FAILED: overflow mutant replacement must change function definition'),
    overflowMismatchResult.out.split(/\r?\n/).find(line => line.includes('ASSERTION_FAILED')) || `exit=${overflowMismatchResult.status}`);
  // Thai-month boundary: freeze now() inside the function copy (rolled back) and assert YYMM.
  const frozen = path.join(dataDir, 'frozen-now.sql');
  const at = ts => `BEGIN;
SET LOCAL TIME ZONE 'UTC';
SELECT replace(pg_get_functiondef('public.kmo_next_job_id(text)'::regprocedure),'now()','''${ts}''::timestamptz') \\gexec
SELECT 'YM=' || substr(public.kmo_next_job_id('line'),5,4);
ROLLBACK;
`;
  await writeFile(frozen, ['2026-10-31 16:59:00+00', '2026-10-31 17:00:00+00', '2026-12-31 17:00:00+00'].map(at).join(''));
  const yms = [...tool(psql, psqlArgs(['-q', '-At', '-f', frozen])).out.matchAll(/YM=(\d{4})/g)].map(m => m[1]).join(',');
  record('job ID month follows Bangkok time across UTC boundaries', yms === '2610,2611,2701', `got ${yms}`);
  const platformMap = [['facebook','KFB'],['line','KLI'],['tiktok','KTK'],['instagram','KIG'],['หน้าร้าน','KWN'],['เพื่อนแนะนำ','KRF'],['other','KOT']];
  const mapped = platformMap.map(([platform, prefix]) => sql(`SELECT public.kmo_next_job_id(${sqlText(platform)});`).startsWith(`${prefix}-${ym}-`));
  record('job ID platform prefixes', mapped.every(Boolean), `${mapped.filter(Boolean).length}/7 mapped`);
}

async function runF8(today) {
  await clearFixtures();
  const date = findDow(plus(today, 1), 1);
  const request = uuid(8101);
  const first = parseJsonOutput(sql(call(date, plus(date, 3), request)));
  sql(`DELETE FROM public.bookings WHERE job_id=${sqlLiteral(first.job_id)};`);
  const orphanCount = sql(`SELECT count(*) FROM public.booking_requests r LEFT JOIN public.bookings b ON b.job_id=r.job_id WHERE b.job_id IS NULL;`);
  const attach = await asyncPsql(`SELECT public.attach_booking_images('${request}'::uuid, ARRAY[]::text[]);`);
  record('F8 delete cascades request row and leaves no orphan', orphanCount === '0' && sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${request}';`) === '0');
  record('F8 attach after delete returns KMO_REQUEST_NOT_FOUND', checkExpectedError(attach, 'KMO_REQUEST_NOT_FOUND'), attach.stderr);
  const retry = parseJsonOutput(sql(call(date, plus(date, 3), request)));
  record('F8 same request retries as new booking', first?.replay === false && retry?.replay === false && retry?.job_id !== first?.job_id && sql(`SELECT count(*) FROM public.booking_requests WHERE request_id='${request}';`) === '1', `first=${first?.job_id}, retry=${retry?.job_id}`);
  record('F8 retry has no raw unique violation', retry?.replay === false && retry?.job_id !== first?.job_id);
}

async function runF9(today) {
  await clearFixtures();
  const dates = [];
  for (let d = plus(today, 1); dates.length < 20; d = plus(d, 1)) if (dow(d) !== 2) dates.push(d);
  const mixed = await Promise.all([
    ...Array.from({ length: 20 }, (_, i) => asyncPsql(`SELECT public.generate_job_id('line');`)),
    ...dates.map((d, i) => asyncPsql(call(d, plus(d, 3), uuid(8200 + i)))),
  ]);
  const generated = mixed.slice(0, 20).filter(r => r.code === 0).map(r => r.stdout.trim());
  const bookingResults = mixed.slice(20).filter(r => r.code === 0).map(r => parseJsonOutput(r.stdout));
  const allIds = [...generated, ...bookingResults.map(r => r?.job_id)];
  const noUniqueError = mixed.every(r => !`${r.stdout}\n${r.stderr}`.includes('23505'));
  record('F9 mixed 40-way generator and booking concurrency', mixed.every(r => r.code === 0) && new Set(allIds).size === 40 && noUniqueError,
    `generated=${generated.length}/20 bookings=${bookingResults.length}/20 distinct=${new Set(allIds).size}/40 unique-errors=${mixed.filter(r => `${r.stdout}\n${r.stderr}`.includes('23505')).length}`);
  record('F9 generated IDs do not collide with bookings', generated.every(id => !bookingResults.some(r => r?.job_id === id)));

  await clearFixtures();
  const ym = sql("SELECT to_char(now() AT TIME ZONE 'Asia/Bangkok','YYMM');");
  const date = findDow(plus(today, 1), 1);
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('KLI-${ym}-0100','${date}','${plus(date,3)}');`);
  const next = sql("SELECT public.generate_job_id('line');");
  const nullPrefix = sql("SELECT public.generate_job_id(NULL);");
  record('F9 next ID follows maximum, keeps format, and NULL maps to KOT', next === `KLI-${ym}-0101` && /^[A-Z]{3}-[0-9]{4}-[0-9]{4}$/.test(next) && nullPrefix.startsWith('KOT-') && /^[A-Z]{3}-[0-9]{4}-[0-9]{4}$/.test(nullPrefix), `next=${next}, null=${nullPrefix}`);
  record('F9 generate_job_id signature/security/config/ACL unchanged', functionMetaMatches());
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('KLI-${ym}-9999','${date}','${plus(date,3)}');
    INSERT INTO public.booking_job_counters(prefix,ym,last_seq) VALUES ('KLI','${ym}',9998)
    ON CONFLICT (prefix,ym) DO UPDATE SET last_seq=9998;`);
  const overflow = sql("SELECT public.generate_job_id('line');");
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES (${sqlLiteral(overflow)},'${date}','${plus(date,3)}');
    DELETE FROM public.booking_job_counters WHERE prefix='KLI' AND ym='${ym}';`);
  const afterOverflow = sql("SELECT public.kmo_next_job_id('line');");
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES (${sqlLiteral(afterOverflow)},'${date}','${plus(date,3)}');`);
  record('F9 five digit wrapper ID and regex continuation do not collide',
    overflow === `KLI-${ym}-10000` && afterOverflow === `KLI-${ym}-10001` &&
    sql(`SELECT count(DISTINCT job_id) FROM public.bookings WHERE job_id IN ('KLI-${ym}-9999','${overflow}','${afterOverflow}');`) === '3',
    `generate_job_id=${overflow}, parsed maximum next=${afterOverflow}, unique rows=3`);
  const anonGenerate = await asyncPsql("SET ROLE anon; SELECT public.generate_job_id('line');");
  const anonCounter = await asyncPsql("SET ROLE anon; SELECT public.kmo_next_job_id('line');");
  record('F9 anon can call wrapper but not counter directly', anonGenerate.code === 0 && anonCounter.code !== 0, `wrapper=${anonGenerate.code}, counter=${anonCounter.code}`);
}

async function runMutants(migration, finalMigration = migration, t3bHash) {
  await clearFixtures();
  const constraint = "EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.booking_requests'::regclass AND conname='booking_requests_job_id_fkey' AND confdeltype='c' AND confupdtype='c')";
  const mutant = async (name, command, detail = '') => {
    const result = tool(psql, psqlArgs(['-c', command]), { allowFailure: true });
    const caught = result.status !== 0 && result.out.includes('ASSERTION_FAILED');
    record(`mutant rejected: ${name}`, caught, detail || result.out.split(/\r?\n/).find(line => line.includes('ASSERTION_FAILED')) || `exit=${result.status}`);
  };
  await mutant('FK/CASCADE removed', `BEGIN; ALTER TABLE public.booking_requests DROP CONSTRAINT booking_requests_job_id_fkey; SELECT test_support.assert(${constraint}, 'FK cascade invariant'); ROLLBACK;`);
  await mutant('ON DELETE CASCADE removed', `BEGIN; ALTER TABLE public.booking_requests DROP CONSTRAINT booking_requests_job_id_fkey; ALTER TABLE public.booking_requests ADD CONSTRAINT booking_requests_job_id_fkey FOREIGN KEY(job_id) REFERENCES public.bookings(job_id) ON DELETE RESTRICT ON UPDATE CASCADE; SELECT test_support.assert(${constraint}, 'delete cascade invariant'); ROLLBACK;`);

  const baselineFunctions = await readFile(path.join(repo, 'supabase/baseline/live-20261115/functions.sql'), 'utf8');
  const legacy = originalGenerateDefinition(baselineFunctions);
  await mutant('generate_job_id no longer shares the counter', `BEGIN; ${legacy} SELECT test_support.assert((SELECT public.kmo_next_job_id('line')) <> (SELECT public.generate_job_id('line')), 'shared counter invariant'); ROLLBACK;`);
  await mutant('generate_job_id ACL changed', `BEGIN; REVOKE ALL ON FUNCTION public.generate_job_id(text) FROM anon; SELECT test_support.assert((${functionMetaSql()}) = '1', 'ACL snapshot invariant'); ROLLBACK;`);
  await mutant('generate_job_id signature changed', `BEGIN; DROP FUNCTION public.generate_job_id(text); CREATE FUNCTION public.generate_job_id(p_platform varchar) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT 'KOT-0000-0000'::text $$; SELECT test_support.assert((${functionMetaSql()}) = '1', 'signature snapshot invariant'); ROLLBACK;`);
  await mutant('generate_job_id SECURITY DEFINER changed', `BEGIN; ALTER FUNCTION public.generate_job_id(text) SECURITY INVOKER; SELECT test_support.assert((${functionMetaSql()}) = '1', 'security snapshot invariant'); ROLLBACK;`);

  const counterMutant = `BEGIN;
SELECT replace(pg_get_functiondef('public.kmo_next_job_id(text)'::regprocedure), 'greatest(public.booking_job_counters.last_seq, EXCLUDED.last_seq - 1) + 1', 'public.booking_job_counters.last_seq') \\gexec
SELECT test_support.assert(public.kmo_next_job_id('line') <> public.kmo_next_job_id('line'), 'counter atomic increment invariant');
ROLLBACK;`;
  const counterFile = path.join(dataDir, 'mutant-counter.sql');
  await writeFile(counterFile, counterMutant);
  const counterResult = tool(psql, psqlArgs(['-f', counterFile]), { allowFailure: true });
  record('mutant rejected: counter upsert/increment removed', counterResult.status !== 0 && counterResult.out.includes('ASSERTION_FAILED'), counterResult.out.split(/\r?\n/).find(line => line.includes('ASSERTION_FAILED')) || `exit=${counterResult.status}`);

  const migrationSql = (await readFile(migration, 'utf8')).replaceAll('\r\n', '\n');
  const guarded = `IF NOT EXISTS (\n    SELECT 1 FROM pg_constraint\n    WHERE conrelid = 'public.booking_requests'::regclass\n      AND conname = 'booking_requests_job_id_fkey'\n  ) THEN`;
  const unguarded = migrationSql.replace(guarded, 'IF true THEN');
  if (unguarded === migrationSql) throw new Error('Could not build idempotency mutant');
  const migrationMutantFile = path.join(dataDir, 'mutant-migration.sql');
  await writeFile(migrationMutantFile, `BEGIN;\n${unguarded}\n${unguarded}\nROLLBACK;`);
  const migrationMutant = tool(psql, psqlArgs(['-f', migrationMutantFile]), { allowFailure: true });
  record('mutant rejected: migration is not idempotent', migrationMutant.status !== 0 && /already exists|duplicate/i.test(migrationMutant.out), migrationMutant.out.split(/\r?\n/).find(line => /already exists|duplicate/i.test(line)) || `exit=${migrationMutant.status}`);

  await mutant('rollback does not restore baseline function hash', `BEGIN; ALTER TABLE public.booking_requests DROP CONSTRAINT IF EXISTS booking_requests_job_id_fkey; SELECT test_support.assert((SELECT md5(pg_get_functiondef('public.generate_job_id(text)'::regprocedure))=hash FROM test_support.generate_job_id_before), 'rollback hash invariant'); ROLLBACK;`);
  const bookingDefinition = (await readFile(finalMigration, 'utf8')).replaceAll('\r\n', '\n');
  const rollback = (await readFile(path.join(repo, 'supabase/rollback/20261116100000_booking_rpc_followup_f8_f9.down.sql'), 'utf8')).replaceAll('\r\n', '\n');
  const restoredFunction = rollback.match(/CREATE OR REPLACE FUNCTION public\.create_booking\([^)]*\)[\s\S]*?\$function\$;/)?.[0];
  if (!restoredFunction || !bookingDefinition.includes('AND NOT EXISTS (') || !bookingDefinition.includes('public.holidays h WHERE h.date = d.day::date')) throw new Error('Cannot verify create_booking holiday or rollback mutant fixtures');
  // The good migration is idempotent; this final check ensures all mutant transactions rolled back.
  record('mutant transactions leave the working definitions intact', sql(`SELECT ${constraint} AND ((${functionMetaSql()}) = 1);`) === 't');
  await runBookingMutants(finalMigration);
  await runFinalBookingMutants(finalMigration, sql('SELECT public.kmo_today();'));
  await runHorizonMutants(finalMigration, t3bHash, sql('SELECT public.kmo_today();'));
}

async function runFinalBookingMutants(migration, today) {
  const source = (await readFile(migration, 'utf8')).replaceAll('\r\n', '\n');
  const fn = source.match(/CREATE OR REPLACE FUNCTION public\.create_booking\(p_payload jsonb, p_request_id uuid\)[\s\S]*?\$function\$;/)?.[0];
  if (!fn) throw new Error('Cannot load final create_booking mutant source');
  const expectedHash = sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));");
  const probeSet = {
    capacity: () => probeD2(today), lock: () => probeLock(today), dateStyle: () => probeDateStyle(today),
    tuesday: () => probeTuesday(today), cap: () => probeCap(today), workdays: () => probeWorkdayRules(today),
    boundaries: () => probeWorkdayBoundaries(today), appointmentHoliday: () => probeAppointmentHoliday(today),
    past: () => probePastAppointment(today), lockPickup: () => probeLockPickup(today), replayLock: () => probeReplayAfterLock(today),
    replayFirst: () => probeReplayBeforeValidation(today), badRequests: () => probeBadRequests(today),
    badNumbers: () => probeBadDateAndTotal(today), pickupRules: () => probePickupRules(today), farPickup: () => probeFarPickup(today),
    otherDayCap: () => probeDifferentDayCap(today), stored: () => probeStoredBooking(today),
    replayInsert: () => probeInsertAndFirstResponse(today), replayUnique: () => probeReplayAcrossDays(today),
    unmatchedUnique: () => probeUnmatchedUniqueViolation(today), canceledCapacity: () => probeCanceledCapacity(today),
    security: () => probeSecurityAndSearchPath(today), todayBoundary: () => probeTodayBoundary(today), currentDate: () => probeCurrentDate(today),
    fullRow: () => probeFullRow(today), blankRequired: () => probeBlankRequired(today),
  };
  const legacyProbes = [
    ['D2 detector on final function', () => probeD2(today)],
    ['lock detector on final function', () => probeLock(today)],
    ['DateStyle detector on final function', () => probeDateStyle(today)],
    ['Tuesday detector on final function', () => probeTuesday(today)],
    ['cap detector on final function', () => probeCap(today)],
    ['today-boundary probe self-check on final function', () => probeTodayBoundarySelfCheck(today)],
  ];
  for (const [name, probe] of legacyProbes) {
    await clearFixtures();
    const ok = await probe();
    record(name, ok);
    if (!ok) throw new Error(`${name} failed on final create_booking; mutant results would be invalid`);
  }
  const usedProbes = new Set();
  const replaceOnce = (definition, before, after, label) => {
    if (!definition.includes(before)) throw new Error(`Cannot find source text for ${label}`);
    if (definition.indexOf(before) !== definition.lastIndexOf(before)) throw new Error(`Ambiguous source text for ${label}`);
    const changed = definition.replace(before, after);
    if (changed === definition) throw new Error(`Could not construct mutant ${label}`);
    return changed;
  };
  const line = {
    lock: "  PERFORM pg_advisory_xact_lock(hashtext('kmo:booking:' || to_char(v_appointment, 'YYYY-MM-DD')));",
    replayAfterLock: `  SELECT b.* INTO v_existing\n  FROM public.booking_requests r JOIN public.bookings b ON b.job_id = r.job_id\n  WHERE r.request_id = p_request_id;\n  IF FOUND THEN\n    RETURN jsonb_build_object('job_id', v_existing.job_id, 'booking_id', v_existing.id, 'replay', true);\n  END IF;\n`,
    replayBeforeValidation: `  SELECT b.* INTO v_existing\n  FROM public.booking_requests r JOIN public.bookings b ON b.job_id = r.job_id\n  WHERE r.request_id = p_request_id;\n  IF FOUND THEN\n    RETURN jsonb_build_object('job_id', v_existing.job_id, 'booking_id', v_existing.id, 'replay', true);\n  END IF;\n`,
  };
  const mutants = [];
  const add = (id, name, transform, probes, helper = false) => mutants.push({ id, name, transform, probes, helper });
  const change = (id, name, before, after, probes) => add(id, name, text => replaceOnce(text, before, after, `${id} ${name}`), probes);
  const valueChange = (id, name, before, after, probes) => add(id, name, text => {
    const start = text.indexOf('  VALUES (v_job_id,'), end = text.indexOf('  RETURNING id INTO v_booking_id;', start);
    if (start < 0 || end < 0) throw new Error(`Cannot locate VALUES expressions for ${id} ${name}`);
    return text.slice(0, start) + replaceOnce(text.slice(start, end), before, after, `${id} ${name}`) + text.slice(end);
  }, probes);
  change('M1', 'holiday exclusion removed', '      AND NOT EXISTS (SELECT 1 FROM public.holidays h WHERE h.date = d.day::date)\n', '', ['workdays']);
  add('M2', 'weekday range shortcut', text => replaceOnce(text, `  SELECT count(*)::integer INTO v_workdays\n  FROM (\n    SELECT 1\n    FROM generate_series(v_appointment, v_pickup, interval '1 day') AS d(day)\n    WHERE extract(dow FROM d.day)::integer <> ALL(public.kmo_closed_weekdays())\n      AND NOT EXISTS (SELECT 1 FROM public.holidays h WHERE h.date = d.day::date)\n    LIMIT public.kmo_min_booking_workdays()\n  ) AS qualifying_workdays;`, `  IF v_pickup - v_appointment >= 2 THEN v_workdays := public.kmo_min_booking_workdays();\n  ELSE v_workdays := 1; END IF;`, 'M2'), ['workdays']);
  change('M3a', 'appointment boundary excluded', 'generate_series(v_appointment, v_pickup, interval', 'generate_series(v_appointment + 1, v_pickup, interval', ['boundaries']);
  change('M3b', 'pickup boundary excluded', 'generate_series(v_appointment, v_pickup, interval', 'generate_series(v_appointment, v_pickup - 1, interval', ['boundaries']);
  change('M4', 'Tuesday counted as workday', 'extract(dow FROM d.day)::integer <> ALL(public.kmo_closed_weekdays())', 'true', ['workdays']);
  change('M5', 'DateStyle-dependent lock key', "to_char(v_appointment, 'YYYY-MM-DD')", 'v_appointment::text', ['dateStyle']);
  change('M6', 'advisory lock removed', `${line.lock}\n`, '', ['lock','capacity']);
  change('M7', 'cap boundary changed', '>= public.kmo_booking_daily_cap()', '> public.kmo_booking_daily_cap()', ['cap']);
  change('M8', 'appointment weekday check disabled', 'IF extract(dow FROM v_appointment)::integer = ANY(public.kmo_closed_weekdays()) THEN', 'IF false THEN', ['tuesday']);
  add('M9', 'lock moved after capacity check', text => {
    let out = replaceOnce(text, `${line.lock}\n`, '', 'M9 remove lock');
    return replaceOnce(out, `  END IF;\n\n  v_job_id :=`, `  END IF;\n\n${line.lock}\n\n  v_job_id :=`, 'M9 move lock');
  }, ['lock','capacity']);
  change('M10', 'lock keyed by pickup date', "to_char(v_appointment, 'YYYY-MM-DD')", "to_char(v_pickup, 'YYYY-MM-DD')", ['lockPickup']);
  change('M11', 'appointment holiday check disabled', 'IF EXISTS (SELECT 1 FROM public.holidays WHERE date = v_appointment) THEN', 'IF false THEN', ['appointmentHoliday']);
  change('M12', 'past appointment check disabled', 'IF v_appointment < public.kmo_today() THEN', 'IF false THEN', ['past']);
  add('M13', 'post-lock replay check removed', text => {
    const lockAt = text.indexOf(line.lock), replayAt = text.indexOf(line.replayAfterLock, lockAt + line.lock.length);
    if (lockAt < 0 || replayAt < 0) throw new Error('Cannot locate M13 replay check after appointment lock');
    const changed = text.slice(0, replayAt) + text.slice(replayAt + line.replayAfterLock.length);
    if (changed === text) throw new Error('Could not construct M13 post-lock replay mutant');
    return changed;
  }, ['replayLock']);
  const helperPath = path.join(repo, 'supabase/migrations/20261116090000_booking_rpc_hardening.sql');
  const helperSource = (await readFile(helperPath, 'utf8')).replaceAll('\r\n', '\n');
  const helperFn = helperSource.match(/CREATE OR REPLACE FUNCTION public\.booking_uses_slot\([\s\S]*?\$function\$;/)?.[0];
  if (!helperFn) throw new Error('Cannot load booking_uses_slot from T3 migration');
  const helperHash = sql("SELECT md5(pg_get_functiondef('public.booking_uses_slot(text,text)'::regprocedure));");
  for (const [name, body] of [['always true', 'SELECT true'], ['always false', 'SELECT false']]) {
    add('M14', `booking_uses_slot ${name}`, () => {
      const changed = helperFn.replace(/  SELECT coalesce\([\s\S]*?\n\$function\$;/, `  ${body}\n$function$;`);
      if (changed === helperFn) throw new Error(`Could not construct M14 booking_uses_slot ${name}`);
      return changed;
    }, ['canceledCapacity'], true);
  }
  add('M15', 'pre-validation replay removed', text => {
    const lockAt = text.indexOf(line.lock), replayAt = text.indexOf(line.replayBeforeValidation);
    if (lockAt < 0 || replayAt < 0 || replayAt > lockAt) throw new Error('Cannot locate M15 replay check before appointment lock');
    const changed = text.slice(0, replayAt) + text.slice(replayAt + line.replayBeforeValidation.length);
    if (changed === text) throw new Error('Could not construct M15 pre-validation replay mutant');
    return changed;
  }, ['replayFirst']);
  change('M16', 'request and object validation disabled', 'IF p_request_id IS NULL OR p_payload IS NULL OR jsonb_typeof(p_payload) <> \'object\' THEN', 'IF false THEN', ['badRequests']);
  change('M17', 'required fields validation disabled', `IF nullif(trim(p_payload->>'customer_name'), '') IS NULL\n     OR nullif(trim(p_payload->>'phone'), '') IS NULL\n     OR nullif(trim(p_payload->>'brand'), '') IS NULL\n     OR nullif(trim(p_payload->>'product'), '') IS NULL\n     OR nullif(trim(p_payload->>'source'), '') IS NULL\n     OR nullif(trim(p_payload->>'appointment_date'), '') IS NULL THEN`, 'IF false THEN', ['badRequests']);
  change('M18', 'pickup required validation disabled', "IF nullif(trim(p_payload->>'pickup_date'), '') IS NULL THEN", 'IF false THEN', ['badRequests']);
  change('M19', 'date parse exception narrowed', 'EXCEPTION WHEN OTHERS THEN', 'EXCEPTION WHEN no_data_found THEN', ['badNumbers']);
  change('M20', 'infinite dates accepted', 'IF NOT isfinite(v_appointment) OR NOT isfinite(v_pickup)\n     OR ', 'IF ', ['badNumbers']);
  change('M21', 'nonfinite total accepted', "(v_total IS NOT NULL AND (v_total IN ('NaN'::numeric, 'Infinity'::numeric, '-Infinity'::numeric) OR v_total < 0))", 'false', ['badNumbers']);
  change('M22', 'negative total accepted', " OR v_total < 0", '', ['badNumbers']);
  change('M23', 'yesterday appointment accepted', 'v_appointment < public.kmo_today()', 'v_appointment < public.kmo_today() - 1', ['past']);
  change('M24', 'today appointment rejected', 'v_appointment < public.kmo_today()', 'v_appointment <= public.kmo_today()', ['todayBoundary']);
  change('M25', 'pickup-before-appointment check disabled', 'IF v_pickup < v_appointment THEN', 'IF false THEN', ['pickupRules']);
  change('M26', 'same-day pickup rejected too early', 'IF v_pickup < v_appointment THEN', 'IF v_pickup <= v_appointment THEN', ['pickupRules']);
  change('M27', 'minimum workdays comparison inclusive', 'IF v_workdays < public.kmo_min_booking_workdays() THEN', 'IF v_workdays <= public.kmo_min_booking_workdays() THEN', ['pickupRules']);
  change('M28', 'minimum workdays check disabled', 'IF v_workdays < public.kmo_min_booking_workdays() THEN', 'IF false THEN', ['pickupRules']);
  change('M29', 'workday LIMIT removed', '    LIMIT public.kmo_min_booking_workdays()\n', '', ['farPickup']);
  change('M30', 'capacity count omits appointment date', '      WHERE b.appointment_date = v_appointment\n        AND ', '      WHERE ', ['otherDayCap']);
  change('M31', 'fixed job ID', 'v_job_id := public.kmo_next_job_id(p_payload->>\'source\');', "v_job_id := 'FIXED-ID';", ['stored']);
  change('M32a', 'initial queue status changed', "'ยืนยัน', 'รอเริ่มงาน'", "'อื่น', 'รอเริ่มงาน'", ['stored']);
  change('M32b', 'initial production status changed', "'ยืนยัน', 'รอเริ่มงาน'", "'ยืนยัน', 'อื่น'", ['stored']);
  add('M33', 'stored fields not trimmed', text => {
    const values = text.indexOf('  VALUES (v_job_id,');
    if (values < 0) throw new Error('Cannot locate create_booking VALUES for M33');
    let tail = text.slice(values);
    for (const field of ['customer_name','phone','brand','product']) tail = replaceOnce(tail, `trim(p_payload->>'${field}')`, `p_payload->>'${field}'`, `M33 ${field}`);
    return text.slice(0, values) + tail;
  }, ['stored']);
  change('M34', 'idempotency insert removed', "  INSERT INTO public.booking_requests(request_id, job_id) VALUES (p_request_id, v_job_id);\n", '', ['replayInsert']);
  change('M35', 'first response marked replay', "'replay', false", "'replay', true", ['replayInsert']);
  change('M36', 'unique handler narrowed', 'EXCEPTION WHEN unique_violation THEN', 'EXCEPTION WHEN no_data_found THEN', ['replayUnique']);
  change('M37', 'unique handler replay disabled', '  IF FOUND THEN\n    RETURN jsonb_build_object(\'job_id\', v_existing.job_id, \'booking_id\', v_existing.id, \'replay\', true);\n  END IF;\n  RAISE;', '  IF false THEN\n    RETURN jsonb_build_object(\'job_id\', v_existing.job_id, \'booking_id\', v_existing.id, \'replay\', true);\n  END IF;\n  RAISE;', ['replayUnique']);
  change('M38', 'unmatched unique violation swallowed', '  RAISE;\nEND\n$function$;', 'END\n$function$;', ['unmatchedUnique']);
  change('M39', 'SECURITY INVOKER', 'VOLATILE SECURITY DEFINER', 'VOLATILE SECURITY INVOKER', ['security']);
  change('M40', 'search_path not pinned', 'SET search_path = public, pg_temp\n', '', ['security']);
  change('M41', 'booking_id hardcoded zero', "'booking_id', v_booking_id", "'booking_id', 0", ['replayInsert']);
  change('M42', 'Bangkok today replaced by session current_date', 'v_appointment < public.kmo_today()', 'v_appointment < current_date', ['currentDate']);
  valueChange('M43', 'source stored as NULL', "p_payload->>'source'", 'NULL', ['fullRow']);
  valueChange('M44', "source hardcoded to 'web'", "p_payload->>'source'", "'web'", ['fullRow']);
  valueChange('M45', 'source copied from brand', "p_payload->>'source'", "p_payload->>'brand'", ['fullRow']);
  valueChange('M46', 'customer_name stored as NULL', "trim(p_payload->>'customer_name')", 'NULL', ['fullRow']);
  valueChange('M47', "customer_name hardcoded to 'X'", "trim(p_payload->>'customer_name')", "'X'", ['fullRow']);
  valueChange('M48', 'customer_name copied from product', "trim(p_payload->>'customer_name')", "trim(p_payload->>'product')", ['fullRow']);
  valueChange('M49', 'phone stored as NULL', "trim(p_payload->>'phone')", 'NULL', ['fullRow']);
  valueChange('M50', "phone hardcoded to '0'", "trim(p_payload->>'phone')", "'0'", ['fullRow']);
  valueChange('M51', 'phone copied from customer_name', "trim(p_payload->>'phone')", "trim(p_payload->>'customer_name')", ['fullRow']);
  valueChange('M52', 'line_uid stored as NULL', "p_payload->>'line_uid'", 'NULL', ['fullRow']);
  valueChange('M53', "line_uid hardcoded to 'x'", "p_payload->>'line_uid'", "'x'", ['fullRow']);
  valueChange('M54', 'line_uid copied from model', "p_payload->>'line_uid'", "p_payload->>'model'", ['fullRow']);
  valueChange('M55', 'brand stored as NULL', "trim(p_payload->>'brand')", 'NULL', ['fullRow']);
  valueChange('M56', "brand hardcoded to 'x'", "trim(p_payload->>'brand')", "'x'", ['fullRow']);
  valueChange('M57', 'brand copied from product', "trim(p_payload->>'brand')", "trim(p_payload->>'product')", ['fullRow']);
  valueChange('M58', 'model stored as NULL', "p_payload->>'model'", 'NULL', ['fullRow']);
  valueChange('M59', "model hardcoded to 'x'", "p_payload->>'model'", "'x'", ['fullRow']);
  valueChange('M60', 'model copied from color', "p_payload->>'model'", "p_payload->>'color'", ['fullRow']);
  valueChange('M61', 'product stored as NULL', "trim(p_payload->>'product')", 'NULL', ['fullRow']);
  valueChange('M62', "product hardcoded to 'x'", "trim(p_payload->>'product')", "'x'", ['fullRow']);
  valueChange('M63', 'product copied from brand', "trim(p_payload->>'product')", "trim(p_payload->>'brand')", ['fullRow']);
  valueChange('M64', 'color stored as NULL', "p_payload->>'color'", 'NULL', ['fullRow']);
  valueChange('M65', "color hardcoded to 'x'", "p_payload->>'color'", "'x'", ['fullRow']);
  valueChange('M66', 'color copied from model', "p_payload->>'color'", "p_payload->>'model'", ['fullRow']);
  valueChange('M67', 'appointment_date stored as NULL', 'v_appointment', 'NULL', ['fullRow']);
  valueChange('M68', 'appointment_date hardcoded to 2099', 'v_appointment', "date '2099-01-01'", ['fullRow']);
  valueChange('M69', 'appointment_date copied from pickup', 'v_appointment', 'v_pickup', ['fullRow']);
  valueChange('M70', 'pickup_date stored as NULL', 'v_pickup', 'NULL', ['fullRow']);
  valueChange('M71', 'pickup_date copied from appointment', 'v_pickup', 'v_appointment', ['fullRow']);
  valueChange('M72', 'pickup_date incremented by one', 'v_pickup', 'v_pickup + 1', ['fullRow']);
  valueChange('M73', 'queue_status stored as NULL', "'ยืนยัน'", 'NULL', ['fullRow']);
  valueChange('M74', "queue_status hardcoded to 'รอเริ่มงาน'", "'ยืนยัน'", "'รอเริ่มงาน'", ['fullRow']);
  valueChange('M75', "queue_status hardcoded to 'ยกเลิก'", "'ยืนยัน'", "'ยกเลิก'", ['fullRow']);
  valueChange('M76', 'production_status stored as NULL', "'รอเริ่มงาน'", 'NULL', ['fullRow']);
  valueChange('M77', "production_status hardcoded to 'ยืนยัน'", "'รอเริ่มงาน'", "'ยืนยัน'", ['fullRow']);
  valueChange('M78', "production_status hardcoded to 'เสร็จ'", "'รอเริ่มงาน'", "'เสร็จ'", ['fullRow']);
  valueChange('M79', 'cart_meta stored as NULL', "p_payload->'cart_meta'", 'NULL', ['fullRow']);
  valueChange('M80', "cart_meta hardcoded to '{}'", "p_payload->'cart_meta'", "'{}'::jsonb", ['fullRow']);
  valueChange('M81', 'cart_meta converted to JSON string', "p_payload->'cart_meta'", "to_jsonb(p_payload->>'cart_meta')", ['fullRow']);
  valueChange('M82', 'estimated_total stored as NULL', 'v_total', 'NULL', ['fullRow']);
  valueChange('M83', 'estimated_total hardcoded to zero', 'v_total', '0', ['fullRow']);
  valueChange('M84', 'estimated_total incremented', 'v_total', 'v_total + 1', ['fullRow']);
  valueChange('M85', 'source_page stored as NULL', "p_payload->>'source_page'", 'NULL', ['fullRow']);
  valueChange('M86', "source_page hardcoded to 'x'", "p_payload->>'source_page'", "'x'", ['fullRow']);
  valueChange('M87', 'source_page copied from source', "p_payload->>'source_page'", "p_payload->>'source'", ['fullRow']);
  add('M88', 'pre-lock replay job_id hardcoded', text => {
    const before = "'job_id', v_existing.job_id", after = "'job_id', 'X'";
    if (text.split(before).length !== 4) throw new Error('M88 expected both replay job_id expressions');
    return text.replaceAll(before, after);
  }, ['fullRow']);
  add('M89', 'pre-lock replay booking_id hardcoded', text => {
    const before = "'booking_id', v_existing.id", after = "'booking_id', 0";
    if (text.split(before).length !== 4) throw new Error('M89 expected both replay booking_id expressions');
    return text.replaceAll(before, after);
  }, ['fullRow']);
  const replayReturn = "    RETURN jsonb_build_object('job_id', v_existing.job_id, 'booking_id', v_existing.id, 'replay', true);";
  add('M90', 'pre-lock replay overwrites booking', text => {
    const at = text.indexOf(replayReturn);
    if (at < 0 || text.indexOf(replayReturn, at + replayReturn.length) < 0) throw new Error('M90 cannot locate both replay returns');
    return text.slice(0, at) + `    UPDATE public.bookings SET customer_name = trim(p_payload->>'customer_name'), pickup_date = (p_payload->>'pickup_date')::date WHERE id = v_existing.id;\n` + text.slice(at);
  }, ['fullRow']);
  add('M91', 'post-lock replay overwrites booking', text => {
    const first = text.indexOf(replayReturn), at = text.indexOf(replayReturn, first + replayReturn.length);
    if (first < 0 || at < 0) throw new Error('M91 cannot locate post-lock replay return');
    return text.slice(0, at) + `    UPDATE public.bookings SET customer_name = trim(p_payload->>'customer_name'), pickup_date = (p_payload->>'pickup_date')::date WHERE id = v_existing.id;\n` + text.slice(at);
  }, ['fullRow']);
  for (const [id, field] of [['M92','customer_name'],['M93','phone'],['M94','brand'],['M95','product'],['M96','source'],['M97','appointment_date']]) {
    const before = `nullif(trim(p_payload->>'${field}'), '') IS NULL`;
    const after = `nullif(p_payload->>'${field}', '') IS NULL`;
    change(id, `${field} required check does not trim`, before, after, ['blankRequired']);
  }
  mutants.find(m => m.id === 'M97').equivalent = 'date cast still rejects whitespace with KMO_BAD_REQUEST';
  mutants.find(m => m.id === 'M29').equivalent = 'with the T3c gate, no accepted call scans beyond 180 days; the LIMIT only stops after reaching the minimum, so removing it preserves the count threshold result';

  const allProbes = [...new Set(mutants.flatMap(m => m.probes))];
  for (const key of allProbes) {
    await clearFixtures();
    const ok = key === 'fullRow' ? await probeFullRow(today, true)
      : key === 'blankRequired' ? await probeBlankRequired(today, true) : await probeSet[key]();
    record(`final mutant probe baseline ${key}`, ok);
    usedProbes.add(key);
    if (!ok) throw new Error(`final mutant probe ${key} failed on original function; mutant results would be invalid`);
  }
  for (const mutant of mutants) {
    const { id, name, probes } = mutant;
    const definition = mutant.helper ? mutant.transform() : mutant.transform(fn);
    if (definition === fn) throw new Error(`Could not construct final create_booking mutant ${id} ${name}`);
    const file = path.join(dataDir, `mutant-final-${id}-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.sql`);
    await writeFile(file, `${definition}\n`);
    let detected = false;
    let detail = '';
    try {
      fileSql(file); // Commit the mutant so all concurrent sessions see it.
      for (const key of probes) {
        await clearFixtures();
        if (!(await probeSet[key]())) { detected = true; detail = `killed by ${key}`; break; }
      }
    if (!detected) detail = mutant.equivalent
      ? `equivalent: ${mutant.equivalent}; ${path.relative(repo, migration)}:57`
      : `survived probes=${probes.join(',')}`;
    } finally {
      if (mutant.helper) {
        fileSql(helperPath);
        fileSql(migration);
      } else fileSql(migration);
      const signature = mutant.helper ? 'public.booking_uses_slot(text,text)' : 'public.create_booking(jsonb,uuid)';
      const restoredHash = sql(`SELECT md5(pg_get_functiondef('${signature}'::regprocedure));`);
      const expected = mutant.helper ? helperHash : expectedHash;
      if (restoredHash !== expected) throw new Error(`Failed to restore ${id} ${name}: ${restoredHash}`);
      if (mutant.helper && sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));") !== expectedHash) {
        throw new Error(`Failed to restore final create_booking after ${id} ${name}`);
      }
    }
    record(`${mutant.equivalent ? 'mutant equivalent' : 'mutant rejected'}: create_booking final ${id} ${name}`, detected || Boolean(mutant.equivalent), detail);
  }
  if (usedProbes.size !== allProbes.length) throw new Error('Some final mutant probes were not run against the original function');
}

async function runBookingMutants(migration) {
  const source = (await readFile(migration, 'utf8')).replaceAll('\r\n', '\n');
  const fn = source.match(/CREATE OR REPLACE FUNCTION public\.create_booking\(p_payload jsonb, p_request_id uuid\)[\s\S]*?\$function\$;/)?.[0];
  const rollbackSource = (await readFile(path.join(repo, 'supabase/rollback/20261116100000_booking_rpc_followup_f8_f9.down.sql'), 'utf8')).replaceAll('\r\n', '\n');
  const rollbackFn = rollbackSource.match(/CREATE OR REPLACE FUNCTION public\.create_booking\(p_payload jsonb, p_request_id uuid\)[\s\S]*?\$function\$;/)?.[0];
  if (!fn || !rollbackFn) throw new Error('Cannot load create_booking mutant sources');
  const run = async (name, definition, body) => {
    if (definition === fn) throw new Error(`Could not construct create_booking mutant: ${name}`);
    const file = path.join(dataDir, `mutant-booking-${name.replaceAll(/[^a-z0-9]+/gi, '-')}.sql`);
    await writeFile(file, `BEGIN;\n${definition}\n${body}\nROLLBACK;\n`);
    const result = tool(psql, psqlArgs(['-f', file]), { allowFailure: true });
    record(`mutant rejected: create_booking ${name}`, result.status !== 0 && result.out.includes('ASSERTION_FAILED'), result.out.split(/\r?\n/).filter(line => /ERROR:|ASSERTION_FAILED/.test(line)).at(-1) || `exit=${result.status}`);
  };
  const appointment = findDow(plus(sql('SELECT public.kmo_today();'), 7), 1);
  const pickup = plus(appointment, 2);
  const holiday = pickup;
  const holidayFixture = `INSERT INTO public.holidays(date,reason) VALUES ('${holiday}','mutant fixture');\nSELECT test_support.expect_error(${sqlLiteral(call(appointment, pickup, uuid(5901)))}, 'KMO_MIN_WORKDAYS');`;
  const noHoliday = fn.replace('      AND NOT EXISTS (SELECT 1 FROM public.holidays h WHERE h.date = d.day::date)\n', '');
  await run('holiday exclusion removed', noHoliday, holidayFixture);
  const shortcut = fn.replace(/  SELECT count\(\*\)::integer INTO v_workdays[\s\S]*?  \) AS qualifying_workdays;/, `  IF v_pickup - v_appointment >= 2 THEN\n    v_workdays := public.kmo_min_booking_workdays();\n  ELSE\n    SELECT count(*)::integer INTO v_workdays FROM generate_series(v_appointment, v_pickup, interval '1 day') AS d(day) WHERE extract(dow FROM d.day)::integer <> ALL(public.kmo_closed_weekdays());\n  END IF;`);
  await run('shortcut restored', shortcut, holidayFixture);
  const thu = plus(appointment, 3), fri = plus(appointment, 4);
  const acceptedFixture = `DO $test$ BEGIN BEGIN PERFORM public.create_booking(${sqlLiteral(jsonAscii(payload(thu, fri)))}::jsonb, '${uuid(5902)}'::uuid); EXCEPTION WHEN OTHERS THEN RAISE EXCEPTION 'ASSERTION_FAILED: two inclusive workdays should pass'; END; END $test$;`;
  await run('appointment boundary excluded', fn.replace('generate_series(v_appointment, v_pickup, interval', 'generate_series(v_appointment + 1, v_pickup, interval'), acceptedFixture);
  await run('pickup boundary excluded', fn.replace('generate_series(v_appointment, v_pickup, interval', 'generate_series(v_appointment, v_pickup - 1, interval'), acceptedFixture);
  const monday = findDow(plus(sql('SELECT public.kmo_today();'), 7), 1), tuesday = plus(monday, 1);
  await run('Tuesday exclusion removed', fn.replace('extract(dow FROM d.day)::integer <> ALL(public.kmo_closed_weekdays())', 'true'), `SELECT test_support.expect_error(${sqlLiteral(call(monday, tuesday, uuid(5903)))}, 'KMO_MIN_WORKDAYS');`);
  const badRollbackFn = rollbackFn.replace('IF v_pickup < v_appointment THEN', 'IF v_pickup <= v_appointment THEN');
  const hashCheck = `SELECT test_support.assert(md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure))=(SELECT hash FROM test_support.create_booking_before), 'rollback must restore c54decf1 create_booking hash');`;
  await run('rollback definition differs from c54decf1', badRollbackFn, hashCheck);
}

function exactBookingFunction(source) {
  return source.replaceAll('\r\n', '\n').match(/CREATE OR REPLACE FUNCTION public\.create_booking\(p_payload jsonb, p_request_id uuid\)[\s\S]*?\$function\$;/)?.[0] ?? null;
}
function bookingMetaSnapshot() {
  return sql(`SELECT p.proargtypes::text||'|'||p.prorettype::text||'|'||p.prosecdef::text||'|'||coalesce(p.proconfig::text,'NULL')||'|'||coalesce(p.proacl::text,'NULL') FROM pg_proc p WHERE p.oid='public.create_booking(jsonb,uuid)'::regprocedure;`);
}
function monthAppointments(today) {
  const [year, month, day] = today.split('-').map(Number), dates = [];
  for (let i = 0; i < 12; i++) {
    let value = new Date(Date.UTC(year, month - 1 + i, Math.min(day, 25))).toISOString().slice(0, 10);
    if (value <= today) value = plus(today, 1); // test-only: day 26-31 would put month 0 in the past
    while (dow(value) === 2) value = plus(value, 1);
    dates.push(value);
  }
  return dates;
}
async function functionOutcome(fn, appointment, pickup, request) {
  const body = sqlLiteral(jsonAscii(payload(appointment, pickup)));
  const result = await asyncPsql(`DO $x$ BEGIN PERFORM ${fn}(${body}::jsonb,'${request}'::uuid); RAISE NOTICE 'RESULT:OK'; EXCEPTION WHEN OTHERS THEN RAISE NOTICE 'RESULT:%|%',SQLSTATE,SQLERRM; END $x$;`);
  return `${result.stdout}\n${result.stderr}`.match(/RESULT:[^\r\n]*/)?.[0] ?? '';
}
async function pickupPerformance(today) {
  const day = findDow(plus(today, 7), 1), runs = 5;
  const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
  const measure = async (fn, pickup, base) => {
    const values = [];
    for (let i = 0; i < runs; i++) {
      await clearFixtures();
      const start = performance.now();
      const result = await asyncPsql(`SELECT ${fn}(${sqlLiteral(jsonAscii(payload(day, pickup)))}::jsonb,'${uuid(base + i)}'::uuid);`);
      values.push(performance.now() - start);
      if (pickup === '9999-12-31' && fn === 'public.create_booking' && result.code === 0) throw new Error('T3c accepted 9999-12-31 during timing probe');
    }
    return median(values);
  };
  const t3bFar = await measure('test_support.create_booking_t3b', '9999-12-31', 23000);
  const near = await measure('public.create_booking', plus(day, 3), 23100);
  const t3cFar = await measure('public.create_booking', '9999-12-31', 23200);
  const ratio = (t3cFar - near) / (t3bFar - near);
  const ok = t3bFar > near && ratio < 0.5;
  record('relative pickup cost T3c versus T3b', ok, `median_ms T3b_far=${t3bFar.toFixed(2)} near=${near.toFixed(2)} T3c_far=${t3cFar.toFixed(2)} ratio=${ratio.toFixed(3)}`);
  return ok;
}
async function runPickupHorizonTests(today, t3bMigration, t3cMigration, t3cRollback) {
  const t3b = exactBookingFunction(await readFile(t3bMigration, 'utf8'));
  const t3c = exactBookingFunction(await readFile(t3cMigration, 'utf8'));
  const rollback = exactBookingFunction(await readFile(t3cRollback, 'utf8'));
  if (!t3b || !t3c || !rollback) throw new Error('Cannot read T3b/T3c create_booking definitions');
  const expected = t3b.replace('DECLARE\n', 'DECLARE\n  c_max_pickup_horizon_days constant integer := 180;\n')
    .replace('  SELECT count(*)::integer INTO v_workdays\n', `  IF v_pickup - v_appointment > c_max_pickup_horizon_days THEN\n    RAISE EXCEPTION 'KMO_BAD_REQUEST' USING ERRCODE = 'P0001';\n  END IF;\n\n  SELECT count(*)::integer INTO v_workdays\n`);
  record('T3c structural diff only adds constant and gate', t3c === expected, `exact=${t3c === expected}`);
  record('T3c rollback exactly restores T3b', rollback === t3b, `exact=${rollback === t3b}`);
  record('T3c metadata before apply matches T3b', bookingMetaSnapshot() === sql(`SELECT argtypes||'|'||prorettype::text||'|'||prosecdef::text||'|'||proconfig||'|'||proacl FROM test_support.create_booking_before;`));

  sql('CREATE SCHEMA IF NOT EXISTS test_support;');
  const copy = t3b.replace('public.create_booking(', 'test_support.create_booking_t3b(')
    .replace('SET search_path = public, pg_temp', 'SET search_path = public, test_support, pg_temp');
  const copyPath = path.join(dataDir, 't3b-create-booking.sql');
  await writeFile(copyPath, `${copy}\n`);
  fileSql(copyPath);
  await pickupPerformance(today);

  const dates = monthAppointments(today), sources = ['facebook', 'line', 'tiktok', 'instagram', 'หน้าร้าน', 'เพื่อนแนะนำ', 'อื่น'];
  let boundary = true, attempt = 0;
  for (const appointment of dates) for (let i = 0; i < sources.length; i++) {
    const extra = { source: sources[i], estimated_total: i % 2 ? 25 : null };
    await clearFixtures();
    const accepted = await asyncPsql(call(appointment, plus(appointment, 180), uuid(24000 + attempt++), extra));
    boundary &&= accepted.code === 0;
    await clearFixtures();
    const rejected = await asyncPsql(call(appointment, plus(appointment, 181), uuid(25000 + attempt++), extra));
    boundary &&= checkExpectedError(rejected, 'KMO_BAD_REQUEST') && checkSqlstate(rejected, 'P0001');
  }
  for (const days of [182, 365]) {
    await clearFixtures(); const date = dates[0], result = await asyncPsql(call(date, plus(date, days), uuid(26000 + days)));
    boundary &&= checkExpectedError(result, 'KMO_BAD_REQUEST') && checkSqlstate(result, 'P0001');
  }
  record('180 passes and 181/182/365 reject across months and all sources', boundary, `months=${dates.length} sources=${sources.length}; estimated_total NULL and present`);

  let extreme = true;
  for (const [suffix, pickup] of [['9999', '9999-12-31'], ['max', '5874897-12-31']]) {
    await clearFixtures(); const request = uuid(suffix === '9999' ? 27000 : 27001);
    const result = await asyncPsql(call(dates[0], pickup, request));
    extreme &&= checkExpectedError(result, 'KMO_BAD_REQUEST') && checkSqlstate(result, 'P0001')
      && sql(`SELECT (SELECT count(*) FROM public.bookings WHERE pickup_date='${pickup}'::date)+(SELECT count(*) FROM public.booking_requests WHERE request_id='${request}'::uuid);`) === '0';
  }
  record('9999 and maximum finite date reject without persisted rows', extreme);

  const appointment = dates[0], far = plus(appointment, 181); let order = true;
  await clearFixtures();
  const holidays = Array.from({ length: 181 }, (_, i) => `(date '${plus(appointment, i + 1)}','horizon order')`).join(',');
  sql(`INSERT INTO public.holidays(date,reason) VALUES ${holidays};`);
  const d1far = await asyncPsql(call(appointment, far, uuid(27100)));
  const d1edge = await asyncPsql(call(appointment, plus(appointment, 180), uuid(27101)));
  const d1 = checkExpectedError(d1far, 'KMO_BAD_REQUEST') && checkExpectedError(d1edge, 'KMO_MIN_WORKDAYS');
  record('horizon d1 precedes workday scan', d1, `181=${d1far.stderr.split(/\r?\n/)[0]}; 180=${d1edge.stderr.split(/\r?\n/)[0]}`);
  await clearFixtures();
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('HORIZON-FULL-1','${appointment}','${plus(appointment, 3)}'),('HORIZON-FULL-2','${appointment}','${plus(appointment, 3)}'),('HORIZON-FULL-3','${appointment}','${plus(appointment, 3)}');`);
  const d2result = await asyncPsql(call(appointment, far, uuid(27102)));
  const d2 = checkExpectedError(d2result, 'KMO_BAD_REQUEST');
  record('horizon d2 precedes full-day capacity', d2, d2result.stderr.split(/\r?\n/)[0]);
  const replayRequest = uuid(27103); await clearFixtures(); await asyncPsql(call(appointment, plus(appointment, 3), replayRequest));
  const replay = await asyncPsql(call(appointment, far, replayRequest)); const replayOk = replay.code === 0 && parseJsonOutput(replay.stdout)?.replay === true;
  await clearFixtures(); const pastResult = await asyncPsql(call(plus(today, -1), plus(today, 200), uuid(27104)));
  const pastOk = checkExpectedError(pastResult, 'KMO_APPOINT_PAST');
  const closed = findDow(plus(today, 7), 2);
  const closedResult = await asyncPsql(call(closed, plus(closed, 200), uuid(27105)));
  const closedOk = checkExpectedError(closedResult, 'KMO_APPOINT_CLOSED_WEEKDAY');
  await clearFixtures(); sql(`INSERT INTO public.holidays(date,reason) VALUES ('${appointment}','d3 holiday');`);
  const holidayResult = await asyncPsql(call(appointment, far, uuid(27106)));
  const holidayOk = checkExpectedError(holidayResult, 'KMO_APPOINT_HOLIDAY');
  await clearFixtures();
  const beforeResult = await asyncPsql(call(appointment, plus(appointment, -181), uuid(27107)));
  const beforeOk = checkExpectedError(beforeResult, 'KMO_PICKUP_BEFORE_APPOINT');
  const future = findDow(plus(today, 300), 1); await clearFixtures();
  const futureResult = await asyncPsql(call(future, plus(future, 10), uuid(27108)));
  const futureOk = futureResult.code === 0;
  order = d1 && d2 && replayOk && pastOk && closedOk && holidayOk && beforeOk && futureOk;
  record('horizon d3 replay remains first', replayOk);
  record('horizon d3 precedes past-date check', pastOk, pastResult.stderr.split(/\r?\n/)[0]);
  record('horizon d3 precedes closed-weekday check', closedOk, closedResult.stderr.split(/\r?\n/)[0]);
  record('horizon d3 precedes appointment-holiday check', holidayOk, holidayResult.stderr.split(/\r?\n/)[0]);
  record('horizon d3 preserves pickup-before-appointment error', beforeOk, beforeResult.stderr.split(/\r?\n/)[0]);
  record('horizon measured from appointment, not today', futureOk);

  const differential = [[appointment, plus(appointment, 3)], [appointment, plus(appointment, 180)],
    [future, plus(future, 10)], ['5874897-12-20', '5874897-12-27']];
  let same = true;
  for (let i = 0; i < differential.length; i++) {
    const [a, p] = differential[i]; await clearFixtures();
    const before = await functionOutcome('test_support.create_booking_t3b', a, p, uuid(27200 + i));
    await clearFixtures(); const after = await functionOutcome('public.create_booking', a, p, uuid(27300 + i));
    same &&= before === after;
  }
  record('T3b/T3c differential outcomes match within horizon', same, `cases=${differential.length}; includes near maximum date`);
}

async function runHorizonMutants(migration, t3bHash, today) {
  const source = (await readFile(migration, 'utf8')).replaceAll('\r\n', '\n');
  const fn = exactBookingFunction(source);
  const rollbackPath = path.join(repo, 'supabase/rollback/20261116110000_booking_rpc_pickup_horizon.down.sql');
  const rollback = exactBookingFunction(await readFile(rollbackPath, 'utf8'));
  const gate = `  IF v_pickup - v_appointment > c_max_pickup_horizon_days THEN\n    RAISE EXCEPTION 'KMO_BAD_REQUEST' USING ERRCODE = 'P0001';\n  END IF;\n\n`;
  if (!fn || !fn.includes(gate) || !rollback) throw new Error('Cannot load C1-C30 source fixtures');
  const baseHash = sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));");
  const farCall = async (days, source = 'line', extra = {}) => {
    await clearFixtures(); const day = findDow(plus(today, 7), 1);
    return asyncPsql(call(day, plus(day, days), randomUUID(), { source, ...extra }));
  };
  const run = async (id, name, mutant, probe) => {
    const file = path.join(dataDir, `mutant-C${id}.sql`);
    await writeFile(file, `${mutant}\n`);
    let rejected = false, detail = '';
    try {
      fileSql(file);
      rejected = await probe();
      detail = rejected ? 'probe distinguished mutant' : 'survived';
    } catch (error) { detail = `mutation execution failed: ${error.message}`; }
    finally {
      fileSql(migration);
      if (sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));") !== baseHash) throw new Error(`Failed to restore function after C${id}`);
    }
    record(`mutant rejected: C${id} ${name}`, rejected, detail);
  };
  const change = (text, before, after) => {
    if (!text.includes(before)) throw new Error(`Cannot construct mutant from ${before}`);
    return text.replace(before, after);
  };
  const intervalGate = (name, mutant, probe) => run(name, name, mutant, probe);
  const day = findDow(plus(today, 7), 1), far = plus(day, 181);
  await intervalGate('1 gate removed', fn.replace(gate, ''), async () => !(await probeFarPickup(today)));
  await intervalGate('2 greater-than becomes greater-or-equal', change(fn, ' > c_max_pickup_horizon_days', ' >= c_max_pickup_horizon_days'), async () => {
    await clearFixtures(); return (await asyncPsql(call(day, plus(day,180), randomUUID()))).code !== 0;
  });
  await intervalGate('3 maximum becomes 181', change(fn, 'integer := 180;', 'integer := 181;'), async () => (await farCall(181)).code === 0);
  await intervalGate('4 maximum becomes 179', change(fn, 'integer := 180;', 'integer := 179;'), async () => (await farCall(180)).code !== 0);
  await intervalGate('5 maximum becomes 365', change(fn, 'integer := 180;', 'integer := 365;'), async () => (await farCall(181)).code === 0);
  await intervalGate('6 distance measured from today', change(fn, 'v_pickup - v_appointment > c_max_pickup_horizon_days', 'v_pickup - public.kmo_today() > c_max_pickup_horizon_days'), async () => {
    const future = findDow(plus(today,300),1); await clearFixtures(); return (await asyncPsql(call(future,plus(future,10),randomUUID()))).code !== 0;
  });
  await intervalGate('7 distance direction reversed', change(fn, 'v_pickup - v_appointment > c_max_pickup_horizon_days', 'v_appointment - v_pickup > c_max_pickup_horizon_days'), async () => (await farCall(181)).code === 0);
  const lockLine = "  PERFORM pg_advisory_xact_lock(hashtext('kmo:booking:' || to_char(v_appointment, 'YYYY-MM-DD')));";
  const moved = fn.replace(gate,'').replace(lockLine, `${gate}${lockLine}`);
  await intervalGate('8 gate moved after workday count', moved, async () => {
    await clearFixtures(); const values=Array.from({length:181},(_,i)=>`(date '${plus(day,i+1)}','C8')`).join(','); sql(`INSERT INTO public.holidays(date,reason) VALUES ${values};`);
    return checkExpectedError(await asyncPsql(call(day,plus(day,181),randomUUID())),'KMO_MIN_WORKDAYS');
  });
  const beforeCapacity = fn.replace(gate,'').replace('  v_job_id :=', `${gate}  v_job_id :=`);
  await intervalGate('9 gate moved after capacity check', beforeCapacity, async () => {
    await clearFixtures(); sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date) VALUES ('C9a','${day}','${plus(day,3)}'),('C9b','${day}','${plus(day,3)}'),('C9c','${day}','${plus(day,3)}');`);
    return checkExpectedError(await asyncPsql(call(day,far,randomUUID())),'KMO_DAY_FULL');
  });
  const absGate = `  IF abs(v_pickup - v_appointment) > c_max_pickup_horizon_days THEN\n    RAISE EXCEPTION 'KMO_BAD_REQUEST' USING ERRCODE = 'P0001';\n  END IF;\n\n`;
  const beforePickup = fn.replace(gate,'').replace('  IF v_pickup < v_appointment THEN', `${absGate}  IF v_pickup < v_appointment THEN`);
  await intervalGate('10 gate moved before pickup-before with absolute distance', beforePickup, async () => checkExpectedError(await asyncPsql(call(day,plus(day,-181),randomUUID())),'KMO_BAD_REQUEST'));
  for (const [id, before] of [['11a','  IF v_appointment < public.kmo_today() THEN'],['11b','  IF extract(dow FROM v_appointment)::integer = ANY(public.kmo_closed_weekdays()) THEN'],['11c','  IF EXISTS (SELECT 1 FROM public.holidays WHERE date = v_appointment) THEN']]) {
    const movedBefore = fn.replace(gate,'').replace(before,`${gate}${before}`);
    const probe = id==='11a' ? async()=>checkExpectedError(await asyncPsql(call(plus(today,-1),plus(today,200),randomUUID())),'KMO_BAD_REQUEST')
      : id==='11b' ? async()=>{const closed=findDow(plus(today,7),2);return checkExpectedError(await asyncPsql(call(closed,plus(closed,200),randomUUID())),'KMO_BAD_REQUEST');}
      : async()=>{await clearFixtures();sql(`INSERT INTO public.holidays(date,reason) VALUES ('${day}','C11c')`);return checkExpectedError(await asyncPsql(call(day,plus(day,200),randomUUID())),'KMO_BAD_REQUEST');};
    await intervalGate(id, movedBefore, probe);
  }
  const replayBlock = `  SELECT b.* INTO v_existing\n  FROM public.booking_requests r JOIN public.bookings b ON b.job_id = r.job_id\n  WHERE r.request_id = p_request_id;\n  IF FOUND THEN\n    RETURN jsonb_build_object('job_id', v_existing.job_id, 'booking_id', v_existing.id, 'replay', true);\n  END IF;\n`;
  const earlyGate = `  IF (p_payload->>'pickup_date')::date - (p_payload->>'appointment_date')::date > c_max_pickup_horizon_days THEN\n    RAISE EXCEPTION 'KMO_BAD_REQUEST' USING ERRCODE = 'P0001';\n  END IF;\n\n`;
  const beforeReplay = fn.replace(gate,'').replace(replayBlock, `${earlyGate}${replayBlock}`);
  await intervalGate('12 gate before replay', beforeReplay, async()=>{const req=randomUUID();await clearFixtures();await asyncPsql(call(day,plus(day,3),req));return (await asyncPsql(call(day,far,req))).code!==0;});
  for (const [id, old, next, state] of [
    ['13','KMO_BAD_REQUEST','KMO_MIN_WORKDAYS','P0001'], ['14','KMO_BAD_REQUEST','KMO_PICKUP_BEFORE_APPOINT','P0001'],
    ['15','KMO_BAD_REQUEST','KMO_PICKUP_TOO_FAR','P0001'], ['16','KMO_BAD_REQUEST','KMO_BAD_REQUEST','22023']]) {
    const changed=fn.replace(gate,gate.replace(`RAISE EXCEPTION '${old}' USING ERRCODE = 'P0001';`,`RAISE EXCEPTION '${next}' USING ERRCODE = '${state}';`));
    await intervalGate(id, changed, async()=>{const result=await farCall(181);return !checkExpectedError(result,'KMO_BAD_REQUEST')||!checkSqlstate(result,'P0001');});
  }
  const overflow = change(fn,'v_pickup - v_appointment > c_max_pickup_horizon_days','v_pickup > v_appointment + c_max_pickup_horizon_days');
  await intervalGate('17 date addition overflows at maximum date', overflow, async()=>{
    await clearFixtures();const before=await functionOutcome('test_support.create_booking_t3b','5874897-12-20','5874897-12-27',randomUUID());await clearFixtures();const after=await functionOutcome('public.create_booking','5874897-12-20','5874897-12-27',randomUUID());return before!==after;
  });
  await intervalGate('18 interval six months', change(fn,'v_pickup - v_appointment > c_max_pickup_horizon_days',"v_pickup > v_appointment + interval '6 months'"), async()=>{
    const a=findDow(plus(today,105),1);await clearFixtures();const result=await asyncPsql(call(a,plus(a,182),randomUUID()));return result.code===0;
  });
  await intervalGate('19 bypass when source is line', change(fn,'v_pickup - v_appointment > c_max_pickup_horizon_days',"v_pickup - v_appointment > c_max_pickup_horizon_days AND p_payload->>'source' <> 'line'"), async()=>{await clearFixtures();return (await asyncPsql(call(day,far,randomUUID(),{source:'line'}))).code===0;});
  await intervalGate('20 bypass on Sunday appointment', change(fn,'v_pickup - v_appointment > c_max_pickup_horizon_days','v_pickup - v_appointment > c_max_pickup_horizon_days AND extract(dow FROM v_appointment) <> 0'), async()=>{const sunday=findDow(plus(today,7),0);await clearFixtures();return (await asyncPsql(call(sunday,plus(sunday,181),randomUUID()))).code===0;});
  await intervalGate('21 bypass when estimated_total is NULL', change(fn,'v_pickup - v_appointment > c_max_pickup_horizon_days','v_pickup - v_appointment > c_max_pickup_horizon_days AND v_total IS NOT NULL'), async()=>{await clearFixtures();return (await asyncPsql(call(day,far,randomUUID(),{estimated_total:null}))).code===0;});
  await intervalGate('22 workday LIMIT changed to one', change(fn,'LIMIT public.kmo_min_booking_workdays()','LIMIT 1'), async()=>!(await probePickupRules(today)));
  const security = change(fn,'VOLATILE SECURITY DEFINER','VOLATILE SECURITY INVOKER');
  await intervalGate('23 SECURITY INVOKER', security, async()=>bookingMetaSnapshot()!==sql(`SELECT argtypes||'|'||prorettype::text||'|'||prosecdef::text||'|'||proconfig||'|'||proacl FROM test_support.create_booking_before;`));
  await intervalGate('24 search_path changed', change(fn,'SET search_path = public, pg_temp','SET search_path = public'), async()=>bookingMetaSnapshot()!==sql(`SELECT argtypes||'|'||prorettype::text||'|'||prosecdef::text||'|'||proconfig||'|'||proacl FROM test_support.create_booking_before;`));
  const preAcl=bookingMetaSnapshot();
  const aclResult=tool(psql,psqlArgs(['-c',`BEGIN; REVOKE EXECUTE ON FUNCTION public.create_booking(jsonb,uuid) FROM anon; SELECT test_support.assert((${bookingMetaSnapshotSql()}) <> ${sqlLiteral(preAcl)}, 'ACL mutant'); ROLLBACK;`]),{allowFailure:true});
  record('mutant rejected: C25 migration ACL revoke', aclResult.status===0 && aclResult.out.includes('ROLLBACK'), 'transaction rolled back after ACL metadata changed');
  const noReplace=source.replace('CREATE OR REPLACE FUNCTION public.create_booking','CREATE FUNCTION public.create_booking');
  const c26=tool(psql,psqlArgs(['-c',noReplace]),{allowFailure:true}); record('mutant rejected: C26 CREATE FUNCTION is not repeatable',c26.status!==0&&/already exists|duplicate/i.test(c26.out),c26.out.split(/\r?\n/).find(x=>/already exists|duplicate/i.test(x))||`exit=${c26.status}`);
  const badRollback=rollback.replace('IF v_pickup < v_appointment THEN','IF v_pickup <= v_appointment THEN');
  const rollbackFile=path.join(dataDir,'C27-rollback.sql');await writeFile(rollbackFile,badRollback);fileSql(rollbackFile);
  record('mutant rejected: C27 rollback one character differs',sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));")!==t3bHash);
  fileSql(migration); const emptyRollback=path.join(dataDir,'C28-empty-rollback.sql'); await writeFile(emptyRollback,''); fileSql(emptyRollback); record('mutant rejected: C28 empty rollback',sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));")!==t3bHash);
  const c8=fn.replace(gate,'').replace(lockLine,`${gate}${lockLine}`);
  await intervalGate('29 relative performance comparison rejects C8',c8,async()=>{
    const a=findDow(plus(today,7),1), time=async(callFn,pickup,base)=>{const v=[];for(let i=0;i<3;i++){await clearFixtures();const t=performance.now();await asyncPsql(`SELECT ${callFn}(${sqlLiteral(jsonAscii(payload(a,pickup)))}::jsonb,'${uuid(base+i)}'::uuid);`);v.push(performance.now()-t);}return v.sort((x,y)=>x-y)[1];};
    const old=await time('test_support.create_booking_t3b','9999-12-31',28000),near=await time('public.create_booking',plus(a,3),28100),slow=await time('public.create_booking','9999-12-31',28200);
    return old>near && (slow-near)/(old-near)>=.25;
  });
  await intervalGate('30 gate only rejects exact 181-day distance', change(fn,'v_pickup - v_appointment > c_max_pickup_horizon_days','v_pickup - v_appointment = 181'), async()=>checkExpectedError(await farCall(182),'KMO_BAD_REQUEST')===false);
  await sql('DROP FUNCTION test_support.create_booking_t3b(jsonb,uuid);');
}
function bookingMetaSnapshotSql() {
  return `SELECT p.proargtypes::text||'|'||p.prorettype::text||'|'||p.prosecdef::text||'|'||coalesce(p.proconfig::text,'NULL')||'|'||coalesce(p.proacl::text,'NULL') FROM pg_proc p WHERE p.oid='public.create_booking(jsonb,uuid)'::regprocedure`;
}

async function runStatusAndHoliday(today) {
  await clearFixtures();
  sql(`INSERT INTO public.bookings(job_id,appointment_date,pickup_date,queue_status,production_status) VALUES
    ('SYNC-Q','${today}','${plus(today,2)}',${sqlText('\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19')},${sqlText('\u0e23\u0e2d\u0e40\u0e23\u0e34\u0e48\u0e21\u0e07\u0e32\u0e19')}),
    ('SYNC-P','${today}','${plus(today,2)}',${sqlText('\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19')},${sqlText('\u0e23\u0e2d\u0e40\u0e23\u0e34\u0e48\u0e21\u0e07\u0e32\u0e19')}),
    ('SYNC-DONE','${today}','${plus(today,2)}',${sqlText('\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19')},${sqlText('\u0e40\u0e2a\u0e23\u0e47\u0e08')}),
    ('SYNC-REOPEN','${today}','${plus(today,2)}',${sqlText('\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01')},${sqlText('\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01')});
    UPDATE public.bookings SET queue_status=${sqlText('\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01')} WHERE job_id='SYNC-Q';
    UPDATE public.bookings SET production_status=${sqlText('\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01')} WHERE job_id='SYNC-P';
    UPDATE public.bookings SET queue_status=${sqlText('\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01')} WHERE job_id='SYNC-DONE';
    UPDATE public.bookings SET queue_status=${sqlText('\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19')} WHERE job_id='SYNC-REOPEN';`);
  const stateHex = sql(`SELECT string_agg(job_id||':'||encode(convert_to(queue_status,'UTF8'),'hex')||':'||encode(convert_to(production_status,'UTF8'),'hex'),',' ORDER BY job_id) FROM public.bookings WHERE job_id LIKE 'SYNC-%';`);
  const cancelHex = Buffer.from('\u0e22\u0e01\u0e40\u0e25\u0e34\u0e01').toString('hex');
  const doneHex = Buffer.from('\u0e40\u0e2a\u0e23\u0e47\u0e08').toString('hex');
  const confirmedHex = Buffer.from('\u0e22\u0e37\u0e19\u0e22\u0e31\u0e19').toString('hex');
  const expectedHex = `SYNC-DONE:${cancelHex}:${doneHex},SYNC-P:${cancelHex}:${cancelHex},SYNC-Q:${cancelHex}:${cancelHex},SYNC-REOPEN:${confirmedHex}:${cancelHex}`;
  record('D4 cancellation status sync, completed preservation, and no reopen sync', stateHex === expectedHex, `exact UTF8 status values=${stateHex === expectedHex}`);
  const usage = sql(`SELECT used FROM public.get_booking_day_usage('${today}','${today}');`);
  record('D4 canceled rows release calendar slots', usage === '0', `used=${usage}`);

  await clearFixtures();
  const holiday = findDow(plus(today,1), 4);
  const pickupHit = plus(holiday, 1);
  sql(`INSERT INTO public.bookings(job_id,customer_name,phone,line_uid,brand,model,appointment_date,pickup_date) VALUES
    ('HOL-APPT','synthetic','555111','line-private','Brand','A','${holiday}','${plus(holiday,2)}'),
    ('HOL-PICKUP','synthetic','555222','line-private','Brand','B','${plus(holiday,-1)}','${holiday}');
    TRUNCATE net._calls; INSERT INTO public.holidays(date,reason) VALUES ('${holiday}','conflict');`);
  const bodyRaw = sql('SELECT body::text FROM net._calls WHERE body->>\'type\' = \'HOLIDAY_CONFLICT\';');
  let body; try { body = JSON.parse(bodyRaw); } catch { body = null; }
  const hits = body?.bookings?.map(b => b.hit).sort().join(',');
  const noPrivate = body && !JSON.stringify(body).includes('555111') && !JSON.stringify(body).includes('line-private');
  record('holiday conflict sends one privacy-safe alert for two bookings', body?.type === 'HOLIDAY_CONFLICT' && body.bookings.length === 2 && hits === 'appointment,pickup' && noPrivate,
    `calls=${sql("SELECT count(*) FROM net._calls WHERE body->>'type'='HOLIDAY_CONFLICT'")}, bookings=${body?.bookings?.length}, hits=${hits}`);
  const noConflictDay = plus(holiday, 8);
  sql(`INSERT INTO public.holidays(date,reason) VALUES ('${noConflictDay}','no conflict');`);
  record('holiday without overlapping bookings sends nothing', sql("SELECT count(*) FROM net._calls WHERE body->>'type'='HOLIDAY_CONFLICT'") === '1');
  sql('UPDATE net._config SET fail=true;');
  const failInsert = await asyncPsql(`INSERT INTO public.holidays(date,reason) VALUES ('${plus(holiday,2)}','stub fails');`);
  record('holiday insert survives notification exception', failInsert.code === 0, failInsert.code === 0 ? 'insert succeeded' : failInsert.stderr);
  sql('UPDATE net._config SET fail=false;');
}

async function runSecurity(today) {
  await clearFixtures();
  const day = findDow(plus(today,1),1);
  const req = uuid(7001);
  const suspicious = "'; drop table bookings; --";
  const spoof = await asyncPsql(call(day, plus(day,3), req, {
    customer_name: suspicious, line_uid: 'line-synthetic', model: 'Model X', color: 'Black',
    cart_meta: { estimated_total: 1234, source_page: 'booking.html' }, estimated_total: 1234, source_page: 'booking.html',
    queue_status: 'ยกเลิก', production_status: 'ยกเลิก', deposit_paid: true,
    total_amount: 999, job_id: 'ATTACK', images: ['bad'], customer_id: uuid(10), id: 99,
  }));
  let spoofObj; try { spoofObj = JSON.parse(spoof.stdout); } catch { }
  const stored = sql(`SELECT customer_name||':'||queue_status||':'||production_status||':'||deposit_paid||':'||line_uid||':'||model||':'||estimated_total||':'||source_page||':'||coalesce(job_id,'') FROM public.bookings WHERE id=${spoofObj?.booking_id ?? -1};`);
  record('anon booking.html payload stores allowed fields and ignores protected keys', spoof.code === 0 && stored === `${suspicious}:ยืนยัน:รอเริ่มงาน:false:line-synthetic:Model X:1234:booking.html:${spoofObj?.job_id}`, stored);
  for (const bad of ['NaN', '-1', 'Infinity']) {
    const r = await asyncPsql(call(day, plus(day, 3), randomUUID(), { estimated_total: bad }));
    record(`estimated_total ${bad} rejected`, checkExpectedError(r, 'KMO_BAD_REQUEST'));
  }
  const trigFnExec = sql(`SELECT has_function_privilege('anon','public.holidays_notify_conflicts()','EXECUTE') OR has_function_privilege('anon','public.bookings_status_sync()','EXECUTE') OR has_function_privilege('anon','public.kmo_next_job_id(text)','EXECUTE');`);
  record('internal functions (trigger fns, kmo_next_job_id) not executable by anon', trigFnExec === 'f', `anon execute=${trigFnExec}`);
  const forbiddenRead = await asyncPsql('SET ROLE anon; SELECT * FROM public.booking_requests;');
  const forbiddenWrite = await asyncPsql(`SET ROLE anon; INSERT INTO public.booking_job_counters(prefix,ym,last_seq) VALUES ('KOT','9912',1);`);
  record('anon cannot read/write private idempotency tables', forbiddenRead.code !== 0 && forbiddenWrite.code !== 0, `read=${forbiddenRead.code}, write=${forbiddenWrite.code}`);
  const anonRpc = await asyncPsql(`SET ROLE anon; SELECT count(*) FROM public.get_booking_day_usage('${day}','${day}');`);
  record('anon can call day usage RPC', anonRpc.code === 0, anonRpc.code === 0 ? anonRpc.stdout : anonRpc.stderr);

  const request = uuid(7002);
  const create = await asyncPsql(`SET ROLE anon; ${call(day, plus(day,3), request)}`);
  const result = parseJsonOutput(create.stdout);
  const url = 'https://xfhpwxjywqgqefbncumm.supabase.co/storage/v1/object/public/booking-images/test.png';
  const attach = await asyncPsql(`SET ROLE anon; SELECT public.attach_booking_images('${request}'::uuid, ARRAY[${sqlLiteral(url)}]);`);
  const attached = result && sql(`SELECT images[1] FROM public.bookings WHERE id=${result.booking_id};`) === url;
  record('anon attaches allowed booking image', create.code === 0 && attach.code === 0 && attached);
  record('attach rejects missing request', checkExpectedError(await asyncPsql(`SELECT public.attach_booking_images('${uuid(7999)}'::uuid, ARRAY[${sqlLiteral(url)}]);`), 'KMO_REQUEST_NOT_FOUND'));
  record('attach rejects over ten images', checkExpectedError(await asyncPsql(`SELECT public.attach_booking_images('${request}'::uuid, ARRAY[${Array.from({length:11},()=>sqlLiteral(url)).join(',')}]);`), 'KMO_TOO_MANY_IMAGES'));
  record('attach rejects URL outside public bucket', checkExpectedError(await asyncPsql(`SELECT public.attach_booking_images('${request}'::uuid, ARRAY['https://example.test/x']);`), 'KMO_IMAGE_URL_INVALID'));
  record('attach rejects second write', checkExpectedError(await asyncPsql(`SELECT public.attach_booking_images('${request}'::uuid, ARRAY[${sqlLiteral(url)}]);`), 'KMO_IMAGES_ALREADY_ATTACHED'));
  const secdef = sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.prosecdef AND p.proname IN ('kmo_next_job_id','create_booking','attach_booking_images','get_booking_day_usage','holidays_notify_conflicts') AND coalesce(array_to_string(p.proconfig,','),'') LIKE '%search_path=public, pg_temp%';`);
  record('new SECURITY DEFINER functions pin search_path', secdef === '5', `pinned=${secdef}/5`);
}

let started = false;
try {
  tool(initdb, ['-D', dataDir, '-U', 'postgres', '--auth-local=trust', '--auth-host=trust', '--encoding=UTF8', '--no-instructions']);
  tool(pgCtl, ['-D', dataDir, '-l', path.join(dataDir, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c listen_addresses=127.0.0.1`, '-w', 'start'], { stdio: 'ignore' });
  started = true;
  const version = sql('SHOW server_version;');
  console.log(`POSTGRES ${version} port=${port} bind=127.0.0.1`);
  if (!version.startsWith('17.')) throw new Error(`Expected PostgreSQL 17; got ${version}`);
  await loadBaseline();
  await runShopConfigExecuteLockdown();
  phase = '';
  await snapshotBaseline();
  const migration = path.join(repo, 'supabase/migrations/20261116090000_booking_rpc_hardening.sql');
  await migrateTwice(migration);
  await compareBaseline('after migration');
  const today = sql('SELECT public.kmo_today();');
  console.log(`KMO_TODAY ${today}`);
  await runConcurrency(today);
  await runLockProofs(today);
  await runDateRules(today);
  await runIdempotencyAndIds(today);
  await runStatusAndHoliday(today);
  await runSecurity(today);

  const followup = path.join(repo, 'supabase/migrations/20261116100000_booking_rpc_followup_f8_f9.sql');
  const followupRollback = path.join(repo, 'supabase/rollback/20261116100000_booking_rpc_followup_f8_f9.down.sql');
  await snapshotPostT3();
  sql("INSERT INTO public.booking_requests(request_id,job_id) VALUES ('00000000-0000-4000-8000-000000008000','ORPHAN-T3B-FIXTURE');");
  fileSql(followup);
  const t3bCreateBookingHash = sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));");
  record('T3b migration removes pre-existing orphan before FK', sql("SELECT count(*) FROM public.booking_requests WHERE request_id='00000000-0000-4000-8000-000000008000';") === '0');
  await migrateTwice(followup);
  await clearFixtures();
  sql("INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('BASELINE-AVAILABILITY', date '2026-11-16', date '2026-11-18');");
  await compareBaseline('after T3b migration', true);
  await comparePostT3('after T3b migration');
  record('T3b create_booking signature/security/config/ACL unchanged', createBookingMetaMatches());
  await runHolidayWorkdays(today);
  record('T3b preserves generate_job_id signature/security/config/ACL', functionMetaMatches());
  await runF8(today);
  await runF9(today);
  const pickupMigration = path.join(repo, 'supabase/migrations/20261116110000_booking_rpc_pickup_horizon.sql');
  const pickupRollback = path.join(repo, 'supabase/rollback/20261116110000_booking_rpc_pickup_horizon.down.sql');
  const t3bMetaBefore = bookingMetaSnapshot();
  fileSql(pickupMigration); fileSql(pickupMigration);
  record('T3c migration applies twice', true, 'two PostgreSQL executions completed');
  record('T3c metadata preserves signature/security/config/ACL', bookingMetaSnapshot() === t3bMetaBefore);
  await runPickupHorizonTests(today, followup, pickupMigration, pickupRollback);
  const finalCreateBookingHash = sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));");
  phase = '[final] ';
  const verifyFinalCreateBooking = label => {
    const hash = sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));");
    record(`T3b final create_booking hash ${label}`, hash === finalCreateBookingHash, `expected=${finalCreateBookingHash}, actual=${hash}`);
  };
  verifyFinalCreateBooking('before suite');
  record('T3c far pickup rejects with SQLSTATE P0001', await probeFarPickup(today));
  await clearFixtures();
  await runConcurrency(today, { final: true });
  await runLockProofs(today);
  await runDateRules(today);
  await runIdempotencyAndIds(today);
  await runStatusAndHoliday(today);
  await runSecurity(today);
  verifyFinalCreateBooking('after suite');
  phase = '';
  await runMutants(followup, pickupMigration, t3bCreateBookingHash);

  await clearFixtures();
  sql("INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('BASELINE-AVAILABILITY', date '2026-11-16', date '2026-11-18');");
  await compareBaseline('after all suites', true);

  fileSql(pickupRollback);
  const pickupRestored = sql("SELECT md5(pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure));");
  record('T3c rollback restores exact T3b snapshot hash', pickupRestored === t3bCreateBookingHash, `expected=${t3bCreateBookingHash}, actual=${pickupRestored}`);
  await migrateTwice(pickupMigration);
  fileSql(pickupRollback);
  fileSql(followupRollback);
  const restored = sql(`SELECT md5(pg_get_functiondef('public.generate_job_id(text)'::regprocedure))=(SELECT hash FROM test_support.generate_job_id_before) AND coalesce((SELECT p.proacl::text FROM pg_proc p WHERE p.oid='public.generate_job_id(text)'::regprocedure),'NULL')=(SELECT proacl FROM test_support.generate_job_id_before);`);
  const fkRemain = sql("SELECT count(*) FROM pg_constraint WHERE conrelid='public.booking_requests'::regclass AND conname='booking_requests_job_id_fkey';");
  record('T3b rollback restores baseline generate_job_id hash and ACL', restored === 't');
  record('T3b rollback restores create_booking hash to post-T3 snapshot', createBookingHashMatches());
  record('T3b rollback preserves create_booking signature/security/config/ACL', createBookingMetaMatches());
  record('T3b rollback removes FK', fkRemain === '0');
  await compareBaseline('after T3b rollback');
  await comparePostT3('after T3b rollback');
  await migrateTwice(followup);
  await migrateTwice(pickupMigration);
  fileSql(pickupRollback);
  fileSql(followupRollback);

  fileSql(path.join(repo, 'supabase/rollback/20261116090000_booking_rpc_hardening.down.sql'));
  const remaining = sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('kmo_closed_weekdays','kmo_booking_daily_cap','kmo_min_booking_workdays','booking_uses_slot','kmo_next_job_id','create_booking','attach_booking_images','get_booking_day_usage','bookings_status_sync','holidays_notify_conflicts')`);
  const tablesRemain = sql(`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('booking_requests','booking_job_counters')`);
  record('rollback removes all new objects', remaining === '0' && tablesRemain === '0', `functions/triggers=${remaining}, tables=${tablesRemain}`);
  await compareBaseline('after rollback');
  await migrateTwice(migration);
  record('migration reapplies after rollback', sql("SELECT to_regclass('public.booking_requests') IS NOT NULL AND to_regclass('public.booking_job_counters') IS NOT NULL;") === 't');
  await migrateTwice(followup);
  await migrateTwice(pickupMigration);
  record('T3, T3b and T3c reapply after complete rollback', sql("SELECT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.booking_requests'::regclass AND conname='booking_requests_job_id_fkey') AND public.generate_job_id('line') LIKE 'KLI-%' AND position('c_max_pickup_horizon_days' in pg_get_functiondef('public.create_booking(jsonb,uuid)'::regprocedure))>0;") === 't');
  // Exercise T3 notification migration against the baseline booking trigger using only local PG.
  sql("CREATE SCHEMA vault; CREATE TABLE vault.decrypted_secrets(name text PRIMARY KEY, decrypted_secret text);");
  const notifyMigration = path.join(repo, 'supabase/migrations/20261201090000_kmo_notify_and_schedule_guards.sql');
  await migrateTwice(notifyMigration);
  const firstClaim = sql("SELECT public.claim_kmo_schedule_run('daily-summary', date '2026-11-30');");
  sql("SELECT public.release_kmo_schedule_run('daily-summary', date '2026-11-30');");
  const retryClaim = sql("SELECT public.claim_kmo_schedule_run('daily-summary', date '2026-11-30');");
  sql("SELECT public.release_kmo_schedule_run('daily-summary', date '2026-11-30');");
  record('T3 failed schedule claim can be released for retry', firstClaim === 't' && retryClaim === 't', `first=${firstClaim}, retry=${retryClaim}`);
  const notifySql = (await readFile(notifyMigration, 'utf8')).replaceAll('\r\n', '\n');
  const headerExpr = "'x-kmo-notify-secret', v_secret";
  for (const sourcePath of ['supabase/schedule_rpc.sql', 'supabase/remove_line_notify.sql']) {
    const sourceSql = (await readFile(path.join(repo, sourcePath), 'utf8')).replaceAll('\r\n', '\n');
    const sourceHasGuard = sourceSql.includes(headerExpr) && sourceSql.includes("where name = 'TELEGRAM_NOTIFY_SECRET'") && sourceSql.includes('TELEGRAM_NOTIFY_SECRET missing; order notification skipped');
    record(`T3 legacy SQL ${sourcePath} retains authenticated notification source`, sourceHasGuard);
    const sourceMutant = sourceSql.replace(headerExpr, "'X-Removed-Header', v_secret");
    record(`mutation detected: removing header from ${sourcePath} fails source guard`, sourceHasGuard && !sourceMutant.includes(headerExpr));
  }
  const releaseExpr = 'DELETE FROM public.kmo_schedule_runs WHERE function_name = p_function_name AND run_date = p_run_date;';
  if (!notifySql.includes(releaseExpr)) throw new Error('Could not construct schedule-claim release mutation');
  const releaseMutantFile = path.join(dataDir, 'mutant-claim-release-migration.sql');
  await writeFile(releaseMutantFile, notifySql.replace(releaseExpr, 'NULL;'));
  fileSql(releaseMutantFile);
  const claimBeforeReleaseMutant = sql("SELECT public.claim_kmo_schedule_run('daily-summary', date '2026-11-29');");
  sql("SELECT public.release_kmo_schedule_run('daily-summary', date '2026-11-29');");
  const claimAfterReleaseMutant = sql("SELECT public.claim_kmo_schedule_run('daily-summary', date '2026-11-29');");
  record('mutation detected: removing claim release makes retry assertion red', claimBeforeReleaseMutant === 't' && claimAfterReleaseMutant === 'f', `first=${claimBeforeReleaseMutant}, expected retry=true; mutant retry=${claimAfterReleaseMutant}`);
  fileSql(notifyMigration);
  sql("INSERT INTO vault.decrypted_secrets VALUES ('TELEGRAM_NOTIFY_SECRET','local-test-secret');");
  sql("TRUNCATE net._calls;");
  const bookingWithSecret = await asyncPsql("INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('NOTIFY-HEADER-TEST', date '2026-11-16', date '2026-11-18');");
  const queuedHeader = sql("SELECT coalesce(headers->>'x-kmo-notify-secret','') FROM net._calls ORDER BY id DESC LIMIT 1;");
  const insertedWithSecret = sql("SELECT count(*) FROM public.bookings WHERE job_id='NOTIFY-HEADER-TEST';");
  record('T3 booking insert queues Telegram request with Vault header', bookingWithSecret.code === 0 && insertedWithSecret === '1' && queuedHeader === 'local-test-secret', `insert=${bookingWithSecret.code}, queued=${queuedHeader === 'local-test-secret'}`);
  // Mutate every trigger header; the booking assertion must turn red if its header disappears.
  if (!notifySql.includes(headerExpr)) throw new Error('Could not construct booking-header mutation');
  const notifyMutantFile = path.join(dataDir, 'mutant-notify-migration.sql');
  await writeFile(notifyMutantFile, notifySql.replaceAll(headerExpr, "'X-Removed-Header', v_secret"));
  fileSql(notifyMutantFile);
  sql("TRUNCATE net._calls;");
  const mutantInsert = await asyncPsql("INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('NOTIFY-HEADER-MUTANT', date '2026-11-16', date '2026-11-18');");
  const mutantHeader = sql("SELECT count(*) FROM net._calls WHERE headers ? 'x-kmo-notify-secret';");
  record('mutation detected: removing booking header fails header assertion', mutantInsert.code === 0 && mutantHeader === '0', `expected assertion red; requests_with_header=${mutantHeader}`);
  fileSql(notifyMigration);
  const warningMutations = [
    {
      label: 'booking',
      expression: "RAISE WARNING 'TELEGRAM_NOTIFY_SECRET missing; booking notification skipped';",
      insert: () => `SET client_min_messages=warning; INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('T3-WARNING-${randomUUID()}', date '2026-11-16', date '2026-11-18');`,
    },
    {
      label: 'order',
      expression: "RAISE WARNING 'TELEGRAM_NOTIFY_SECRET missing; order notification skipped';",
      insert: () => `SET client_min_messages=warning; INSERT INTO public.orders(order_id, start_date, due_date) VALUES ('T3-WARNING-${randomUUID()}', date '2026-11-30', date '2026-12-02');`,
    },
    {
      label: 'holiday',
      expression: "RAISE WARNING 'TELEGRAM_NOTIFY_SECRET missing; holiday notification skipped';",
      insert: () => `SET client_min_messages=warning; INSERT INTO public.holidays(date, reason) VALUES (date '2099-12-30', 'T3 warning mutation ${randomUUID()}');`,
    },
  ];
  // The booking-rpc baseline intentionally loads only booking and holiday tables.
  // Model the live order INSERT trigger with the minimum columns it reads.
  sql(`CREATE TABLE public.orders (order_id text, start_date date, due_date date);
    CREATE TRIGGER on_order_insert_telegram AFTER INSERT ON public.orders
      FOR EACH ROW WHEN (NEW.order_id IS NOT NULL AND NEW.start_date IS NOT NULL AND NEW.due_date IS NOT NULL)
      EXECUTE FUNCTION public.notify_telegram_order();`);
  for (const mutation of warningMutations) {
    if (!notifySql.includes(mutation.expression)) throw new Error(`Could not construct ${mutation.label} missing-secret warning mutation`);
    const warningMutantFile = path.join(dataDir, `mutant-notify-${mutation.label}-warning.sql`);
    await writeFile(warningMutantFile, notifySql.replace(mutation.expression, 'NULL;'));
    fileSql(warningMutantFile);
    const warningMutantInsert = await asyncPsql(mutation.insert());
    const warningMutantDetected = warningMutantInsert.code === 0 && !/TELEGRAM_NOTIFY_SECRET missing/.test(warningMutantInsert.stderr);
    record(`mutation detected: removing ${mutation.label} missing-secret warning fails warning assertion`, warningMutantDetected, `code=${warningMutantInsert.code}, expected warning absent under mutant; warning=${/TELEGRAM_NOTIFY_SECRET missing/.test(warningMutantInsert.stderr)}, error=${warningMutantInsert.stderr.replace(/\s+/g, ' ').slice(0, 180)}`);
    fileSql(notifyMigration);
  }
  sql("DELETE FROM vault.decrypted_secrets WHERE name='TELEGRAM_NOTIFY_SECRET'; TRUNCATE net._calls;");
  const bookingWithoutSecret = await asyncPsql("SET client_min_messages=warning; INSERT INTO public.bookings(job_id, appointment_date, pickup_date) VALUES ('NOTIFY-NO-SECRET', date '2026-11-16', date '2026-11-18');");
  const noSecretQueue = sql("SELECT count(*) FROM net._calls;");
  const insertedWithoutSecret = sql("SELECT count(*) FROM public.bookings WHERE job_id='NOTIFY-NO-SECRET';");
  const bookingWarning = /TELEGRAM_NOTIFY_SECRET missing/.test(bookingWithoutSecret.stderr);
  record('T3 booking insert without Vault secret warns, skips request, and succeeds', bookingWithoutSecret.code === 0 && bookingWarning && noSecretQueue === '0' && insertedWithoutSecret === '1', `insert=${bookingWithoutSecret.code}, warning=${bookingWarning}, queue=${noSecretQueue}`);
  const noSecretOrderId = `T3-NO-SECRET-${randomUUID()}`;
  const orderWithoutSecret = await asyncPsql(`SET client_min_messages=warning; INSERT INTO public.orders(order_id, start_date, due_date) VALUES ('${noSecretOrderId}', date '2026-11-30', date '2026-12-02');`);
  const orderWarning = /TELEGRAM_NOTIFY_SECRET missing/.test(orderWithoutSecret.stderr);
  record('T3 order trigger warns and preserves insert without Vault secret', orderWithoutSecret.code === 0 && orderWarning, `insert=${orderWithoutSecret.code}, warning=${orderWarning}, error=${orderWithoutSecret.stderr.replace(/\s+/g, ' ').slice(0, 180)}`);
  const holidayWithoutSecret = await asyncPsql("SET client_min_messages=warning; INSERT INTO public.holidays(date, reason) VALUES (date '2099-12-31', 'T3 local test');");
  const holidayWarning = /TELEGRAM_NOTIFY_SECRET missing/.test(holidayWithoutSecret.stderr);
  record('T3 holiday trigger warns and preserves insert without Vault secret', holidayWithoutSecret.code === 0 && holidayWarning, `insert=${holidayWithoutSecret.code}, warning=${holidayWarning}`);
} catch (error) {
  failed.push({ name: 'harness runtime', detail: error.message });
  console.error(`HARNESS ERROR ${error.stack ?? error}`);
} finally {
  try {
    if (started) {
      const stop = tool(pgCtl, ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
      console.log(`PG_STOP ${stop.out}`);
    }
  } catch (error) {
    failed.push({ name: 'portable PostgreSQL shutdown', detail: error.message });
    console.error(`PG_STOP ERROR ${error.message}`);
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    const remaining = spawnSync(pgCtl, ['-D', dataDir, 'status'], { encoding: 'utf8', windowsHide: true });
    record('portable PostgreSQL stopped and temp data removed', remaining.status !== 0);
  }
}
console.log(`SUMMARY passed=${passed.length} failed=${failed.length}`);
if (process.env.KMO_PG_TEST_RAW === '1') console.log(`RAW EVIDENCE\n${raw.join('\n\n')}`);
if (failed.length) process.exitCode = 1;
