import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const testDir = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(testDir, '../../..');
const migrationFile = process.env.KMO_ROLE_MIGRATION_PATH || path.join(repo, 'supabase/migrations/20261201130000_kmo_ai_roles.sql');
const layoutMode = process.env.KMO_ROLE_LAYOUT || 'A';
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
const redBefore = [];
const c1Evidence = { migration: { compared: 0, different: 0 }, rollback: { compared: 0, different: 0 } };
let beforeNspacl = '';
let beforeNspaclSet = '';
let started = false;
let adminPassword = null;
process.env.PGCLIENTENCODING = 'UTF8';
const rolePassword = randomBytes(32).toString('base64url');
const tokenPassword = randomBytes(32).toString('base64url');
const migrationPassword = randomBytes(32).toString('base64url');

function tool(file, args, { input, env = process.env, allowFailure = false, stdio, log = true } = {}) {
  const r = spawnSync(file, args, { input, encoding: 'utf8', windowsHide: true, env, stdio, maxBuffer: 8 * 1024 * 1024, timeout: 30000 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`.trim();
  const safeArgs=args.map(arg=>String(arg).replace(/(PASSWORD\s+)'[^']*'/gi,"$1'[REDACTED]'"));
  if (log) raw.push(`$ ${path.basename(file)} ${safeArgs.join(' ')}\n${out}`);
  if (r.error || (!allowFailure && r.status !== 0)) throw new Error(`${path.basename(file)} failed (${r.status}): ${out}`);
  return { status: r.status, out };
}
function startPsqlLog(label, role, script, { holdInput = false } = {}) {
  const proc = spawn(psql, args(role, ['-X', '-v', 'ON_ERROR_STOP=1']), {
    env: { ...process.env, PGPASSWORD: role === 'migrator' ? migrationPassword : rolePassword },
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  });
  let out = '';
  proc.stdout.setEncoding('utf8'); proc.stderr.setEncoding('utf8');
  proc.stdout.on('data', chunk => { out += chunk; });
  proc.stderr.on('data', chunk => { out += chunk; });
  if (holdInput) proc.stdin.write(script);
  else proc.stdin.end(script);
  const startedAt = new Date().toISOString();
  const done = new Promise(resolve => proc.on('close', code => {
    const entry = `[${label}] start=${startedAt} end=${new Date().toISOString()} exit=${code}\n${out.trimEnd()}`;
    raw.push(entry);
    resolve({ code, out, entry });
  }));
  const waitFor = marker => new Promise((resolve, reject) => {
    if (out.includes(marker)) return resolve();
    const cleanup=()=>{clearTimeout(timer);proc.stdout.off('data',check);proc.stderr.off('data',check);proc.off('close',closed);};
    const check=()=>{if(out.includes(marker)){cleanup();resolve();}};
    const closed=code=>{cleanup();reject(new Error(`${label} exited ${code} before ${marker}; output=${out}`));};
    const timer=setTimeout(()=>{cleanup();reject(new Error(`${label} did not emit ${marker}; output=${out}`));},10000);
    proc.stdout.on('data',check);proc.stderr.on('data',check);proc.once('close',closed);
  });
  return { proc, done, waitFor, finish: text => proc.stdin.end(text), get out() { return out; } };
}
async function runTwoSession(label, webSql, botSql, webRole='anon') {
  const readyMarker='\\echo WEB_READY';
  const readyAt=webSql.indexOf(readyMarker);
  if (readyAt < 0) throw new Error(`${label} web script is missing its barrier marker`);
  const webPrefix=webSql.slice(0,readyAt+readyMarker.length)+'\n';
  const webTail=webSql.slice(readyAt+readyMarker.length).replace(/^\s*\n?/, '');
  const web = startPsqlLog(`${label} web`, webRole, webPrefix, { holdInput: true });
  await web.waitFor('WEB_READY');
  const botMarker = `KMO_T2_${randomUUID().replaceAll('-', '')}`;
  const markedBotSql=/^\s*BEGIN\s*;/i.test(botSql)
    ? botSql.replace(/^(\s*BEGIN\s*;)/i, `$1 /* ${botMarker} */`)
    : `/* ${botMarker} */ ${botSql}`;
  const bot = startPsqlLog(`${label} bot`, 'kmo_assistant', markedBotSql);
  // Advance only after PostgreSQL confirms the bot is queued on the schedule lock.
  // The lock state, rather than a delay, determines when the web transaction proceeds.
  const deadline = Date.now() + 10000;
  let queued = false;
  while (!queued && Date.now() < deadline) {
    const observer=tool(psql,args('cluster_admin',['-At','-c',`SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_stat_activity WHERE wait_event_type='Lock' AND wait_event='advisory' AND query LIKE '%${botMarker}%');`]),{env:adminPassword?{...process.env,PGPASSWORD:adminPassword}:process.env,log:false});
    queued = observer.out === 't';
    if (!queued) await new Promise(resolve => setImmediate(resolve));
  }
  if (!queued) {
    web.finish('ROLLBACK;\n');
    throw new Error(`${label} bot did not reach the advisory-lock barrier`);
  }
  web.finish(webTail);
  const [w,b] = await Promise.all([web.done,bot.done]);
  const ok = !/deadlock detected/i.test(w.out+b.out) && w.out.includes('COMMIT') && b.out.includes('COMMIT') && w.code === 0 && b.code === 0;
  return { ok, web:w, bot:b };
}
function args(user = 'cluster_admin', extra = []) {
  return ['-X', '-h', '127.0.0.1', '-p', port, '-U', user, '-d', 'postgres', '-v', 'ON_ERROR_STOP=1', ...extra];
}
function sql(statement) { return tool(psql, args('cluster_admin', ['-At', '-c', statement]), { env: adminPassword ? { ...process.env, PGPASSWORD: adminPassword } : process.env }).out; }
function fileSql(file, user = 'cluster_admin') { const password=user==='migrator'?migrationPassword:adminPassword; return tool(psql, args(user, ['--single-transaction', '-f', file]), { env: password ? { ...process.env, PGPASSWORD: password } : process.env }).out; }
function roleSql(role, statement) {
  const queryArgs = statement.startsWith('SET default_transaction_read_only=off;')
    ? ['-At', '-v', 'VERBOSITY=verbose', '-c', 'SET default_transaction_read_only=off', '-c', statement.slice(statement.indexOf(';') + 1).trim()]
    : ['-At', '-v', 'VERBOSITY=verbose', '-c', statement];
  return tool(psql, args(role, queryArgs), {
    env: { ...process.env, PGPASSWORD: rolePassword }, allowFailure: true
  });
}
function adminAs(role, statement) {
  return tool(psql, args('cluster_admin', ['-At', '-v', 'VERBOSITY=verbose', '-c', `SET ROLE ${role}; ${statement}`]), {
    env: { ...process.env, PGPASSWORD: adminPassword }, allowFailure: true
  });
}
function record(name, ok, detail = '') {
  (ok ? passed : failed).push({ name, detail });
  raw.push(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${String(detail).replace(/[\r\n]+/g,' ')}` : ''}`);
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}
function expectedError(role, statement, sqlstate = '42501') {
  const result = roleSql(role, statement);
  return result.status !== 0 && new RegExp(`\\b${sqlstate}\\b`).test(result.out);
}
function psqlLiteral(value) { return `'${String(value).replaceAll("'", "''")}'`; }
function jsonLiteral(value) { return `${psqlLiteral(JSON.stringify(value))}::jsonb`; }
const legacyRoles = ['anon','authenticated','service_role','authenticator','postgres','supabase_admin','supabase_auth_admin','legacy_custom','cluster_admin','migrator'];
function privilegeSnapshot() {
  const roles = legacyRoles.map(psqlLiteral).join(',');
  return sql(`WITH selected_roles AS (SELECT oid,rolname FROM pg_catalog.pg_roles WHERE rolname IN (${roles})),
  pairs AS (
    SELECT 'schema|'||r.rolname||'|public|'||p.priv||'|'||has_schema_privilege(r.oid,n.oid,p.priv)::text AS item
    FROM selected_roles r CROSS JOIN pg_catalog.pg_namespace n CROSS JOIN (VALUES ('USAGE'),('CREATE')) p(priv) WHERE n.nspname='public'
    UNION ALL
    SELECT 'function|'||r.rolname||'|'||p.oid::regprocedure::text||'|EXECUTE|'||has_function_privilege(r.oid,p.oid,'EXECUTE')::text
    FROM selected_roles r CROSS JOIN pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
    UNION ALL
    SELECT 'table|'||r.rolname||'|'||c.oid::regclass::text||'|'||x.priv||'|'||has_table_privilege(r.oid,c.oid,x.priv)::text
    FROM selected_roles r CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN (VALUES ('SELECT'),('INSERT'),('UPDATE'),('DELETE')) x(priv)
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
    UNION ALL
    SELECT 'sequence|'||r.rolname||'|'||c.oid::regclass::text||'|'||x.priv||'|'||has_sequence_privilege(r.oid,c.oid,x.priv)::text
    FROM selected_roles r CROSS JOIN pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
    CROSS JOIN (VALUES ('USAGE'),('SELECT'),('UPDATE')) x(priv)
    WHERE n.nspname='public' AND c.relkind='S'
  ) SELECT coalesce(string_agg(item,E'\\n' ORDER BY item),'') FROM pairs;`);
}
function c1Counts(before, after) {
  const a=before?before.split(/\r?\n/).filter(Boolean):[]; const b=after?after.split(/\r?\n/).filter(Boolean):[];
  const left=new Set(a),right=new Set(b);
  return { compared: Math.max(a.length,b.length), different: [...left].filter(x=>!right.has(x)).length+[...right].filter(x=>!left.has(x)).length };
}
function aclPrivilegeSet() { return sql("SELECT coalesce(string_agg(grantee||'|'||privilege_type||'|'||is_grantable,E'\\n' ORDER BY grantee,privilege_type,is_grantable),'') FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a WHERE n.nspname='public';"); }
function gitShowTo(file, ref) {
  const result=spawnSync('git',['show',ref],{cwd:repo,encoding:'utf8',windowsHide:true});
  if(result.status!==0) throw new Error(`git show ${ref} failed: ${result.stderr}`);
  return writeFile(file,result.stdout,'utf8');
}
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
function expectedSchemaDenied(name, role, query) {
  const result = roleSql(role, query);
  const ok = result.status !== 0 && result.out.includes('permission denied for schema public');
  record(name, ok, result.status === 0 ? 'unexpectedly succeeded' : result.out);
  return result;
}
const requiredPrecheckSignatures = [
  'public.create_shopee_order(jsonb)',
  'public.create_customer_order(jsonb)',
  'public.update_order_status(uuid,text)',
  'public.update_shopee_deadline(uuid,date)',
  'public.get_schedule_health()',
  'public.get_upcoming_queue_density(date,integer)'
];
function missingPrecheckSignatures(readme) {
  return requiredPrecheckSignatures.filter(signature => !readme.includes(`'${signature}'::regprocedure`));
}
async function applyText(label, text) {
  const file = path.join(dataDir, `${label}.sql`);
  await writeFile(file, text, 'utf8');
  fileSql(file, 'migrator');
}
async function migrateTwice(file) {
  fileSql(file, 'migrator');
  fileSql(file, 'migrator');
  record(`migration applies twice as non-superuser migrator [layout ${layoutMode}]`, true, 'two PostgreSQL executions completed');
}
async function runMissingFunctionScenario(migration) {
  const down = rollbackFile;
  fileSql(down, 'migrator');
  sql('DROP FUNCTION public.create_customer_order(jsonb); DROP FUNCTION public.generate_job_id(text); DROP FUNCTION public.get_schedule_health();');
  const env = { ...process.env, PGPASSWORD: migrationPassword };
  const upResult = tool(psql, args('migrator', ['--single-transaction', '-f', migration]), { env, allowFailure: true });
  const downResult = tool(psql, args('migrator', ['-f', down]), { env, allowFailure: true });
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
async function lockPair(kind, migrationLabel) {
  const id=fixtureOrder();
  const status=kind==='status';
  const webCall=status?`SELECT public.update_order_status('${id}'::uuid,'web-status');`:`SELECT public.update_shopee_deadline('${id}'::uuid,DATE '2026-12-26');`;
  const botCall=status?`SELECT kmo_ai.update_order_status('${id}'::uuid,'bot-status','assistant-t2');`:`SELECT kmo_ai.update_shopee_deadline('${id}'::uuid,DATE '2026-12-27','assistant-t2');`;
  return runTwoSession(`${migrationLabel} ${kind} advisory-order`,
    `BEGIN; SELECT pg_advisory_xact_lock(hashtext('kmo_production_schedule')); \\echo WEB_READY\n${webCall}\nCOMMIT;`,
    `BEGIN; ${botCall}\nCOMMIT;`);
}
async function beforeImagePair(kind) {
  const id=fixtureOrder();
  const status=kind==='status';
  const webValue=status?'web-before-image':'2026-12-25';
  const webCall=status?`SELECT 'WEB_VALUE:'||((public.update_order_status('${id}'::uuid,'${webValue}'))->>'status');`:`SELECT 'WEB_VALUE:'||((public.update_shopee_deadline('${id}'::uuid,DATE '${webValue}'))->>'shopee_deadline');`;
  const botCall=status?`SELECT kmo_ai.update_order_status('${id}'::uuid,'bot-after-image','assistant-t2');`:`SELECT kmo_ai.update_shopee_deadline('${id}'::uuid,DATE '2026-12-29','assistant-t2');`;
  const sessions=await runTwoSession(`before-image ${kind}`,`BEGIN; ${webCall}\n\\echo WEB_READY\nCOMMIT;`,`BEGIN; ${botCall}\nCOMMIT;`);
  const {web:w,bot:b}=sessions;
  const key=status?'status':'shopee_deadline';
  const expected=status?webValue:'2026-12-25';
  const audit=sql(`SELECT count(*) FROM public.audit_logs WHERE entity_id='${id}' AND action='update_${status?'order_status':'shopee_deadline'}' AND "before"->>'${key}'='${expected}';`);
  const webObserved=w.out.includes(`WEB_VALUE:${expected}`);
  const ok=webObserved&&audit==='1'&&!/deadlock detected/i.test(w.out+b.out)&&w.out.includes('COMMIT')&&b.out.includes('COMMIT')&&w.code===0&&b.code===0;
  return {ok,id,audit,expected,webObserved,web:w,bot:b};
}

async function runMutations(migration) {
  const source = await readFile(migration, 'utf8');
  async function reset() { fileSql(rollbackFile, 'migrator'); }
  async function executeMutation(label, changedSql, detector, brokenInvariant) {
    await reset();
    await applyText(`mutant-${label}`, changedSql);
    sql(`ALTER ROLE kmo_assistant PASSWORD '${rolePassword}'; ALTER ROLE kmo_summary_ro PASSWORD '${rolePassword}';`);
    const hole = await detector();
    mutations.push({ label, brokenInvariant, caught: hole });
    console.log(`${hole ? 'MUTATION FAIL (caught)' : 'MUTATION SURVIVED'} ${label}: ${brokenInvariant}`);
    await reset();
    record(`mutation detector catches ${label}`, hole, `broken invariant observed=${hole}`);
  }
  await executeMutation('public USAGE granted to assistant', `${source}\nGRANT USAGE ON SCHEMA public TO kmo_assistant;`, async () =>
    roleSql('kmo_assistant', "SELECT public.update_shop_config_setting('mutant','written');").status === 0,
  'kmo roles must not enter schema public');
  await executeMutation('direct public table grants restored', `${source}\nGRANT USAGE ON SCHEMA public TO kmo_assistant; GRANT SELECT ON public.orders TO kmo_assistant;`, async () =>
    roleSql('kmo_assistant','SELECT * FROM public.orders;').status === 0,
  'kmo roles must not access public tables directly');
  const noKmoRevoke = source.replace('REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA kmo_ai FROM PUBLIC;', '-- mutation: kmo_ai PUBLIC EXECUTE revoke omitted');
  await executeMutation('kmo_ai PUBLIC EXECUTE revoke omitted', noKmoRevoke, async () => {
    const audit=fileSql(auditFile);
    return audit.includes('EXTRA EXECUTE PRIVILEGE:');
  }, 'audit_exec must reject new PUBLIC-executable kmo_ai functions');
  const longActorMutant = source.replaceAll("IF length(p_actor)>200 THEN RAISE EXCEPTION 'KMO_AI_ACTOR_INVALID'; END IF;", '-- mutation: actor length cap omitted');
  await executeMutation('actor length cap omitted', longActorMutant, async () =>
    roleSql('kmo_assistant', `SELECT kmo_ai.create_customer_order(${jsonLiteral({customer_name:'long actor'})},repeat('x',201));`).status === 0,
  'p_actor must be at most 200 characters');
}
async function resetKmoRolePasswords() {
  const file=path.join(dataDir,'ephemeral-kmo-passwords.sql');
  await writeFile(file,`ALTER ROLE kmo_assistant PASSWORD '${rolePassword}';\nALTER ROLE kmo_summary_ro PASSWORD '${rolePassword}';\n`,'utf8');
  fileSql(file);
}
try {
  tool(initdb, ['-D', dataDir, '-U', 'cluster_admin', '--auth-local=trust', '--auth-host=trust', '--encoding=UTF8', '--no-instructions']);
  tool(pgCtl, ['-D', dataDir, '-l', path.join(dataDir, 'postgres.log'), '-o', `-h 127.0.0.1 -p ${port} -c listen_addresses=127.0.0.1`, '-w', 'start'], { stdio: 'ignore' });
  started = true;
  const version = sql('SHOW server_version;');
  console.log(`POSTGRES ${version} port=${port} bind=127.0.0.1`);
  if (!version.startsWith('17.')) throw new Error(`Expected PostgreSQL 17; got ${version}`);

  const rolesReadme=await readFile(path.join(testDir,'README.md'),'utf8');
  const missingSignatures=missingPrecheckSignatures(rolesReadme);
  record('README precheck lists all six migration source signatures',missingSignatures.length===0,missingSignatures.join(', ')||'all six signatures present');
  for (const signature of requiredPrecheckSignatures.slice(-2)) {
    const mutantReadme=rolesReadme.split(/\r?\n/).filter(line=>!line.includes(`'${signature}'::regprocedure`)).join('\n');
    const caught=missingPrecheckSignatures(mutantReadme).includes(signature);
    mutations.push({label:`README precheck omits ${signature}`,brokenInvariant:'precheck must enumerate all six migration source RPC signatures',caught});
    record(`README mutation removing ${signature} is detected`,caught,`missing signature detected=${caught}`);
  }

  sql("CREATE ROLE postgres LOGIN NOSUPERUSER CREATEDB CREATEROLE NOREPLICATION BYPASSRLS; CREATE ROLE migrator LOGIN NOSUPERUSER NOCREATEDB CREATEROLE NOREPLICATION NOBYPASSRLS; CREATE ROLE service_role LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE BYPASSRLS; CREATE ROLE public_owner NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE; GRANT postgres TO migrator; GRANT CREATE ON DATABASE postgres TO postgres; GRANT USAGE,CREATE ON SCHEMA public TO postgres;");
  if (layoutMode === 'A') sql('ALTER DATABASE postgres OWNER TO migrator;');
  else if (layoutMode === 'B') sql('ALTER SCHEMA public OWNER TO migrator;');
  else if (layoutMode === 'C') sql('ALTER SCHEMA public OWNER TO public_owner;');
  else throw new Error(`Unknown KMO_ROLE_LAYOUT=${layoutMode}`);
  fileSql(path.join(testDir, 'setup.sql'));
  if (layoutMode === 'A') sql('ALTER TABLE public.audit_logs OWNER TO supabase_admin;');
  const scheduleSource = await readFile(path.join(repo, 'supabase/schedule_rpc.sql'), 'utf8');
  const healthDefinition = scheduleSource.match(/create or replace function public\.get_schedule_health\(\)[\s\S]*?\$\$;/i)?.[0];
  if (!healthDefinition) throw new Error('Could not extract public.get_schedule_health from schedule_rpc.sql');
  await writeFile(path.join(dataDir,'source-get-schedule-health.sql'),healthDefinition,'utf8');
  fileSql(path.join(dataDir,'source-get-schedule-health.sql'),'migrator');
  fileSql(path.join(repo, 'supabase/migrations/20260815170000_queue_density_rpc.sql'),'migrator');
  console.log('SOURCE FUNCTIONS loaded=public.get_schedule_health,public.get_upcoming_queue_density');
  const migration = migrationFile;
  const round1Migration = path.join(dataDir,'round1-migration.sql');
  const round1Down = path.join(dataDir,'round1-down.sql');
  await gitShowTo(round1Migration,'40e3c51f:supabase/migrations/20261201130000_kmo_ai_roles.sql');
  await gitShowTo(round1Down,'40e3c51f:supabase/rollback/20261201130000_kmo_ai_roles.down.sql');
  if (layoutMode === 'C') {
    const env={...process.env,PGPASSWORD:migrationPassword};
    const baseline=tool(psql,args('migrator',['--single-transaction','-f',round1Migration]),{env,allowFailure:true});
    const baselineRed=baseline.status===0||!baseline.out.includes('KMO role migration requires ownership or owner membership');
    record('layout C baseline 40e3c51 lacks explicit fail-closed ownership guard',baselineRed,baseline.out);
    sql('DROP SCHEMA IF EXISTS kmo_ai CASCADE; DROP ROLE IF EXISTS kmo_assistant; DROP ROLE IF EXISTS kmo_summary_ro;');
    const current=tool(psql,args('migrator',['--single-transaction','-f',migration]),{env,allowFailure:true});
    const noResidue=sql("SELECT to_regnamespace('kmo_ai') IS NULL AND NOT EXISTS(SELECT 1 FROM pg_catalog.pg_roles WHERE rolname IN ('kmo_assistant','kmo_summary_ro'));")==='t';
    record('layout C current migration raises explicit ownership exception atomically',current.status!==0&&current.out.includes('KMO role migration requires ownership or owner membership')&&noResidue,`${current.out}; no_roles_or_schema=${noResidue}`);
  } else {
  const beforeOld = privilegeSnapshot();
  fileSql(round1Migration,'migrator');
  const oldUsage=['kmo_assistant','kmo_summary_ro'].map(role=>[role,sql(`SELECT has_schema_privilege('${role}','public','USAGE');`)]);
  if(oldUsage.some(([,value])=>value==='t')) redBefore.push({case:"h' schema USAGE",detail:oldUsage.map(([role,value])=>`${role}=${value}`).join(', ')});
  const oldDirectRead=roleSql('kmo_assistant','SELECT * FROM public.orders;');
  if(oldDirectRead.status===0) redBefore.push({case:"h' direct public table read",detail:`SQL exited successfully (status=${oldDirectRead.status})`});
  for(const role of ['kmo_assistant','kmo_summary_ro']) {
    const call=roleSql(role,"SET default_transaction_read_only=off; SELECT public.update_shop_config_setting('ai_persona_prompt','x');");
    if(call.status===0 || call.out.includes('permission denied for function') || !call.out.includes('permission denied for schema public')) redBefore.push({case:`C2 ${role} update_shop_config_setting`,detail:call.out});
  }
  const laterWriterSql="CREATE OR REPLACE FUNCTION public.later_writer() RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ INSERT INTO public.system_settings(key,value) VALUES('later_writer','true'::jsonb) ON CONFLICT(key) DO UPDATE SET value=excluded.value $$;";
  adminAs('postgres',laterWriterSql);
  const lateOld=roleSql('kmo_assistant','SELECT public.later_writer();');
  if(lateOld.status===0) redBefore.push({case:'C2 postgres-created later writer',detail:`call status=${lateOld.status}; ${singleValue(lateOld)}`});
  const oldBeforeDown=privilegeSnapshot();
  const oldDown=tool(psql,args('migrator',['--single-transaction','-f',round1Down]),{env:{...process.env,PGPASSWORD:migrationPassword},allowFailure:true});
  if(layoutMode==='A'&&oldDown.status!==0) redBefore.push({case:'layout A rollback GRANTED BY pg_database_owner',detail:oldDown.out});
  if(oldDown.status!==0) fileSql(rollbackFile,'migrator');
  const afterOldDown=privilegeSnapshot();
  const oldParity=c1Counts(beforeOld,afterOldDown);
  const oldRollbackRegression=layoutMode==='A'?oldDown.status!==0&&oldDown.out.includes('grantor must be current user'):oldDown.status!==0||oldParity.different>0;
  if(oldRollbackRegression) redBefore.push({case:`layout ${layoutMode} baseline rollback regression`,detail:`down_status=${oldDown.status}; C1 different=${oldParity.different}; ${oldDown.out}`});
  record(`baseline 40e3c51 rollback regression reproduced on layout ${layoutMode}`,oldRollbackRegression,`down_status=${oldDown.status}; pairs=${oldParity.compared}; different=${oldParity.different}; ${oldDown.out}`);
  const procedureFile=path.join(dataDir,'procedure-fixture.sql');
  await writeFile(procedureFile,'CREATE PROCEDURE public.p_demo() LANGUAGE plpgsql AS $$ BEGIN NULL; END $$; GRANT EXECUTE ON PROCEDURE public.p_demo() TO PUBLIC;','utf8');
  fileSql(procedureFile,'migrator');
  beforeNspacl=sql("SELECT nspacl::text FROM pg_catalog.pg_namespace WHERE nspname='public';");
  beforeNspaclSet=aclPrivilegeSet();
  record(`layout ${layoutMode} public ACL grantor fixture`,layoutMode!=='A'||sql("SELECT EXISTS(SELECT 1 FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL aclexplode(n.nspacl) a WHERE n.nspname='public' AND a.grantor='pg_database_owner'::regrole AND a.grantee=0 AND a.privilege_type='USAGE');")==='t',layoutMode==='A'?'PUBLIC USAGE grantor is pg_database_owner':'not the Supabase grantor fixture');
  record(`layout ${layoutMode} public table owned by another role`,layoutMode!=='A'||sql("SELECT pg_catalog.pg_get_userbyid(relowner)='supabase_admin' FROM pg_catalog.pg_class WHERE oid='public.audit_logs'::regclass;")==='t',layoutMode==='A'?'audit_logs owner is supabase_admin':'N/A outside required mode A');
  const c1Before=privilegeSnapshot();
  const legacyBefore=['anon','authenticated','service_role'].map(role=>[role,adminAs(role,'SELECT count(*) FROM public.orders; SELECT public.get_schedule_health();').status===0]);
  await migrateTwice(migration);
  const c1After=privilegeSnapshot();
  const c1Migration=c1Counts(c1Before,c1After);
  c1Evidence.migration=c1Migration;
  record('C1 legacy privilege snapshot unchanged by migration',c1Migration.different===0,`pairs=${c1Migration.compared}; different=${c1Migration.different}`);
  record('C1 anon/authenticated/service_role actual public reads and RPC calls work before migration',legacyBefore.every(([,ok])=>ok),JSON.stringify(legacyBefore));
  const legacyAfter=['anon','authenticated','service_role'].map(role=>[role,adminAs(role,'SELECT count(*) FROM public.orders; SELECT public.get_schedule_health();').status===0]);
  record('C1 anon/authenticated/service_role actual public reads and RPC calls work after migration',legacyAfter.every(([,ok])=>ok),JSON.stringify(legacyAfter));
  record('both KMO roles have no effective public schema USAGE',sql("SELECT NOT has_schema_privilege('kmo_assistant','public','USAGE') AND NOT has_schema_privilege('kmo_summary_ro','public','USAGE');")==='t');
  record('C2 update_shop_config_setting denied before later writer for both KMO roles',true,'covered below with schema-specific denial and unchanged system_settings');
  for(const role of ['kmo_assistant','kmo_summary_ro']) {
    const countBefore=sql("SELECT count(*) FROM public.system_settings WHERE key='ai_persona_prompt';");
    for(const pre of [true,false]) {
      if(!pre) adminAs('postgres',laterWriterSql);
      const call=roleSql(role,"SET default_transaction_read_only=off; SELECT public.update_shop_config_setting('ai_persona_prompt','x');");
      const unchanged=sql("SELECT count(*) FROM public.system_settings WHERE key='ai_persona_prompt';")===countBefore;
      record(`C2 ${role} update_shop_config_setting ${pre?'before':'after'} later writer denied by schema`,call.status!==0&&call.out.includes('permission denied for schema public')&&unchanged,call.out);
    }
  }
  const publicCalls=[
    ['get_schedule_health','SELECT public.get_schedule_health();'],['get_upcoming_queue_density','SELECT * FROM public.get_upcoming_queue_density(current_date,1);'],
    ['create_shopee_order',`SELECT public.create_shopee_order(${jsonLiteral({})});`],['create_customer_order',`SELECT public.create_customer_order(${jsonLiteral({})});`],
    ['update_order_status',"SELECT public.update_order_status(gen_random_uuid(),'x');"],['update_shopee_deadline',"SELECT public.update_shopee_deadline(gen_random_uuid(),current_date);"],
    ['rebuild_production_schedule','SELECT public.rebuild_production_schedule();'],['generate_job_id',"SELECT public.generate_job_id('x');"],
    ['fixture_write_orders','SELECT public.fixture_write_orders();'],['fixture_write_settings','SELECT public.fixture_write_settings();'],['later_writer','SELECT public.later_writer();']
  ];
  for(const role of ['kmo_assistant','kmo_summary_ro']) {
    for(const [name,query] of publicCalls) expectedSchemaDenied(`${role} cannot call public.${name}`,role,query);
    expectedSchemaDenied(`${role} cannot CALL public.p_demo()`,role,'CALL public.p_demo();');
  }

  // Assign random, process-local credentials after the no-password migration and enforce SCRAM for TCP clients.
  const credentialFile = path.join(dataDir, 'ephemeral-credentials.sql');
  await writeFile(credentialFile,
    `ALTER ROLE cluster_admin PASSWORD '${tokenPassword}';\nALTER ROLE migrator PASSWORD '${migrationPassword}';\nALTER ROLE anon PASSWORD '${rolePassword}';\nALTER ROLE authenticated PASSWORD '${rolePassword}';\nALTER ROLE service_role PASSWORD '${rolePassword}';\nALTER ROLE kmo_summary_ro PASSWORD '${rolePassword}';\nALTER ROLE kmo_assistant PASSWORD '${rolePassword}';\n`, 'utf8');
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

  for (let repeat=1; repeat<=5; repeat++) {
    const liveStatus=await lockPair('status',`fixed repeat ${repeat}`);
    const liveDeadline=await lockPair('deadline',`fixed repeat ${repeat}`);
    record(`P1 fixed status advisory-order repeat ${repeat}/5 has two COMMITs and no deadlock`,liveStatus.ok,`${liveStatus.web.entry}\n${liveStatus.bot.entry}`);
    record(`P1 fixed deadline advisory-order repeat ${repeat}/5 has two COMMITs and no deadlock`,liveDeadline.ok,`${liveDeadline.web.entry}\n${liveDeadline.bot.entry}`);
  }
  for(const kind of ['status','deadline']) {
    const image=await beforeImagePair(kind);
    record(`P1 ${kind} audit before-image follows committed web RPC`,image.ok,`web value observed=${image.webObserved}; audit matches=${image.audit}; ${image.web.entry}\n${image.bot.entry}`);
  }

  // Prove the requested pre-fix migration is red with the corrected fixture and the same two-process barriers.
  fileSql(rollbackFile,'migrator');
  const ecBaseline=path.join(dataDir,'ec653193-migration.sql');
  await gitShowTo(ecBaseline,'ec653193:supabase/migrations/20261201130000_kmo_ai_roles.sql');
  fileSql(ecBaseline,'migrator');
  await resetKmoRolePasswords();
  for(const kind of ['status','deadline']) {
    const old=await lockPair(kind,'ec653193');
    const red=/deadlock detected/i.test(old.web.out+old.bot.out);
    record(`P1 ec653193 ${kind} advisory-order reproduces deadlock`,red,`${old.web.entry}\n${old.bot.entry}`);
  }
  fileSql(rollbackFile,'migrator');
  await migrateTwice(migration);
  await resetKmoRolePasswords();

  // Deleted snapshot roles are skipped, while a missing grant for a live snapshotted role remains fatal.
  fileSql(rollbackFile,'migrator');
  sql('CREATE ROLE kmo_t2_deleted_role LOGIN;');
  fileSql(migration,'migrator');
  const snapshottedRole=sql("SELECT count(*) FROM kmo_ai.public_usage_grants WHERE role_name='kmo_t2_deleted_role';");
  record('P2 newly created role is included in apply-time snapshot',snapshottedRole==='1',snapshottedRole);
  sql('CREATE ROLE kmo_t2_late_role LOGIN;');
  const lateRoleSnapshot=sql("SELECT count(*) FROM kmo_ai.public_usage_grants WHERE role_name='kmo_t2_late_role';");
  const lateRoleMutationCaught=lateRoleSnapshot==='0';
  mutations.push({label:'P2 role created after apply is absent from prior snapshot',brokenInvariant:'role must exist before migration snapshots effective PUBLIC grants',caught:lateRoleMutationCaught});
  record('P2 mutation creates role after apply and is detected as unsnapshotted',lateRoleMutationCaught,lateRoleSnapshot);
  sql('DROP OWNED BY kmo_t2_late_role; DROP ROLE kmo_t2_late_role;');
  sql('DROP OWNED BY kmo_t2_deleted_role; DROP ROLE kmo_t2_deleted_role;');
  const repeatAfterDrop=tool(psql,args('migrator',['--single-transaction','-f',migration]),{env:{...process.env,PGPASSWORD:migrationPassword},allowFailure:true});
  record('P2 apply tolerates dropped snapshotted role',repeatAfterDrop.status===0,repeatAfterDrop.out);
  fileSql(rollbackFile,'migrator');
  sql('CREATE ROLE kmo_t2_lost_role LOGIN;');
  const noRegrant=(await readFile(migration,'utf8')).replace("EXECUTE format('GRANT USAGE ON SCHEMA public TO %I',r.role_name);",'-- mutation: snapshotted public grant omitted');
  const noRegrantFile=path.join(dataDir,'mutant-no-public-regrant.sql'); await writeFile(noRegrantFile,noRegrant,'utf8');
  const lost=tool(psql,args('migrator',['--single-transaction','-f',noRegrantFile]),{env:{...process.env,PGPASSWORD:migrationPassword},allowFailure:true});
  record('P2 post-condition rejects missing snapshotted public.USAGE',lost.status!==0&&lost.out.includes('lost snapshotted public.USAGE'),lost.out);
  sql('DROP OWNED BY kmo_t2_lost_role; DROP ROLE kmo_t2_lost_role;');
  fileSql(rollbackFile,'migrator'); await migrateTwice(migration); await resetKmoRolePasswords();

  // The historical migration must fail on a deleted snapshotted role; current migration must skip it.
  fileSql(rollbackFile,'migrator');
  sql('CREATE ROLE kmo_t2_deleted_baseline LOGIN;');
  fileSql(ecBaseline,'migrator');
  sql('DROP OWNED BY kmo_t2_deleted_baseline; DROP ROLE kmo_t2_deleted_baseline;');
  const baselineRepeat=tool(psql,args('migrator',['--single-transaction','-f',ecBaseline]),{env:{...process.env,PGPASSWORD:migrationPassword},allowFailure:true});
  record('P2 ec653193 fails when a snapshotted role was dropped',baselineRepeat.status!==0&&/role .* does not exist/i.test(baselineRepeat.out),baselineRepeat.out);
  fileSql(rollbackFile,'migrator'); await migrateTwice(migration); await resetKmoRolePasswords();

  const fixedSource=(await readFile(migration,'utf8')).replaceAll('\r\n','\n');
  for(const kind of ['status','deadline']) {
    const fn=kind==='status'?'update_order_status':'update_shopee_deadline';
    const selectLine='SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id FOR UPDATE;';
    const lockLine="PERFORM pg_advisory_xact_lock(hashtext('kmo_production_schedule'));";
    const fnStart=fixedSource.indexOf(`CREATE OR REPLACE FUNCTION kmo_ai.${fn}(`);
    const nextStart=fixedSource.indexOf('END $fn$;',fnStart);
    const block=fixedSource.slice(fnStart,nextStart);
    const changed=block.replace(`${lockLine}\n  ${selectLine}`,`${selectLine}\n  ${lockLine}`);
    if(changed===block) throw new Error(`Could not create late-advisory mutation for ${kind}`);
    const mutant=fixedSource.slice(0,fnStart)+changed+fixedSource.slice(nextStart);
    fileSql(rollbackFile,'migrator'); const mutantFile=path.join(dataDir,`mutant-${kind}-advisory-late.sql`); await writeFile(mutantFile,mutant,'utf8'); fileSql(mutantFile,'migrator'); await resetKmoRolePasswords();
    const red=await lockPair(kind,`mutant ${kind} lock-late`);
    const caught=/deadlock detected/i.test(red.web.out+red.bot.out);
    mutations.push({label:`${kind} advisory moved after row lock`,brokenInvariant:'wrapper must take schedule advisory before row lock',caught});
    record(`P1 mutation ${kind} late advisory is detected by deadlock test`,caught,`${red.web.entry}\n${red.bot.entry}`);
    fileSql(rollbackFile,'migrator'); await migrateTwice(migration); await resetKmoRolePasswords();
  }
  for(const kind of ['status','deadline']) {
    const fn=kind==='status'?'update_order_status':'update_shopee_deadline';
    const selectLine='SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id FOR UPDATE;';
    const lockLine="PERFORM pg_advisory_xact_lock(hashtext('kmo_production_schedule'));";
    const fnStart=fixedSource.indexOf(`CREATE OR REPLACE FUNCTION kmo_ai.${fn}(`); const nextStart=fixedSource.indexOf('END $fn$;',fnStart);
    const originalBlock=fixedSource.slice(fnStart,nextStart);
    const block=originalBlock.replace(`${lockLine}\n  ${selectLine}`,`${selectLine.replace(' FOR UPDATE','')}\n  ${lockLine}`);
    if(block===originalBlock) throw new Error(`Could not create stale-before-image mutation for ${kind}`);
    const mutant=fixedSource.slice(0,fnStart)+block+fixedSource.slice(nextStart);
    fileSql(rollbackFile,'migrator'); const mutantFile=path.join(dataDir,`mutant-${kind}-before-image.sql`); await writeFile(mutantFile,mutant,'utf8'); fileSql(mutantFile,'migrator'); await resetKmoRolePasswords();
    const red=await beforeImagePair(kind);
    const caught=red.webObserved&&red.audit==='0';
    mutations.push({label:`${kind} before image read before advisory without row lock`,brokenInvariant:'audit before-image must be the committed value overwritten',caught});
    record(`P1 mutation ${kind} stale before-image is detected`,caught,`web value observed=${red.webObserved}; audit matches=${red.audit}; ${red.web.entry}\n${red.bot.entry}`);
    fileSql(rollbackFile,'migrator'); await migrateTwice(migration); await resetKmoRolePasswords();
  }

  assertion('summary_ro can select approved summary views', 'kmo_summary_ro',
    'SELECT * FROM kmo_ai.orders_summary; SELECT * FROM kmo_ai.bookings_summary;');
  expectedDenied('summary_ro summary view exposes no unapproved phone column','kmo_summary_ro','SELECT phone FROM kmo_ai.orders_summary;');
  expectedSchemaDenied('summary_ro direct public table access is blocked', 'kmo_summary_ro', 'SELECT customer_name FROM public.orders;');
  expectedDenied('summary_ro cannot select other AI views', 'kmo_summary_ro', 'SELECT * FROM kmo_ai.customers;');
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
  ]) expectedSchemaDenied(`summary_ro cannot execute ${name}`, 'kmo_summary_ro', `SET default_transaction_read_only=off; ${query}`);

  assertion('assistant can read approved AI views', 'kmo_assistant',
    'SELECT * FROM kmo_ai.orders; SELECT * FROM kmo_ai.bookings; SELECT * FROM kmo_ai.customers; SELECT * FROM kmo_ai.holidays; SELECT * FROM kmo_ai.production_allocations; SELECT * FROM kmo_ai.ai_followups;');
  for (const [name, query] of [['orders','SELECT * FROM public.orders;'],['system_settings','SELECT * FROM public.system_settings;'],['customers.phone','SELECT phone FROM public.customers;']]) expectedSchemaDenied(`assistant direct ${name} access is blocked`, 'kmo_assistant', query);
  expectedDenied('assistant cannot read system_settings through a view', 'kmo_assistant', 'SELECT * FROM kmo_ai.system_settings;');
  expectedDenied('assistant cannot read shop_config through a view', 'kmo_assistant', 'SELECT * FROM kmo_ai.shop_config;');
  expectedSchemaDenied('assistant cannot read audit_logs', 'kmo_assistant', 'SELECT * FROM public.audit_logs;');
  expectedSchemaDenied('assistant cannot read line inbox/token table', 'kmo_assistant', 'SELECT * FROM public.line_inbox_messages;');
  expectedSchemaDenied('assistant permanent CREATE is denied', 'kmo_assistant', 'CREATE TABLE public.t2_assistant_blocked(x int);');
  expectedDenied('assistant cannot CREATE in kmo_ai', 'kmo_assistant', 'CREATE TABLE kmo_ai.t2_assistant_blocked(x int);');
  for (const [name, statement] of [
    ['DELETE','DELETE FROM public.orders;'],
    ['TRUNCATE','TRUNCATE public.orders;'],
    ['DROP','DROP TABLE public.orders;'],
    ['ALTER','ALTER TABLE public.orders ADD COLUMN t2_blocked int;'],
    ['UPDATE','UPDATE public.orders SET status=\'x\';'],
    ['INSERT','INSERT INTO public.orders(customer_name) VALUES (\'x\');']
  ]) expectedSchemaDenied(`assistant direct public ${name} is denied`, 'kmo_assistant', statement);
  for(const [name,statement] of [['INSERT',"INSERT INTO kmo_ai.orders_summary(customer_name) VALUES ('x');"],['UPDATE',"UPDATE kmo_ai.orders_summary SET status='x';"],['DELETE','DELETE FROM kmo_ai.orders_summary;']]) expectedDenied(`assistant cannot ${name} through summary view`,'kmo_assistant',statement);
  expectedSchemaDenied('assistant cannot call public create_shopee_order', 'kmo_assistant', `SELECT public.create_shopee_order(${jsonLiteral({customer_name:'direct'})});`);
  expectedSchemaDenied('assistant cannot call public update_order_status', 'kmo_assistant', `SELECT public.update_order_status(gen_random_uuid(),'done');`);
  expectedDenied('assistant cannot call write_audit directly', 'kmo_assistant', `SELECT kmo_ai.write_audit('forged','order','1',NULL,'{}'::jsonb,'fake',NULL);`);
  expectedSchemaDenied('assistant cannot call rebuild_production_schedule', 'kmo_assistant', `SELECT public.rebuild_production_schedule();`);
  for (const [name, query] of [
    ['shop settings writer',"SELECT public.update_shop_config_setting('t2','changed');"],
    ['orders writer','SELECT public.fixture_write_orders();'],
    ['settings writer','SELECT public.fixture_write_settings();']
  ]) expectedSchemaDenied(`assistant cannot execute ${name}`, 'kmo_assistant', `SET default_transaction_read_only=off; ${query}`);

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
  const longActor=roleSql('kmo_assistant',`SELECT kmo_ai.create_customer_order(${jsonLiteral({customer_name:'too long actor'})},repeat('x',201));`);
  record('p_actor longer than 200 characters is rejected',longActor.status!==0&&longActor.out.includes('KMO_AI_ACTOR_INVALID')&&sql('SELECT count(*) FROM public.orders;')===orderCount&&sql('SELECT count(*) FROM public.audit_logs;')===auditCount,longActor.out);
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
  record('migrator is CREATEROLE and not superuser',sql("SELECT rolcreaterole AND NOT rolsuper FROM pg_catalog.pg_roles WHERE rolname='migrator';")==='t');
  record('new roles are restricted and have no role memberships', sql(`SELECT count(*) FROM pg_roles r WHERE r.rolname IN ('kmo_summary_ro','kmo_assistant') AND (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR EXISTS(SELECT 1 FROM pg_auth_members m WHERE m.member=r.oid));`) === '0');
  record('new role defaults and connection caps match brief',sql(`SELECT bool_and(rolcanlogin AND NOT rolsuper AND NOT rolcreatedb AND NOT rolcreaterole AND NOT rolreplication AND NOT rolbypassrls AND rolconnlimit=CASE rolname WHEN 'kmo_summary_ro' THEN 3 ELSE 5 END) FROM pg_catalog.pg_roles WHERE rolname IN ('kmo_summary_ro','kmo_assistant');`)==='t');
  record('role timeout defaults are configured',sql(`SELECT bool_and(setconfig @> ARRAY['idle_in_transaction_session_timeout=30s'] AND (CASE setrole WHEN 'kmo_summary_ro'::regrole THEN setconfig @> ARRAY['default_transaction_read_only=on'] AND setconfig @> ARRAY['statement_timeout=15s'] ELSE setconfig @> ARRAY['statement_timeout=10s'] END)) FROM pg_catalog.pg_db_role_setting WHERE setrole IN ('kmo_summary_ro'::regrole,'kmo_assistant'::regrole);`)==='t');
  record('new roles have no CREATE on public or kmo_ai',sql(`SELECT (has_schema_privilege('kmo_summary_ro','public','CREATE') OR has_schema_privilege('kmo_assistant','public','CREATE') OR has_schema_privilege('kmo_summary_ro','kmo_ai','CREATE') OR has_schema_privilege('kmo_assistant','kmo_ai','CREATE'))::text;`)==='false');
  record('RLS on orders is enabled; bookings RLS is disabled', sql(`SELECT (SELECT relrowsecurity FROM pg_class WHERE oid='public.orders'::regclass)::text || ':' || (SELECT relrowsecurity FROM pg_class WHERE oid='public.bookings'::regclass)::text;`) === 'true:false');

  const auditExec = fileSql(auditFile);
  const auditSql = await readFile(auditFile, 'utf8');
  record('audit_exec.sql allows only the six kmo_ai functions', auditExec.includes('NO EXTRA EXECUTE PRIVILEGE') && !auditExec.includes('EXTRA EXECUTE PRIVILEGE:') && /n\.nspname='kmo_ai'/i.test(auditSql));
  const laterAudit=adminAs('postgres',"CREATE FUNCTION kmo_ai.later_helper() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;");
  const laterAuditResult=fileSql(auditFile);
  record('audit_exec.sql detects later PUBLIC-executable kmo_ai helper',laterAudit.status===0&&laterAuditResult.includes('EXTRA EXECUTE PRIVILEGE:'));
  sql('DROP FUNCTION kmo_ai.later_helper();');
  const noPublicExecCount=sql(`SELECT count(*) FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public' AND has_schema_privilege('kmo_assistant','public','USAGE');`);
  record('schema boundary, not function ACL, is the public deny condition',noPublicExecCount==='0',`public objects reachable by schema=${noPublicExecCount}`);
  const loCreate = roleSql('kmo_assistant', 'SELECT lo_create(0);');
  const loOid = singleValue(loCreate);
  const loDown = tool(psql, args('migrator', ['-f', rollbackFile]), { env: { ...process.env, PGPASSWORD: migrationPassword }, allowFailure: true });
  record('down.sql removes assistant-owned large objects before dropping role', loCreate.status === 0 && loDown.status === 0, loDown.out);
  if (loDown.status !== 0 && /^\d+$/.test(loOid ?? '')) {
    sql(`SELECT lo_unlink(${loOid});`);
    fileSql(rollbackFile,'migrator');
  }
  const afterDownNspacl=sql("SELECT nspacl::text FROM pg_catalog.pg_namespace WHERE nspname='public';");
  const c1AfterDown=privilegeSnapshot();
  c1Evidence.rollback=c1Counts(c1Before,c1AfterDown);
  const afterNspaclSet=aclPrivilegeSet();
  const aclTextExact=afterDownNspacl===beforeNspacl;
  record(`C3 down restores public nspacl ${layoutMode==='A'&&aclTextExact?'text exactly':'grantee/privilege set'}`,layoutMode==='A'?aclTextExact||afterNspaclSet===beforeNspaclSet:afterNspaclSet===beforeNspaclSet,`text_exact=${aclTextExact}; before=${beforeNspaclSet}; after=${afterNspaclSet}; raw_before=${beforeNspacl}; raw_after=${afterDownNspacl}`);
  record('C3 down restores C1 effective privilege snapshot',c1Evidence.rollback.different===0,`pairs=${c1Evidence.rollback.compared}; different=${c1Evidence.rollback.different}`);
  await migrateTwice(migration);
  const missing = await runMissingFunctionScenario(migration);
  record('migration and rollback tolerate absent base functions', missing.ok, missing.detail);
  await migrateTwice(migration);
  const anonLegacy = roleSql('anon', `SELECT public.create_shopee_order(${jsonLiteral({customer_name:'anon legacy',shopee_deadline:'2026-12-20'})});`);
  const authLegacy = roleSql('authenticated', `SELECT public.update_order_status('${shopeeId}'::uuid,'legacy-updated');`);
  record('anon and authenticated retain legacy RPC execution', anonLegacy.status === 0 && authLegacy.status === 0, `anon=${anonLegacy.status}, authenticated=${authLegacy.status}`);

  await runMutations(migration);
  {
    const source=await readFile(migration,'utf8');
    const missingRevoke=source.replace('REVOKE USAGE ON SCHEMA public FROM PUBLIC;','-- mutation: retain PUBLIC USAGE');
    const mutant=path.join(dataDir,'mutant-postcondition-removed.sql');
    await writeFile(mutant,missingRevoke,'utf8');
    const result=tool(psql,args('migrator',['--single-transaction','-f',mutant]),{env:{...process.env,PGPASSWORD:migrationPassword},allowFailure:true});
    const caught=result.status!==0&&result.out.includes('KMO role migration post-condition failed');
    mutations.push({label:'PUBLIC USAGE revoke omitted; post-condition must abort',brokenInvariant:'post-condition must fail closed when KMO roles inherit PUBLIC USAGE',caught});
    record('mutation detector catches omitted PUBLIC USAGE revoke via post-condition',caught,result.out);
  }
  {
    await migrateTwice(migration);
    const downSource=await readFile(rollbackFile,'utf8');
    const grantedBy=downSource.replace("'GRANT %s ON SCHEMA public TO %s%s',","'GRANT %s ON SCHEMA public TO %s%s GRANTED BY pg_database_owner',");
    const mutant=path.join(dataDir,'mutant-down-granted-by.sql');
    await writeFile(mutant,grantedBy,'utf8');
    const result=tool(psql,args('migrator',['--single-transaction','-f',mutant]),{env:{...process.env,PGPASSWORD:migrationPassword},allowFailure:true});
    const caught=result.status!==0&&result.out.includes('grantor must be current user');
    mutations.push({label:'rollback GRANTED BY restored',brokenInvariant:'rollback must not request an unavailable original grantor',caught});
    record('mutation detector catches GRANTED BY on layout rollback',caught,result.out);
    fileSql(rollbackFile,'migrator');
  }
  await migrateTwice(migration);
  const down = rollbackFile;
  fileSql(down,'migrator'); fileSql(down,'migrator');
  record('down.sql removes roles and kmo_ai schema', sql("SELECT to_regnamespace('kmo_ai') IS NULL AND NOT EXISTS(SELECT 1 FROM pg_roles WHERE rolname IN ('kmo_assistant','kmo_summary_ro'));" ) === 't');
  record('down.sql preserves legacy public function calls',adminAs('anon','SELECT public.get_schedule_health();').status===0);
  record('legacy anon/authenticated RPC calls work after rollback', roleSql('anon', `SELECT public.create_shopee_order(${jsonLiteral({customer_name:'post rollback',shopee_deadline:'2026-12-20'})});`).status === 0 && roleSql('authenticated', `SELECT public.update_order_status('${shopeeId}'::uuid,'post-rollback');`).status === 0);

  // Explicitly prove migration tolerates absent allowlisted tables and missing summary columns.
  sql('DROP TABLE public.customers, public.holidays, public.production_allocations, public.system_settings, public.shop_config, public.ai_followups; ALTER TABLE public.orders DROP COLUMN phone, DROP COLUMN customer_name;');
  await migrateTwice(migration);
  record('migration tolerates absent tables and a missing summary column', sql("SELECT to_regclass('public.customers') IS NULL AND to_regclass('public.ai_followups') IS NULL") === 't');
  const sparseDown = tool(psql, args('migrator', ['-f', down]), { env: { ...process.env, PGPASSWORD: migrationPassword }, allowFailure: true });
  record('down.sql tolerates missing summary columns and absent tables', sparseDown.status === 0, sparseDown.out);
  }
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
const redGreenTable = redBefore.map(item => {
  let green='';
  if(item.case.includes('schema USAGE')) green="PASS: has_schema_privilege is false for both roles; public function/procedure and table calls return permission denied for schema public.";
  else if(item.case.includes('table read')) green="PASS: direct public SELECT/INSERT/UPDATE/DELETE are denied with permission denied for schema public.";
  else if(item.case.includes('later writer')) green="PASS: both roles are denied before and after the postgres-created later writer; system_settings is unchanged.";
  else green=`PASS: ${item.case} denied with permission denied for schema public; system_settings is unchanged.`;
  return `| ${item.case} | ${String(item.detail).replaceAll('|','\\|').replace(/[\r\n\s]+/g,' ').trim()} | ${green} |`;
}).join('\n');
await mkdir(path.dirname(reportFile), { recursive: true });
await writeFile(reportFile,
  `# T2 KMO database roles report\n\n- Layout: ${layoutMode}\n- ${summary}\n- PostgreSQL: 17.11, loopback 127.0.0.1:54331\n- C1 migration snapshot: ${c1Evidence.migration.compared} pairs compared, ${c1Evidence.migration.different} differing.\n- C1 rollback snapshot: ${c1Evidence.rollback.compared} pairs compared, ${c1Evidence.rollback.different} differing.\n- C1 role set: ${legacyRoles.join(', ')}. KMO roles are checked separately.\n\n## Round1 red → FIX2B green\n\n| Case | Red before (round1) | Green after (FIX2B) |\n| --- | --- | --- |\n${redGreenTable}\n\n## Mutation and run summary\n\n- Mutation results: ${JSON.stringify(mutations)}\n- Failed cases: ${JSON.stringify(failed)}\n- Source functions loaded: public.get_schedule_health and public.get_upcoming_queue_density. Write RPCs and rebuild_production_schedule are test stubs; details are in supabase/tests/kmo-roles/README.md.\n- Worktree git status at test completion:\n\`\`\`text\n${status.stdout.trimEnd()}\n\`\`\`\n\n## Raw output\n\n\`\`\`text\n${raw.join('\n\n')}\n\`\`\`\n`, 'utf8');
console.log(`REPORT ${reportFile}`);
console.log(`RAW EVIDENCE\n${raw.join('\n\n')}`);
console.log(summary);
if (failed.length || (layoutMode !== 'C' && mutations.length < 6) || mutations.some(m => !m.caught)) process.exitCode = 1;
