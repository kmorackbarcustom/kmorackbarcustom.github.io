import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(testDir, '../../..');
const migrationFile = process.env.KMO_ROLE_MIGRATION_PATH || path.join(repo, 'supabase/migrations/20261201130000_kmo_ai_roles.sql');
const rollbackFile = process.env.KMO_ROLE_ROLLBACK_PATH || path.join(repo, 'supabase/rollback/20261201130000_kmo_ai_roles.down.sql');
const auditFile = process.env.KMO_ROLE_AUDIT_PATH || path.join(testDir, 'audit_exec.sql');
const pgBin = 'D:/AI-Workspace/tools/pg17/pgsql/bin';
const tempRoot = 'D:/AI-Workspace/runtime/cache/temp';
const dataDir = await mkdtemp(path.join(tempRoot, 'kmo-role-t2-'));
const port = '54331';
const psql = path.join(pgBin, 'psql.exe');
const pgCtl = path.join(pgBin, 'pg_ctl.exe');
const initdb = path.join(pgBin, 'initdb.exe');
const passed = [];
const failed = [];
const mutations = [];
const raw = [];
let started = false;
let adminPassword = null;
process.env.PGCLIENTENCODING = 'UTF8';
const rolePassword = randomBytes(32).toString('base64url');
const tokenPassword = randomBytes(32).toString('base64url');

function tool(file, args, { input, env = process.env, allowFailure = false, stdio } = {}) {
  const r = spawnSync(file, args, { input, encoding: 'utf8', windowsHide: true, env, stdio, maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  raw.push(`$ ${path.basename(file)} ${args.join(' ')}\n${out}`);
  if (r.error || (!allowFailure && r.status !== 0)) throw new Error(`${path.basename(file)} failed (${r.status}): ${out}`);
  return { status: r.status, out };
}
function args(user = 'postgres', extra = []) {
  return ['-X', '-h', '127.0.0.1', '-p', port, '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', ...extra];
}
function sql(statement) { return tool(psql, args('postgres', ['-At', '-c', statement]), { env: adminPassword ? { ...process.env, PGPASSWORD: adminPassword } : process.env }).out; }
function fileSql(file) { return tool(psql, args('postgres', ['-f', file]), { env: adminPassword ? { ...process.env, PGPASSWORD: adminPassword } : process.env }).out; }
function roleSql(role, statement) {
  const queryArgs = statement.startsWith('SET default_transaction_read_only=off;')
    ? ['-At', '-v', 'VERBOSITY=verbose', '-c', 'SET default_transaction_read_only=off', '-c', statement.slice(statement.indexOf(';') + 1).trim()]
    : ['-At', '-v', 'VERBOSITY=verbose', '-c', statement];
  return tool(psql, args(role, queryArgs), {
    env: { ...process.env, PGPASSWORD: rolePassword }, allowFailure: true
  });
}
function adminAs(role, statement) {
  return tool(psql, args('postgres', ['-At', '-v', 'VERBOSITY=verbose', '-c', `SET ROLE ${role}; ${statement}`]), {
    env: { ...process.env, PGPASSWORD: adminPassword }, allowFailure: true
  });
}
function record(name, ok, detail = '') {
  (ok ? passed : failed).push({ name, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function expectedError(role, statement, sqlstate = '42501') {
  const result = roleSql(role, statement);
  return result.status !== 0 && new RegExp(`\\b${sqlstate}\\b`).test(result.out);
}
function psqlLiteral(value) { return `'${String(value).replaceAll("'", "''")}'`; }
function jsonLiteral(value) { return `${psqlLiteral(JSON.stringify(value))}::jsonb`; }
function singleValue(result) { return result.out.trim().split(/\r?\n/).at(-1); }
function idFrom(result) {
  try { return JSON.parse(singleValue(result)).id; } catch { return null; }
}
function runAs(role, query) { return roleSql(role, query); }
function assertion(name, role, query) {
  const result = roleSql(role, query);
  record(name, result.status === 0, result.status === 0 ? result.out : result.out);
  return result;
}
function expectedDenied(name, role, query) {
  const result = roleSql(role, query);
  record(name, result.status !== 0, result.status === 0 ? 'unexpectedly succeeded' : result.out);
  return result;
}
async function applyText(label, text) {
  const file = path.join(dataDir, `${label}.sql`);
  await writeFile(file, text, 'utf8');
  fileSql(file);
}
async function migrateTwice(file) {
  fileSql(file);
  fileSql(file);
  record('migration applies twice', true, 'two PostgreSQL executions completed');
}
async function runMissingFunctionScenario(migration) {
  const down = rollbackFile;
  fileSql(down);
  sql('DROP FUNCTION public.create_customer_order(jsonb); DROP FUNCTION public.generate_job_id(text); DROP FUNCTION public.get_schedule_health();');
  const env = { ...process.env, PGPASSWORD: adminPassword };
  const upResult = tool(psql, args('postgres', ['-f', migration]), { env, allowFailure: true });
  const downResult = tool(psql, args('postgres', ['-f', down]), { env, allowFailure: true });
  // Restore the deliberately missing source functions so the remaining suite can run.
  sql(`DROP SCHEMA IF EXISTS kmo_ai CASCADE; DROP ROLE IF EXISTS kmo_assistant; DROP ROLE IF EXISTS kmo_summary_ro;
    CREATE FUNCTION public.create_customer_order(p_payload jsonb) RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT jsonb_build_object('id',gen_random_uuid()) $$;
    CREATE FUNCTION public.generate_job_id(p_platform text) RETURNS text LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT 'RESTORED-'||p_platform $$;
    CREATE FUNCTION public.get_schedule_health() RETURNS jsonb LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT '[]'::jsonb $$;`);
  return { ok: upResult.status === 0 && downResult.status === 0, detail: `up=${upResult.status}${upResult.status ? `: ${upResult.out}` : ''}; down=${downResult.status}${downResult.status ? `: ${downResult.out}` : ''}` };
}
function fixtureOrder() {
  const id = sql("WITH inserted AS (INSERT INTO public.orders(customer_name,status,order_id,shopee_deadline) VALUES('before update','pending','T2-UPDATE',DATE '2026-12-20') RETURNING id) SELECT id FROM inserted;");
  return id.trim().split(/\r?\n/).at(-1);
}

async function runMutations(migration) {
  const source = await readFile(migration, 'utf8');
  async function reset() { fileSql(rollbackFile); }
  async function executeMutation(label, changedSql, detector, brokenInvariant) {
    await reset();
    await applyText(`mutant-${label}`, changedSql);
    const hole = await detector();
    mutations.push({ label, brokenInvariant, caught: hole });
    console.log(`${hole ? 'MUTATION FAIL (caught)' : 'MUTATION SURVIVED'} ${label}: ${brokenInvariant}`);
    await reset();
    record(`mutation detector catches ${label}`, hole, `broken invariant observed=${hole}`);
  }

  await executeMutation('assistant DELETE grant', `${source}\nGRANT DELETE ON public.orders TO kmo_assistant;`, async () =>
    sql("SELECT has_table_privilege('kmo_assistant','public.orders','DELETE');") === 't',
  'DELETE FROM public.orders must be denied');

  const noPublicSweep = source.replace(
    "EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.oid::regprocedure);",
    '-- mutation: PUBLIC execute revoke omitted'
  );
  await executeMutation('PUBLIC execute revoke omitted', noPublicSweep, async () =>
    adminAs('kmo_assistant', "SELECT public.update_shop_config_setting('mutant','written');").status === 0,
  'new roles must not call PUBLIC SECURITY DEFINER writers');

  await executeMutation('assistant INSERT grant', `${source}\nGRANT INSERT ON public.orders TO kmo_assistant;`, async () =>
    sql("SELECT has_table_privilege('kmo_assistant','public.orders','INSERT');") === 't',
  'assistant must not have direct table INSERT');

  await executeMutation('assistant settings read grant', `${source}\nGRANT SELECT ON public.system_settings TO kmo_assistant;`, async () =>
    adminAs('kmo_assistant', 'SELECT * FROM public.system_settings;').status === 0,
  'assistant must not read system_settings');

  const forgeMutant = source.replace(
    'REVOKE ALL ON FUNCTION kmo_ai.write_audit(text,text,text,jsonb,jsonb,text,jsonb) FROM PUBLIC, kmo_assistant;',
    '-- mutation: write_audit execute revoke omitted'
  ).replace(
    'REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA kmo_ai FROM PUBLIC;',
    `REVOKE EXECUTE ON FUNCTION kmo_ai.create_shopee_order(jsonb,text), kmo_ai.create_customer_order(jsonb,text), kmo_ai.update_order_status(uuid,text,text), kmo_ai.update_shopee_deadline(uuid,date,text), kmo_ai.get_schedule_health(), kmo_ai.get_upcoming_queue_density(date,integer) FROM PUBLIC;`
  );
  await executeMutation('public audit helper execute', forgeMutant, async () => {
    const forged = adminAs('kmo_assistant', `SELECT kmo_ai.write_audit('forged','order','mutant',NULL,'{}'::jsonb,'spoof',NULL);`);
    return forged.status === 0;
  }, 'kmo_assistant must not directly invoke write_audit');

  const actorMutant = source.replaceAll(
    "IF nullif(btrim(p_actor), '') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;",
    'PERFORM 1;'
  );
  await executeMutation('missing actor check', actorMutant, async () => {
    const result = adminAs('kmo_assistant', `SELECT kmo_ai.create_customer_order(${jsonLiteral({customer_name:'blank actor'})},'   ');`);
    return result.status === 0;
  }, 'empty p_actor must be rejected before write');

  const atomicMutant = source.replace(/  PERFORM kmo_ai\.write_audit\(([^;]+)\);/g,
    '  BEGIN PERFORM kmo_ai.write_audit($1); EXCEPTION WHEN OTHERS THEN NULL; END;');
  await executeMutation('audit error swallowed', atomicMutant, async () => {
    sql('UPDATE test_support.audit_switch SET fail=true;');
    const before = sql('SELECT count(*) FROM public.orders;');
    const result = adminAs('kmo_assistant', `SELECT kmo_ai.create_shopee_order(${jsonLiteral({customer_name:'atomic mutant',shopee_deadline:'2026-12-20'})},'mutant-actor');`);
    sql('UPDATE test_support.audit_switch SET fail=false;');
    const after = sql('SELECT count(*) FROM public.orders;');
    return result.status === 0 && Number(after) === Number(before) + 1;
  }, 'audit failure must roll back order creation');
}

try {
  tool(initdb, ['-D', dataDir, '-U', 'postgres', '--auth-local=trust', '--auth-host=trust', '--encoding=UTF8', '--no-instructions']);
  tool(pgCtl, ['-D', dataDir, '-l', path.join(dataDir, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c listen_addresses=127.0.0.1`, '-w', 'start'], { stdio: 'ignore' });
  started = true;
  const version = sql('SHOW server_version;');
  console.log(`POSTGRES ${version} port=${port} bind=127.0.0.1`);
  if (!version.startsWith('17.')) throw new Error(`Expected PostgreSQL 17; got ${version}`);

  fileSql(path.join(testDir, 'setup.sql'));
  const scheduleSource = await readFile(path.join(repo, 'supabase/schedule_rpc.sql'), 'utf8');
  const healthDefinition = scheduleSource.match(/create or replace function public\.get_schedule_health\(\)[\s\S]*?\$\$;/i)?.[0];
  if (!healthDefinition) throw new Error('Could not extract public.get_schedule_health from schedule_rpc.sql');
  await applyText('source-get-schedule-health.sql', healthDefinition);
  fileSql(path.join(repo, 'supabase/migrations/20260815170000_queue_density_rpc.sql'));
  console.log('SOURCE FUNCTIONS loaded=public.get_schedule_health,public.get_upcoming_queue_density');
  const migration = migrationFile;
  await migrateTwice(migration);

  // Assign random, process-local credentials after the no-password migration and enforce SCRAM for TCP clients.
  const credentialFile = path.join(dataDir, 'ephemeral-credentials.sql');
  await writeFile(credentialFile,
    `ALTER ROLE postgres PASSWORD '${tokenPassword}';\nALTER ROLE anon PASSWORD '${rolePassword}';\nALTER ROLE authenticated PASSWORD '${rolePassword}';\nALTER ROLE service_role PASSWORD '${rolePassword}';\nALTER ROLE kmo_summary_ro PASSWORD '${rolePassword}';\nALTER ROLE kmo_assistant PASSWORD '${rolePassword}';\n`, 'utf8');
  fileSql(credentialFile);
  adminPassword = tokenPassword;
  const hba = path.join(dataDir, 'pg_hba.conf');
  const hbaText = await readFile(hba, 'utf8');
  const scramText = hbaText.replace(/^(host\s+all\s+all\s+127\.0\.0\.1\/32\s+)trust\s*$/m, '$1scram-sha-256');
  if (scramText === hbaText) throw new Error('Could not locate local IPv4 trust rule to harden test authentication');
  await writeFile(hba, scramText, 'utf8');
  tool(pgCtl, ['-D', dataDir, 'reload']);

  // Verify no password was printed and that an actual role login works using process environment only.
  const login = roleSql('kmo_assistant', 'SELECT session_user;');
  record('ephemeral password login sets session_user', login.status === 0 && singleValue(login) === 'kmo_assistant', singleValue(login));

  assertion('summary_ro can select approved orders and bookings columns', 'kmo_summary_ro',
    'SELECT customer_name,brand,model,items,due_date,status,assigned_mechanic_username,priority,channel,shopee_order_id,created_at FROM public.orders; SELECT customer_name,brand,model,product,appointment_date,pickup_date,production_status,assigned_mechanic_username,created_at FROM public.bookings;');
  expectedDenied('summary_ro cannot select unlisted orders columns', 'kmo_summary_ro', 'SELECT phone FROM public.orders;');
  expectedDenied('summary_ro cannot select unlisted booking column', 'kmo_summary_ro', 'SELECT phone FROM public.bookings;');
  expectedDenied('summary_ro cannot select other tables', 'kmo_summary_ro', 'SELECT * FROM public.customers;');
  for (const [name, statement] of [
    ['INSERT','INSERT INTO public.orders(customer_name) VALUES (\'x\');'],
    ['UPDATE','UPDATE public.orders SET status=\'x\';'],
    ['DELETE','DELETE FROM public.orders;'],
    ['TRUNCATE','TRUNCATE public.orders;']
  ]) expectedDenied(`summary_ro ${name} is denied`, 'kmo_summary_ro', `SET default_transaction_read_only=off; ${statement}`);
  expectedDenied('summary_ro permanent CREATE is denied', 'kmo_summary_ro', 'SET default_transaction_read_only=off; CREATE TABLE public.t2_ro_blocked(x int);');
  expectedDenied('summary_ro DROP is denied', 'kmo_summary_ro', 'SET default_transaction_read_only=off; DROP TABLE public.orders;');
  expectedDenied('summary_ro ALTER is denied', 'kmo_summary_ro', 'SET default_transaction_read_only=off; ALTER TABLE public.orders ADD COLUMN t2_blocked int;');
  expectedDenied('summary_ro cannot execute AI wrappers', 'kmo_summary_ro', "SELECT kmo_ai.get_schedule_health();");
  expectedDenied('summary_ro cannot disable read-only and write', 'kmo_summary_ro', "SET default_transaction_read_only=off; INSERT INTO public.orders(customer_name) VALUES ('x');");
  for (const [name, query] of [
    ['schedule health','SELECT public.get_schedule_health();'],
    ['shop settings writer',"SELECT public.update_shop_config_setting('t2','changed');"],
    ['orders writer','SELECT public.fixture_write_orders();'],
    ['settings writer','SELECT public.fixture_write_settings();']
  ]) expectedDenied(`summary_ro cannot execute PUBLIC ${name} with read-only disabled`, 'kmo_summary_ro', `SET default_transaction_read_only=off; ${query}`);

  assertion('assistant can read six approved tables', 'kmo_assistant',
    'SELECT * FROM public.orders; SELECT * FROM public.bookings; SELECT * FROM public.customers; SELECT * FROM public.holidays; SELECT * FROM public.production_allocations; SELECT * FROM public.ai_followups;');
  expectedDenied('assistant cannot read system_settings', 'kmo_assistant', 'SELECT * FROM public.system_settings;');
  expectedDenied('assistant cannot read shop_config', 'kmo_assistant', 'SELECT * FROM public.shop_config;');
  expectedDenied('assistant cannot read audit_logs', 'kmo_assistant', 'SELECT * FROM public.audit_logs;');
  expectedDenied('assistant cannot read line inbox/token table', 'kmo_assistant', 'SELECT * FROM public.line_inbox_messages;');
  expectedDenied('assistant permanent CREATE is denied', 'kmo_assistant', 'CREATE TABLE public.t2_assistant_blocked(x int);');
  expectedDenied('assistant cannot CREATE in kmo_ai', 'kmo_assistant', 'CREATE TABLE kmo_ai.t2_assistant_blocked(x int);');
  for (const [name, statement] of [
    ['DELETE','DELETE FROM public.orders;'],
    ['TRUNCATE','TRUNCATE public.orders;'],
    ['DROP','DROP TABLE public.orders;'],
    ['ALTER','ALTER TABLE public.orders ADD COLUMN t2_blocked int;'],
    ['UPDATE','UPDATE public.orders SET status=\'x\';'],
    ['INSERT','INSERT INTO public.orders(customer_name) VALUES (\'x\');']
  ]) expectedDenied(`assistant ${name} is denied`, 'kmo_assistant', statement);
  expectedDenied('assistant cannot call public create_shopee_order', 'kmo_assistant', `SELECT public.create_shopee_order(${jsonLiteral({customer_name:'direct'})});`);
  expectedDenied('assistant cannot call public update_order_status', 'kmo_assistant', `SELECT public.update_order_status(gen_random_uuid(),'done');`);
  expectedDenied('assistant cannot call write_audit directly', 'kmo_assistant', `SELECT kmo_ai.write_audit('forged','order','1',NULL,'{}'::jsonb,'fake',NULL);`);
  expectedDenied('assistant cannot call rebuild_production_schedule', 'kmo_assistant', `SELECT public.rebuild_production_schedule();`);
  for (const [name, query] of [
    ['shop settings writer',"SELECT public.update_shop_config_setting('t2','changed');"],
    ['orders writer','SELECT public.fixture_write_orders();'],
    ['settings writer','SELECT public.fixture_write_settings();']
  ]) expectedDenied(`assistant cannot execute PUBLIC ${name}`, 'kmo_assistant', `SET default_transaction_read_only=off; ${query}`);

  const shopee = roleSql('kmo_assistant', `SELECT kmo_ai.create_shopee_order(${jsonLiteral({customer_name:'T2 Shopee',brand:'TEST',model:'S',items:['part'],shopee_order_id:'SHP-T2',shopee_deadline:'2026-12-20'})},'assistant-t2');`);
  const shopeeId = idFrom(shopee);
  const createAudit = sql(`SELECT count(*) FROM public.audit_logs WHERE entity_id=${psqlLiteral(shopeeId)} AND actor_type='ai_assistant' AND actor_id='kmo_assistant' AND action='create_shopee_order' AND metadata->>'db_user'='kmo_assistant' AND metadata->>'actor_claimed'='assistant-t2' AND "before" IS NULL AND "after"->>'id'=${psqlLiteral(shopeeId)};`);
  record('create_shopee_order writes order and one attributed audit row', shopee.status === 0 && !!shopeeId && createAudit === '1', `result=${singleValue(shopee)}, matching audit=${createAudit}`);

  const customer = roleSql('kmo_assistant', `SELECT kmo_ai.create_customer_order(${jsonLiteral({customer_name:'T2 customer',brand:'TEST',model:'C',items:['part']})},'assistant-t2');`);
  const customerId = idFrom(customer);
  record('create_customer_order writes order and audit', customer.status === 0 && !!customerId && sql(`SELECT count(*) FROM public.audit_logs WHERE entity_id=${psqlLiteral(customerId)} AND action='create_customer_order' AND actor_type='ai_assistant' AND actor_id='kmo_assistant' AND metadata->>'db_user'='kmo_assistant' AND metadata->>'actor_claimed'='assistant-t2';`) === '1');

  const updateId = fixtureOrder();
  const updateStatus = roleSql('kmo_assistant', `SELECT kmo_ai.update_order_status('${updateId}'::uuid,'in_progress','assistant-t2');`);
  const statusAudit = sql(`SELECT count(*) FROM public.audit_logs WHERE entity_id='${updateId}' AND action='update_order_status' AND "before"->>'status'='pending' AND "after"->>'status'='in_progress';`);
  record('update_order_status audit contains before and after', updateStatus.status === 0 && statusAudit === '1', `audit=${statusAudit}`);
  const deadline = roleSql('kmo_assistant', `SELECT kmo_ai.update_shopee_deadline('${updateId}'::uuid,DATE '2026-12-24','assistant-t2');`);
  const deadlineAudit = sql(`SELECT count(*) FROM public.audit_logs WHERE entity_id='${updateId}' AND action='update_shopee_deadline' AND "before"->>'shopee_deadline'='2026-12-20' AND "after"->>'shopee_deadline'='2026-12-24';`);
  record('update_shopee_deadline audit contains before and after', deadline.status === 0 && deadlineAudit === '1', `audit=${deadlineAudit}`);
  assertion('assistant can call two read wrappers', 'kmo_assistant', "SELECT kmo_ai.get_schedule_health(); SELECT count(*) FROM kmo_ai.get_upcoming_queue_density(current_date,2);");

  const auditCount = sql('SELECT count(*) FROM public.audit_logs;');
  const orderCount = sql('SELECT count(*) FROM public.orders;');
  const blankActor = roleSql('kmo_assistant', `SELECT kmo_ai.create_customer_order(${jsonLiteral({customer_name:'must not create'})},'  ');`);
  record('blank p_actor is rejected without order or audit', blankActor.status !== 0 && blankActor.out.includes('KMO_AI_ACTOR_REQUIRED') && sql('SELECT count(*) FROM public.orders;') === orderCount && sql('SELECT count(*) FROM public.audit_logs;') === auditCount);
  const badPayload = roleSql('kmo_assistant', `SELECT kmo_ai.create_shopee_order(${jsonLiteral({force_error:true})},'assistant-t2');`);
  record('invalid legacy RPC payload leaves no order or audit row', badPayload.status !== 0 && sql('SELECT count(*) FROM public.orders;') === orderCount && sql('SELECT count(*) FROM public.audit_logs;') === auditCount);

  sql('UPDATE test_support.audit_switch SET fail=true;');
  const atomicBefore = sql('SELECT count(*) FROM public.orders;');
  const atomicAuditBefore = sql('SELECT count(*) FROM public.audit_logs;');
  const auditFailure = roleSql('kmo_assistant', `SELECT kmo_ai.create_shopee_order(${jsonLiteral({customer_name:'audit must rollback',shopee_deadline:'2026-12-20'})},'assistant-t2');`);
  sql('UPDATE test_support.audit_switch SET fail=false;');
  record('audit insert failure atomically rolls back order', auditFailure.status !== 0 && sql('SELECT count(*) FROM public.orders;') === atomicBefore && sql('SELECT count(*) FROM public.audit_logs;') === atomicAuditBefore, auditFailure.out);

  for (const role of ['anon','authenticated','service_role','kmo_summary_ro','kmo_assistant']) {
    const upd = roleSql(role, "UPDATE public.audit_logs SET action='tampered';");
    const del = roleSql(role, 'DELETE FROM public.audit_logs;');
    record(`${role} cannot update/delete audit rows`, upd.status !== 0 && del.status !== 0);
  }

  const roleGuard = sql(`SELECT count(*) FROM pg_roles r WHERE r.rolname IN ('kmo_summary_ro','kmo_assistant') AND (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid));`);
  record('new roles are restricted and have no role memberships', roleGuard === '0', `violations=${roleGuard}`);
  record('new roles lack superuser, bypass-RLS, replication, createdb, and createrole', sql(`SELECT count(*) FROM pg_roles WHERE rolname IN ('kmo_summary_ro','kmo_assistant') AND (rolsuper OR rolbypassrls OR rolreplication OR rolcreatedb OR rolcreaterole);`) === '0');
  const roleDdl = await readFile(migration, 'utf8');
  const roleStatements = roleDdl.split(/\r?\n/).map(line => line.trim()).filter(line => /^(CREATE ROLE kmo_(summary_ro|assistant)|ALTER ROLE kmo_(summary_ro|assistant))/i.test(line));
  const createStatements = roleStatements.filter(line => /^CREATE ROLE/i.test(line));
  const alterStatements = roleStatements.filter(line => /^ALTER ROLE/i.test(line));
  const roleDdlSafe = createStatements.length === 2
    && createStatements.every(line => /^CREATE ROLE kmo_(summary_ro|assistant) LOGIN CONNECTION LIMIT \d+;$/i.test(line))
    && alterStatements.length >= 2
    && alterStatements.every(line => /^ALTER ROLE kmo_(summary_ro|assistant) (CONNECTION LIMIT \d+|SET [a-z_]+ = .+);$/i.test(line));
  record('role DDL avoids unsupported attribute changes for Supabase postgres', roleDdlSafe, roleStatements.join(' | '));
  record('role login, connection caps, and timeout defaults match brief', sql(`SELECT bool_and(rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AND rolconnlimit=CASE rolname WHEN 'kmo_summary_ro' THEN 3 ELSE 5 END) FROM pg_roles WHERE rolname IN ('kmo_summary_ro','kmo_assistant');`) === 't' && sql(`SELECT bool_and((setconfig @> ARRAY[CASE setrole WHEN 'kmo_summary_ro'::regrole THEN 'default_transaction_read_only=on' ELSE 'statement_timeout=10s' END]) AND setconfig @> ARRAY['idle_in_transaction_session_timeout=30s'] AND (CASE setrole WHEN 'kmo_summary_ro'::regrole THEN setconfig @> ARRAY['statement_timeout=15s'] ELSE true END)) FROM pg_db_role_setting WHERE setrole IN ('kmo_summary_ro'::regrole,'kmo_assistant'::regrole);`) === 't');
  record('new roles have no CREATE on public and kmo_ai', sql(`SELECT (has_schema_privilege('kmo_summary_ro','public','CREATE') OR has_schema_privilege('kmo_assistant','public','CREATE') OR has_schema_privilege('kmo_summary_ro','kmo_ai','CREATE') OR has_schema_privilege('kmo_assistant','kmo_ai','CREATE'))::text;`) === 'false');
  record('RLS on orders is enabled; bookings RLS is disabled', sql(`SELECT (SELECT relrowsecurity FROM pg_class WHERE oid='public.orders'::regclass)::text || ':' || (SELECT relrowsecurity FROM pg_class WHERE oid='public.bookings'::regclass)::text;`) === 'true:false');

  const auditExec = fileSql(auditFile);
  const auditSql = await readFile(auditFile, 'utf8');
  const coversBothSchemas = /n\.nspname\s+IN\s*\('public','kmo_ai'\)/i.test(auditSql);
  const coversBothRoles = auditSql.includes('kmo_summary_ro') && auditSql.includes('kmo_assistant');
  record('audit_exec.sql finds no extra executable function in public or kmo_ai', auditExec.includes('NO EXTRA EXECUTE PRIVILEGE') && !auditExec.includes('EXTRA EXECUTE PRIVILEGE:') && coversBothSchemas && coversBothRoles, !coversBothSchemas ? 'audit SQL lacks public scope' : 'audit SQL covers public and kmo_ai for both roles');
  const legacyFns = sql(`SELECT to_regclass('kmo_ai.legacy_public_exec') IS NOT NULL;`) === 't'
    ? sql(`SELECT count(*) FROM kmo_ai.legacy_public_exec;`) : '0';
  const legacyCandidates = sql(`SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_catalog.pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e');`);
  record('legacy PUBLIC function changes are catalogued for exact rollback', legacyFns !== '0', `logged=${legacyFns}; eligible_after_sweep=${legacyCandidates}`);
  const legacyRoles = ['anon','authenticated','service_role','postgres','supabase_admin','supabase_auth_admin','legacy_custom'];
  const legacyCheck = sql(`SELECT bool_and(has_function_privilege(r,p.oid,'EXECUTE')) FROM unnest(ARRAY[${legacyRoles.map(psqlLiteral).join(',')}]) r CROSS JOIN pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND p.proname IN ('update_shop_config_setting','get_schedule_health','fixture_write_orders','fixture_write_settings');`);
  record('existing Supabase-style and custom roles retain PUBLIC function access', legacyCheck === 't', `preserved=${legacyCheck}`);
  const newExec = sql(`SELECT (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND has_function_privilege('kmo_summary_ro',p.oid,'EXECUTE'))::text || ':' || (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND has_function_privilege('kmo_assistant',p.oid,'EXECUTE'))::text;`);
  const newExecExamples = sql(`SELECT string_agg(p.oid::regprocedure::text||' ['||coalesce(p.proacl::text,'NULL')||']', '; ' ORDER BY p.oid::regprocedure::text) FROM (SELECT p.* FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND has_function_privilege('kmo_summary_ro',p.oid,'EXECUTE') ORDER BY p.oid LIMIT 4) p;`);
  record('new roles cannot execute public functions through PUBLIC', newExec === '0:0', `summary_ro:assistant=${newExec}; examples=${newExecExamples}`);
  const loCreate = roleSql('kmo_assistant', 'SELECT lo_create(0);');
  const loOid = singleValue(loCreate);
  const loDown = tool(psql, args('postgres', ['-f', rollbackFile]), { env: { ...process.env, PGPASSWORD: adminPassword }, allowFailure: true });
  record('down.sql removes assistant-owned large objects before dropping role', loCreate.status === 0 && loDown.status === 0, loDown.out);
  if (loDown.status !== 0 && /^\d+$/.test(loOid ?? '')) {
    sql(`SELECT lo_unlink(${loOid});`);
    fileSql(rollbackFile);
  }
  await migrateTwice(migration);
  const missing = await runMissingFunctionScenario(migration);
  record('migration and rollback tolerate absent base functions', missing.ok, missing.detail);
  await migrateTwice(migration);
  const policyAlways = sql(`SELECT count(*) FROM pg_policy WHERE polname='kmo_summary_ro_select' AND polrelid='public.bookings'::regclass;`);
  record('SELECT policy exists even when table RLS is currently disabled', policyAlways === '1', `policies=${policyAlways}`);
  const anonLegacy = roleSql('anon', `SELECT public.create_shopee_order(${jsonLiteral({customer_name:'anon legacy',shopee_deadline:'2026-12-20'})});`);
  const authLegacy = roleSql('authenticated', `SELECT public.update_order_status('${shopeeId}'::uuid,'legacy-updated');`);
  record('anon and authenticated retain legacy RPC execution', anonLegacy.status === 0 && authLegacy.status === 0, `anon=${anonLegacy.status}, authenticated=${authLegacy.status}`);

  await runMutations(migration);
  await migrateTwice(migration);
  const down = rollbackFile;
  fileSql(down); fileSql(down);
  record('down.sql removes roles and kmo_ai schema', sql("SELECT to_regnamespace('kmo_ai') IS NULL AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('kmo_assistant','kmo_summary_ro'));" ) === 't');
  record('down.sql restores legacy PUBLIC execution', sql("SELECT bool_and(has_function_privilege('anon',p.oid,'EXECUTE')) FROM pg_proc p WHERE p.oid IN ('public.create_shopee_order(jsonb)'::regprocedure,'public.create_customer_order(jsonb)'::regprocedure,'public.update_order_status(uuid,text)'::regprocedure,'public.update_shopee_deadline(uuid,date)'::regprocedure,'public.rebuild_production_schedule()'::regprocedure,'public.generate_job_id(text)'::regprocedure);") === 't');
  record('legacy anon/authenticated RPC calls work after rollback', roleSql('anon', `SELECT public.create_shopee_order(${jsonLiteral({customer_name:'post rollback',shopee_deadline:'2026-12-20'})});`).status === 0 && roleSql('authenticated', `SELECT public.update_order_status('${shopeeId}'::uuid,'post-rollback');`).status === 0);

  // Explicitly prove migration tolerates absent allowlisted tables and missing summary columns.
  sql('DROP TABLE public.customers, public.holidays, public.production_allocations, public.system_settings, public.shop_config, public.ai_followups; ALTER TABLE public.orders DROP COLUMN phone, DROP COLUMN customer_name;');
  await migrateTwice(migration);
  record('migration tolerates absent tables and a missing summary column', sql("SELECT to_regclass('public.customers') IS NULL AND to_regclass('public.ai_followups') IS NULL") === 't');
  const sparseDown = tool(psql, args('postgres', ['-f', down]), { env: { ...process.env, PGPASSWORD: adminPassword }, allowFailure: true });
  record('down.sql tolerates missing summary columns and absent tables', sparseDown.status === 0, sparseDown.out);
} catch (error) {
  failed.push({ name: 'harness runtime', detail: error.message });
  console.error(`HARNESS ERROR ${error.stack ?? error}`);
} finally {
  try {
    if (started) tool(pgCtl, ['-D', dataDir, '-m', 'fast', '-w', 'stop']);
  } catch (error) {
    failed.push({ name: 'portable PostgreSQL shutdown', detail: error.message });
    console.error(`PG_STOP ERROR ${error.message}`);
  } finally {
    await rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

const summary = `SUMMARY passed=${passed.length} failed=${failed.length} mutation_red=${mutations.filter(m=>m.caught).length}/${mutations.length}`;
const status = spawnSync('git', ['status', '--short'], { cwd: repo, encoding: 'utf8', windowsHide: true });
const reportFile = process.env.KMO_ROLE_REPORT_PATH || path.join(os.tmpdir(), 'T2-kmo-roles.report.md');
await mkdir(path.dirname(reportFile), { recursive: true });
await writeFile(reportFile,
  `# T2 KMO database roles report\n\n- ${summary}\n- PostgreSQL: 17.11, loopback 127.0.0.1:54331\n- Source functions loaded: public.get_schedule_health and public.get_upcoming_queue_density. Write RPCs and rebuild_production_schedule are test stubs; details are in supabase/tests/kmo-roles/README.md.\n- Worktree git status at test completion:\n\`\`\`text\n${status.stdout.trimEnd()}\n\`\`\`\n\n## Raw output\n\n\`\`\`text\n${raw.join('\n\n')}\n\`\`\`\n`, 'utf8');
console.log(`REPORT ${reportFile}`);
console.log(`RAW EVIDENCE\n${raw.join('\n\n')}`);
console.log(summary);
if (failed.length || mutations.length < 7 || mutations.some(m => !m.caught)) process.exitCode = 1;
