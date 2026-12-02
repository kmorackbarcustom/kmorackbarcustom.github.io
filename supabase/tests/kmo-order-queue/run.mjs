import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const migration = resolve(root, 'supabase/migrations/20261202150000_kmo_order_queue_central.sql');
const rollback = resolve(root, 'supabase/rollback/20261202150000_kmo_order_queue_central.down.sql');
const defs = process.env.KMO_PROD_DEFS;
const pgBin = process.env.KMO_PG_BIN;
const exe = (name) => join(pgBin, `${name}${process.platform === 'win32' ? '.exe' : ''}`);
const port = Number(process.env.KMO_PG_PORT || 55443);
const data = join(os.tmpdir(), `kmo-order-queue-pg-${process.pid}`);
const socket = join(os.tmpdir(), `kmo-order-queue-sock-${process.pid}`);
const env = { ...process.env, PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres', PGDATABASE: 'postgres' };
const run = (bin, args, options = {}) => {
  const r = spawnSync(bin, args, { encoding: 'utf8', env, ...options });
  if (r.status !== 0) throw new Error(`${bin} failed (${r.status}):\n${r.stderr || r.stdout || ''}`);
  return (r.stdout || '').trim();
};
const psql = (sql, allowFail = false) => {
  const r = spawnSync(exe('psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-At'], { encoding: 'utf8', input: sql, env: { ...env, PGCLIENTENCODING: 'UTF8' } });
  if (!allowFail && r.status !== 0) throw new Error(`psql failed:\n${r.stderr || r.stdout}`);
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
};
const psqlLoose = (sql, database = 'postgres') => spawnSync(exe('psql'), ['-X','-v','VERBOSITY=verbose','-At','-d',database], { encoding:'utf8',input:sql,env:{...env,PGCLIENTENCODING:'UTF8'} });
const publicCatalogSnapshot = () => psql(`select md5(coalesce(string_agg(oid||':'||pg_get_functiondef(oid)||':'||coalesce(proacl::text,'null')||':'||coalesce(proconfig::text,'null'),E'\\n' order by oid),'')) from pg_proc where pronamespace='public'::regnamespace`).stdout;
const fileSql = (path) => readFileSync(path, 'utf8').split('\r\n').join('\n');
const results = [];
const record = (name, ok, detail = '') => results.push({ name, passed: Boolean(ok), detail: String(detail) });
const check = (name, expression, detail = '') => {
  const r = psql(`select (${expression})::text`);
  const ok = r.stdout === 'true'; record(name, ok, detail); return ok;
};
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const id = (n) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`;
const clean = () => psql('truncate public.production_allocations,public.kmo_queue_events,public.kmo_queue_pickups,public.kmo_order_audit,public.orders,public.holidays restart identity');
const order = (n, items = ['แคชบาร์'], opts = {}) => {
  const uuid = id(n), channel = opts.channel ?? 'Line', status = opts.status ?? 'pending', created = opts.created ?? `2026-12-01 10:${String(n % 60).padStart(2, '0')}:00+07`, deadline = opts.deadline ? q(opts.deadline) + '::date' : 'null';
  const itemSql = `array[${items.map(q).join(',')}]::text[]`;
  psql(`insert into public.orders(id,order_id,customer_name,channel,status,priority,items,unit,created_at,shopee_deadline,due_date,delivery_type,ready_stock) values (${q(uuid)}::uuid,${q('T-'+n)},${q('Fixture')},${q(channel)},${q(status)},${q(opts.priority ?? 'normal')},${itemSql},${opts.unit ?? 1},${q(created)}::timestamptz,${deadline},${opts.due ? q(opts.due)+'::date' : 'null'},${q(opts.delivery ?? 'delivery')},${opts.ready_stock ? 'true' : 'false'})`);
  return uuid;
};
const alloc = (uuid, day, units, source = 'customer') => psql(`insert into public.production_allocations(order_id,work_date,units,source) values (${q(uuid)}::uuid,${q(day)}::date,${units},${q(source)})`);
const prodAclFunctions = ['create_customer_order(jsonb)','create_shopee_order(jsonb)','get_schedule_health()','rebuild_production_schedule()','update_order_status(uuid,text)','update_shopee_deadline(uuid,date)','get_upcoming_queue_density(date,integer)'];
const aclMatrixSql = `select p.proname||'('||replace(oidvectortypes(p.proargtypes),' ','')||')' signature,
  has_function_privilege('anon',p.oid,'execute') anon_ok,
  has_function_privilege('authenticated',p.oid,'execute') auth_ok,
  has_function_privilege('service_role',p.oid,'execute') service_ok,
  exists(select 1 from aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a where a.grantee=0 and a.privilege_type='EXECUTE') public_ok
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and (p.proname||'('||replace(oidvectortypes(p.proargtypes),' ','')||')')=any(${`array[${prodAclFunctions.map(q).join(',')}]`}) order by signature`;
const prodAclCheck = `select count(*)=7 and bool_and(
  case when signature in ('create_customer_order(jsonb)','create_shopee_order(jsonb)','get_schedule_health()')
    then anon_ok and auth_ok and service_ok and public_ok
    else not anon_ok and not auth_ok and service_ok and not public_ok end
 ) from (${aclMatrixSql}) acl`;

const extractDefs = () => {
  const source = fileSql(defs);
  const names = ['kmo_insert_order_from_payload','create_customer_order','create_shopee_order','update_shopee_deadline','get_schedule_health','get_upcoming_queue_density','kmo_day_has_capacity','rebuild_production_schedule','update_order_status'];
  return names.map((name) => {
    const start = source.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
    if (start < 0) throw new Error(`Definition missing from SQL fixture: ${name}`);
    const end = source.indexOf('$function$\n;', start);
    if (end < 0) throw new Error(`Could not parse SQL fixture definition: ${name}`);
    return source.slice(start, end + '$function$\n;'.length);
  }).join('\n');
};
const extractFunctionBody = (name) => {
  const source=fileSql(defs); const start=source.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`); const bodyStart=source.indexOf('AS $function$',start); const end=source.indexOf('$function$',bodyStart+'AS $function$'.length);
  if(start<0||bodyStart<0||end<0)throw new Error(`Definition body missing: ${name}`);
  return source.slice(bodyStart+'AS $function$'.length,end).trim();
};

const fixture = `
create role service_role nologin bypassrls; create role anon nologin; create role authenticated nologin; create role limited_writer nologin;
create extension if not exists pgcrypto;
create table public.orders(id uuid primary key default gen_random_uuid(),created_at timestamptz not null default now(),updated_at timestamptz default now(),customer_name text,unit numeric,production_days integer,start_date date,due_date date,status text default 'pending',line_user_id text,line_linked_at timestamptz,priority text default 'normal',remaining_unit numeric,order_id text unique,contact text,channel text,brand text,model text,items text[] default '{}',payment_type text,shopee_order_id text,shopee_deadline date,color text,delivery_type text,delivery_address text,assigned_mechanic_username text,last_followup_at timestamptz,followup_count integer default 0,note text,cart_meta jsonb,estimated_total numeric,source_page text);
create table public.production_allocations(id uuid primary key default gen_random_uuid(),order_id uuid not null references public.orders(id) on delete cascade,work_date date not null,units numeric not null check(units>0),source text not null check(source in ('shopee','customer')),created_at timestamptz default now(),unique(order_id,work_date));
create table public.holidays(id serial primary key,date date not null unique,reason text,created_at timestamptz default now());
alter table public.orders enable row level security; alter table public.production_allocations enable row level security; alter table public.holidays enable row level security;
grant all on public.orders,public.production_allocations,public.holidays to anon,authenticated,service_role;
grant usage,select on all sequences in schema public to anon,authenticated,service_role;
create policy holidays_anon_read on public.holidays for select to anon using(true);
grant select,update on public.orders to limited_writer;
create policy orders_limited_writer_update on public.orders for update to limited_writer using(true) with check(true);
create policy orders_limited_writer_read on public.orders for select to limited_writer using(true);
create function public.kmo_today() returns date language sql stable as $$ select date '2026-12-07' $$;
create function public.kmo_closed_weekdays() returns integer[] language sql immutable as $$ select array[2]::integer[] $$;
`;
const prodAclSetupSql = `revoke all on function public.create_customer_order(jsonb),public.create_shopee_order(jsonb),public.get_schedule_health(),public.rebuild_production_schedule(),public.update_order_status(uuid,text),public.update_shopee_deadline(uuid,date),public.get_upcoming_queue_density(date,integer) from public,anon,authenticated,service_role;
grant execute on function public.create_customer_order(jsonb),public.create_shopee_order(jsonb),public.get_schedule_health() to public,anon,authenticated,service_role;
grant execute on function public.rebuild_production_schedule(),public.update_order_status(uuid,text),public.update_shopee_deadline(uuid,date),public.get_upcoming_queue_density(date,integer) to service_role;`;

try {
  if (!pgBin) throw new Error('KMO_PG_BIN is required and must point to the PostgreSQL executable directory.');
  if (!defs) throw new Error('KMO_PROD_DEFS is required and must point to the SQL fixture file.');
  writeFileSync(join(here,'RESULT.md'),'# KMO order queue PostgreSQL results\n\nTest run in progress.\n');
  writeFileSync(join(here,'MUTATION.md'),'# Mutation checks\n\nTest run in progress.\n');
  mkdirSync(socket, { recursive: true });
  run(exe('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  run(exe('pg_ctl'), ['-D', data, '-o', `-p ${port} -h 127.0.0.1 -k "${socket}"`, '-l', join(data, 'server.log'), 'start'], { stdio: 'ignore' });
  psql(fixture);
  psql(extractDefs());
  psql(prodAclSetupSql);
  check('fixture starts with the documented live ACL matrix',prodAclCheck);
  const posixMigrationPath=migration.replaceAll('\\','/');
  const pathRead=fileSql(posixMigrationPath)===fileSql(migration);
  psql(fileSql(posixMigrationPath).replaceAll('\n','\r\n')); psql(fileSql(migration));
  record('migration applies twice', true);
  check('migration leaves the documented live ACL matrix',prodAclCheck);
  const scheduleSnapshotBefore=publicCatalogSnapshot();
  const guardedSchedule=psqlLoose(fileSql(resolve(root,'supabase/schedule_rpc.sql')));
  const scheduleSnapshotAfter=publicCatalogSnapshot();
  record('schedule_rpc.sql aborts atomically when T3 is present',/retired|replaced by migration 20261202150000_kmo_order_queue_central/i.test(guardedSchedule.stderr) && scheduleSnapshotBefore===scheduleSnapshotAfter,
    scheduleSnapshotBefore===scheduleSnapshotAfter?'public function definitions and ACLs unchanged after guard failure':'public function catalog changed');
  check('deadline RPC is service-role only',"has_function_privilege('service_role','public.kmo_shopee_set_deadline(uuid,date,text)','execute') and not has_function_privilege('anon','public.kmo_shopee_set_deadline(uuid,date,text)','execute') and not has_function_privilege('authenticated','public.kmo_shopee_set_deadline(uuid,date,text)','execute') and not exists(select 1 from aclexplode((select proacl from pg_proc where oid='public.kmo_shopee_set_deadline(uuid,date,text)'::regprocedure)) a where a.grantee=0 and a.privilege_type='EXECUTE')");
  check('deadline RPC takes schedule lock before reading or mutating orders',`(select position('perform pg_advisory_xact_lock(hashtext(''kmo_production_schedule''))' in prosrc)<position('select * into o from public.orders' in prosrc) from pg_proc where oid='public.kmo_shopee_set_deadline(uuid,date,text)'::regprocedure)`);
  clean();
  record('deadline RPC raises when order is missing',psql(`select public.kmo_shopee_set_deadline('${id(800)}'::uuid,'2026-12-07',null)`,true).status!==0);
  clean(); const notShop=order(801,['แคชบาร์']);
  record('deadline RPC raises for non-Shopee order',psql(`select public.kmo_shopee_set_deadline(${q(notShop)}::uuid,'2026-12-07',null)`,true).status!==0);
  clean(); const closedShop=order(802,['แคชบาร์'],{channel:'Shopee',priority:'shopee',status:'cancelled'});
  record('deadline RPC raises for closed order',psql(`select public.kmo_shopee_set_deadline(${q(closedShop)}::uuid,'2026-12-07',null)`,true).status!==0);
  clean(); const nullDate=order(803,['แคชบาร์'],{channel:'Shopee',priority:'shopee'});
  record('deadline RPC raises for null date',psql(`select public.kmo_shopee_set_deadline(${q(nullDate)}::uuid,null,null)`,true).status!==0);
  clean(); const pastDate=order(804,['แคชบาร์'],{channel:'Shopee',priority:'shopee'});
  record('deadline RPC raises for past date',psql(`select public.kmo_shopee_set_deadline(${q(pastDate)}::uuid,'2026-12-06',null)`,true).status!==0);
  clean(); const todayShop=order(805,['แร็ค'],{channel:'Shopee',priority:'shopee'});
  const todayResult=JSON.parse(psql(`select public.kmo_shopee_set_deadline(${q(todayShop)}::uuid,'2026-12-07','operator')`).stdout);
  check('deadline RPC accepts today and returns required fields',`(${q(JSON.stringify(Object.keys(todayResult).sort()))}::jsonb @> '["id","order_id","shopee_deadline","due_date","start_date","ready_date","work_days","warnings"]'::jsonb) and (select shopee_deadline='2026-12-07' and due_date='2026-12-07' from orders where id=${q(todayShop)}::uuid)`);
  check('deadline RPC records staff actor and source',`exists(select 1 from kmo_order_audit where order_id=${q(todayShop)}::uuid and field='shopee_deadline' and actor='operator' and source='staff')`);
  check('deadline RPC returns string warning array',`jsonb_typeof(${q(JSON.stringify(todayResult.warnings))}::jsonb)='array' and not exists(select 1 from jsonb_array_elements(${q(JSON.stringify(todayResult.warnings))}::jsonb) x where jsonb_typeof(x)<>'string')`);
  clean(); const holidayShop=order(806,['แร็ค'],{channel:'Shopee',priority:'shopee'}); psql("insert into holidays(date) values('2026-12-10')");
  check('deadline RPC accepts holiday target date',`(public.kmo_shopee_set_deadline(${q(holidayShop)}::uuid,'2026-12-10',null)->>'shopee_deadline')::date='2026-12-10'`); psql('truncate holidays restart identity');
  clean(); const wrapShop=order(807,['แร็ค'],{channel:'Shopee',priority:'shopee'});
  const wrapped=JSON.parse(psql(`select public.update_shopee_deadline(${q(wrapShop)}::uuid,'2026-12-15')`).stdout);
  check('legacy deadline RPC is a wrapper with identical response fields',`(public.update_shopee_deadline(${q(wrapShop)}::uuid,'2026-12-15') ?& array['id','order_id','shopee_deadline','due_date','start_date','ready_date','work_days','warnings']) and (public.kmo_shopee_set_deadline(${q(wrapShop)}::uuid,'2026-12-15',null)=public.update_shopee_deadline(${q(wrapShop)}::uuid,'2026-12-15'))`);
  record('legacy wrapper returns JSON object',wrapped && Array.isArray(wrapped.warnings));
  clean(); const frozenLate=order(808,['แร็ค'],{channel:'Shopee',priority:'shopee',status:'in_progress'}); alloc(frozenLate,'2026-12-04',0.5,'shopee'); alloc(frozenLate,'2026-12-08',0.5,'shopee');
  const frozenLateResult=JSON.parse(psql(`select public.kmo_shopee_set_deadline(${q(frozenLate)}::uuid,'2026-12-10',null)`).stdout);
  check('frozen Shopee stays allocated and calculates late readiness from all allocation dates',`(select count(*)=2 and max(work_date)='2026-12-08' from production_allocations where order_id=${q(frozenLate)}::uuid) and (select ready_date is null from orders where id=${q(frozenLate)}::uuid) and ${q(frozenLateResult.ready_date)}::date='2026-12-11' and exists(select 1 from kmo_queue_events where order_id=${q(frozenLate)}::uuid and kind='shopee_late' and resolved_at is null and detail->>'deadline'='2026-12-10')`);
  clean(); const frozenOnTime=order(809,['แร็ค'],{channel:'Shopee',priority:'shopee',status:'in_progress'}); alloc(frozenOnTime,'2026-12-04',0.5,'shopee'); alloc(frozenOnTime,'2026-12-08',0.5,'shopee');
  const frozenOnTimeResult=JSON.parse(psql(`select public.kmo_shopee_set_deadline(${q(frozenOnTime)}::uuid,'2026-12-15',null)`).stdout);
  check('frozen Shopee on-time date resolves late warning and does not move allocation',`(select count(*)=2 from production_allocations where order_id=${q(frozenOnTime)}::uuid) and ${q(frozenOnTimeResult.ready_date)}::date='2026-12-11' and not exists(select 1 from kmo_queue_events where order_id=${q(frozenOnTime)}::uuid and kind='shopee_late' and resolved_at is null)`);
  clean(); const frozenPastOnly=order(938,['แร็ค'],{channel:'Shopee',priority:'shopee',status:'in_progress'}); alloc(frozenPastOnly,'2026-12-04',0.5,'shopee'); psql("insert into holidays(date) values('2026-12-05'),('2026-12-06'),('2026-12-07')");
  const frozenPastOnlyResult=JSON.parse(psql(`select public.kmo_shopee_set_deadline(${q(frozenPastOnly)}::uuid,'2026-12-07',null)`).stdout);
  check('frozen Shopee with only a past allocation reports late from its historical readiness',`(select count(*)=1 and max(work_date)='2026-12-04' and bool_and(work_date<=public.kmo_today()) from production_allocations where order_id=${q(frozenPastOnly)}::uuid) and ${q(frozenPastOnlyResult.ready_date)}::date='2026-12-11' and exists(select 1 from kmo_queue_events where order_id=${q(frozenPastOnly)}::uuid and kind='shopee_late' and resolved_at is null and detail->>'deadline'='2026-12-07')`,JSON.stringify(frozenPastOnlyResult)); psql('truncate holidays restart identity');
  clean(); const readyShop=order(810,['แร็ค'],{channel:'Shopee',priority:'shopee',ready_stock:true});
  const readyResult=JSON.parse(psql(`select public.kmo_shopee_set_deadline(${q(readyShop)}::uuid,'2026-12-15',null)`).stdout);
  check('ready-stock Shopee readiness is today and work days exclude today',`${q(readyResult.ready_date)}::date='2026-12-07' and jsonb_array_length(${q(JSON.stringify(readyResult.work_days))}::jsonb)=0`);
  clean(); const noteOrder=JSON.parse(psql(`select public.kmo_order_submit('{"items":["แร็ค"],"note":"  ติดตั้งพิเศษ  "}','Line')`).stdout);
  check('order note is trimmed and does not add product units',`(select note='ติดตั้งพิเศษ' and unit=0.5 and items=array['แร็ค']::text[] from orders where id=${q(noteOrder.id)}::uuid)`);
  clean(); const blankNote=JSON.parse(psql(`select public.kmo_order_submit('{"items":["แร็ค"],"note":"   "}','Line')`).stdout);
  check('blank note is stored as null without changing units',`(select note is null and unit=0.5 from orders where id=${q(blankNote.id)}::uuid)`);
  record('POSIX-style separators and CRLF source are portable',pathRead,'same migration read through slash path; first application used CRLF input');
  const allUnits = psql(`select public.kmo_queue_units_from_items(array['แคชบาร์','แร็คท้าย','บาร์เสริม','ค้ำท้าย'])`).stdout;
  record('item weights sum to 2.0', JSON.parse(allUnits).units === 2, allUnits);
  check('most conservative keyword wins (rack + extra bar = 0.5)', `(public.kmo_queue_units_from_items(array['แร็คพร้อมบาร์เสริม'])->>'units')::numeric=0.5`);
  check('unknown and empty item labels use 0.5', `(public.kmo_queue_units_from_items(array['ของแปลก'])->>'units')::numeric=0.5 and jsonb_array_length(public.kmo_queue_units_from_items(array[]::text[])->'unknown_items')=1`);
  check('Tuesday excluded and holiday excluded', `not public.kmo_queue_is_workday('2026-12-08') and public.kmo_queue_is_workday('2026-12-09')`);
  psql(`insert into holidays(date) values('2026-12-10')`);
  check('holiday skipped by workday add', `public.kmo_queue_workday_add('2026-12-09',1)='2026-12-11'`);
  psql('truncate holidays restart identity');
  check('Wednesday production has Saturday ready date', `public.kmo_queue_workday_add('2026-12-09',3)='2026-12-12'`);

  clean();
  const one = order(1,['แร็ค','บาร์เสริม','ค้ำท้าย']); psql(`select public.kmo_order_replan()`);
  check('exact-cap mixed job is allocated one day', `(select count(*)=1 and max(units)=1 from production_allocations where order_id=${q(one)}::uuid)`);
  check('ready date is third workday after final production day', `(select ready_date=public.kmo_queue_workday_add(max(work_date),3) and production_days=1 from orders o join production_allocations a on a.order_id=o.id where o.id=${q(one)}::uuid group by o.id)`);
  clean();
  const split = order(2,['แคชบาร์','บาร์เสริม']); psql(`select public.kmo_order_replan()`);
  check('1.25 units split one plus one quarter across two days', `(select count(*)=2 and max(day_units)=1 and min(day_units)=0.25 and sum(day_units)=1.25 from (select sum(units) day_units from production_allocations where order_id=${q(split)}::uuid group by work_date) x)`);
  check('all future allocations stay at or under 1.0',`not exists(select 1 from (select work_date,sum(units) total from production_allocations where work_date>public.kmo_today() group by work_date) x where total>1)`);
  check('no Tuesday or holiday allocation', `not exists(select 1 from production_allocations where extract(isodow from work_date)=2)`);
  clean(); psql(`insert into holidays(date) values('2026-12-09')`); const across=order(3,['แคชบาร์']); psql('select public.kmo_order_replan()');
  check('production skips configured holiday', `not exists(select 1 from production_allocations where work_date='2026-12-09') and exists(select 1 from production_allocations where order_id=${q(across)}::uuid and work_date>'2026-12-09')`); psql('truncate holidays restart identity');

  clean();
  const customer1=order(10,['แคชบาร์'],{created:'2026-12-01 10:00:00+07'}); const customer2=order(11,['แคชบาร์'],{created:'2026-12-01 11:00:00+07'});
  psql('select public.kmo_order_replan()');
  check('new customer order does not emit a due-shift warning', `not exists(select 1 from kmo_queue_events where order_id=${q(customer1)}::uuid and kind='due_shifted' and resolved_at is null)`);
  const day1=psql(`select min(work_date) from production_allocations where order_id=${q(customer1)}::uuid`).stdout;
  const day2=psql(`select min(work_date) from production_allocations where order_id=${q(customer2)}::uuid`).stdout;
  record('customer orders are FIFO',day1<day2,`${day1} then ${day2}`);
  const position=day2;
  const deadlineForPosition=psql(`select public.kmo_queue_workday_add(${q(position)}::date,3)`).stdout;
  const untouchedDay=day1;
  const sh=order(12,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:deadlineForPosition}); psql('select public.kmo_order_replan()');
  check('Shopee receives capacity before customer', `(select source='shopee' from production_allocations where order_id=${q(sh)}::uuid and work_date=${q(position)}::date) and (select min(work_date)>${q(position)}::date from production_allocations where order_id=${q(customer2)}::uuid)`);
  check('customer outside Shopee collision keeps its position',`(select min(work_date)=${q(untouchedDay)}::date from production_allocations where order_id=${q(customer1)}::uuid)`);
  check('customer due date tracks ready date and due shift event exists', `exists(select 1 from orders where id=${q(customer2)}::uuid and due_date=ready_date) and exists(select 1 from kmo_queue_events where order_id=${q(customer2)}::uuid and kind='due_shifted')`);
  clean(); const shifted=order(136,['แคชบาร์'],{due:'2026-12-20'}); alloc(shifted,'2026-12-09',1); const shiftShopee=order(137,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-12'}); psql('select public.kmo_order_replan()');
  const activeShiftCount=psql(`select count(*) from kmo_queue_events where order_id=${q(shifted)}::uuid and kind='due_shifted' and resolved_at is null`).stdout;
  psql('select public.kmo_order_replan()');
  check('due-shift event remains active and unique across repeated replans',`(select count(*)=${activeShiftCount} and count(*)=1 from kmo_queue_events where order_id=${q(shifted)}::uuid and kind='due_shifted' and resolved_at is null) and exists(select 1 from production_allocations where order_id=${q(shiftShopee)}::uuid)`);
  check('Shopee placement does not exceed cap', `not exists(select 1 from (select work_date,sum(units) u from production_allocations group by work_date) x where u>1)`);
  clean(); const missing=order(13,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:null}); psql('update orders set due_date=\'2026-12-03\' where id='+q(missing)+'::uuid'); psql('select public.kmo_order_replan()');
  check('missing Shopee deadline never uses due_date and warns', `exists(select 1 from kmo_queue_events where order_id=${q(missing)}::uuid and kind='shopee_missing_deadline') and (select ready_date>=public.kmo_queue_workday_add(public.kmo_today(),3) and due_date='2026-12-03' from orders where id=${q(missing)}::uuid)`);
  clean(); const missingNull=order(131,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:null}); psql('select public.kmo_order_replan()');
  check('Shopee without deadline leaves due date null', `(select due_date is null from orders where id=${q(missingNull)}::uuid)`);
  clean(); const tuesdayDeadline=order(132,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-15'}); psql('select public.kmo_order_replan()');
  check('Tuesday Shopee deadline uses latest on-time production day', `(select start_date='2026-12-11' and ready_date='2026-12-14' from orders where id=${q(tuesdayDeadline)}::uuid) and not exists(select 1 from kmo_queue_events where order_id=${q(tuesdayDeadline)}::uuid and kind='shopee_late' and resolved_at is null)`);
  clean(); psql("insert into holidays(date) values('2026-12-13')"); const holidayDeadline=order(133,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-13'}); psql('select public.kmo_order_replan()');
  check('holiday Shopee deadline uses latest on-time production day', `(select start_date='2026-12-09' and ready_date='2026-12-12' from orders where id=${q(holidayDeadline)}::uuid) and not exists(select 1 from kmo_queue_events where order_id=${q(holidayDeadline)}::uuid and kind='shopee_late' and resolved_at is null)`);
  clean(); const late=order(134,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-08'}); psql('select public.kmo_order_replan()');
  check('Shopee deadline missed at best placement emits late warning', `exists(select 1 from kmo_queue_events where order_id=${q(late)}::uuid and kind='shopee_late' and resolved_at is null) and (select ready_date>'2026-12-08' from orders where id=${q(late)}::uuid)`);
  clean(); psql("update kmo_queue_config set config_value='2'::jsonb where config_key='post_work_days'"); const configuredLead=order(135,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-15'}); psql('select public.kmo_order_replan()');
  check('Shopee lead time follows queue configuration', `(select start_date='2026-12-10' and ready_date='2026-12-14' from orders where id=${q(configuredLead)}::uuid)`); psql("update kmo_queue_config set config_value='1'::jsonb where config_key='post_work_days'");
  clean(); const fixedPos=order(14,['แคชบาร์','บาร์เสริม']); alloc(fixedPos,'2026-12-11',0.75); alloc(fixedPos,'2026-12-13',0.5); psql('select public.kmo_order_replan()');
  check('customer position is retained across a closed Tuesday gap',`exists(select 1 from production_allocations where order_id=${q(fixedPos)}::uuid and work_date='2026-12-11') and exists(select 1 from production_allocations where order_id=${q(fixedPos)}::uuid and work_date='2026-12-13') and not exists(select 1 from production_allocations where order_id=${q(fixedPos)}::uuid and extract(isodow from work_date)=2)`);
  clean(); const block=order(141,['แคชบาร์','บาร์เสริม']); alloc(block,'2026-12-09',1); alloc(block,'2026-12-10',0.25); const blockShopee=order(142,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-12'}); psql('select public.kmo_order_replan()');
  check('1.25-unit customer block moves beyond its old last day', `(select min(work_date)>'2026-12-10' and min(work_date)='2026-12-11' and sum(units)=1.25 and count(distinct work_date)=2 from production_allocations where order_id=${q(block)}::uuid) and exists(select 1 from production_allocations where order_id=${q(blockShopee)}::uuid and work_date='2026-12-09')`);
  clean(); const partialBlock=order(143,['แคชบาร์','บาร์เสริม']); const untouchedBlock=order(144,['แร็ค','บาร์เสริม']); alloc(partialBlock,'2026-12-09',1); alloc(partialBlock,'2026-12-10',0.25); alloc(untouchedBlock,'2026-12-10',0.75); const partialShopee=order(145,['แร็ค'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-12'}); psql('select public.kmo_order_replan()');
  check('partial Shopee collision moves the whole customer block and retains unrelated block', `exists(select 1 from production_allocations where order_id=${q(partialShopee)}::uuid and work_date='2026-12-09' and units=0.5) and (select count(*)=2 and bool_and((work_date='2026-12-11' and units=1) or (work_date='2026-12-12' and units=0.25)) from production_allocations where order_id=${q(partialBlock)}::uuid) and exists(select 1 from production_allocations where order_id=${q(untouchedBlock)}::uuid and work_date='2026-12-10' and units=0.75) and (select count(*)=1 from production_allocations where order_id=${q(untouchedBlock)}::uuid)`);
  clean(); const holidayKeep=order(15,['แคชบาร์']); psql("insert into holidays(date) values('2026-12-11')"); alloc(holidayKeep,'2026-12-11',1); psql('select public.kmo_order_replan()');
  check('customer does not retain a holiday allocation',`not exists(select 1 from production_allocations where order_id=${q(holidayKeep)}::uuid and work_date='2026-12-11')`); psql('truncate holidays restart identity');

  clean(); const frozen=order(20,['แคชบาร์'],{status:'pending'}); alloc(frozen,'2026-12-07',1); alloc(frozen,'2026-12-09',1); psql('select public.kmo_order_replan()');
  check('same order with allocation today is frozen', `exists(select 1 from production_allocations where order_id=${q(frozen)}::uuid and work_date='2026-12-09') and (select ready_date is null from orders where id=${q(frozen)}::uuid)`);
  clean(); const completed=order(21,['แคชบาร์'],{status:'completed'}); alloc(completed,'2026-12-09',1); const canceled=order(23,['แคชบาร์'],{status:'canceled'}); alloc(canceled,'2026-12-10',1); const cancelled=order(24,['แคชบาร์'],{status:'cancelled'}); alloc(cancelled,'2026-12-11',1); const done=order(25,['แคชบาร์'],{status:'done'}); alloc(done,'2026-12-12',1); psql('select public.kmo_order_replan()');
  check('all four completed/canceled statuses release future allocation', `not exists(select 1 from production_allocations where order_id in (${q(completed)},${q(canceled)},${q(cancelled)},${q(done)}))`);
  clean(); const ip=order(22,['แคชบาร์'],{status:'in_progress'}); alloc(ip,'2026-12-09',1); const ipEmpty=order(26,['แคชบาร์'],{status:'in_progress'}); psql('select public.kmo_order_replan()');
  check('in progress allocation stays fixed and missing allocation stays unplaced', `exists(select 1 from production_allocations where order_id=${q(ip)}::uuid and work_date='2026-12-09') and not exists(select 1 from production_allocations where order_id=${q(ipEmpty)}::uuid)`);

  clean();
  const submitOutput=psql(`set role anon; select set_config('request.jwt.claims','{"role":"anon"}',false); select public.create_customer_order('{"items":["แคชบาร์"],"channel":"Line","priority":"shopee","status":"done","ready_stock":true,"actor":"forged","source":"forged-source"}')`).stdout;
  const submitted=JSON.parse(submitOutput.split(/\r?\n/).at(-1));
  check('customer wrapper returns legacy JSON keys', `${q(JSON.stringify(Object.keys(submitted).sort()))}='["due_date","id","order_id","start_date"]'`);
  check('customer wrapper created queued normal order; actor spoof rejected', `(select channel='Line' and priority='normal' and status='pending' and not ready_stock from orders where id=${q(submitted.id)}::uuid) and exists(select 1 from kmo_order_audit where order_id=${q(submitted.id)}::uuid and actor<>'forged')`);
  check('customer wrapper creates allocation through central path', `exists(select 1 from production_allocations where order_id=${q(submitted.id)}::uuid)`);
  const sho=JSON.parse(psql(`set role anon; select set_config('request.jwt.claims','{"role":"anon"}',false); select public.create_shopee_order('{"items":["แคชบาร์"],"shopee_order_id":"FIXTURE-1","ready_stock":true,"actor":"spoofed"}')`).stdout.split(/\r?\n/).at(-1));
  check('Shopee wrapper returns legacy keys, ignores ready flag, and sets literal channel and priority', `${q(JSON.stringify(Object.keys(sho).sort()))}='["due_date","id","order_id","shopee_deadline","start_date"]' and (select channel='Shopee' and priority='shopee' and not ready_stock from orders where id=${q(sho.id)}::uuid) and exists(select 1 from kmo_queue_events where order_id=${q(sho.id)}::uuid and kind='shopee_missing_deadline')`);
  const counts=psql(`select count(*) from production_allocations`).stdout; psql('select public.kmo_order_replan()');
  check('replan is idempotent', `select count(*)=${counts} from production_allocations`);
  check('audit ignores updates with no field change', `not exists(select 1 from kmo_order_audit where order_id=${q(submitted.id)}::uuid and field='status' and old_value=new_value)`);
  psql(`set role limited_writer; select set_config('request.jwt.claims','{"role":"limited_writer"}',false); update orders set status='in_progress' where id=${q(submitted.id)}::uuid`);
  check('definer audit trigger writes for orders updater without audit grant',`exists(select 1 from kmo_order_audit where order_id=${q(submitted.id)}::uuid and field='status' and old_value='pending' and new_value='in_progress' and actor like '%limited_writer%')`,psql(`select coalesce(json_agg(row_to_json(a)),'[]') from kmo_order_audit a where order_id=${q(submitted.id)}::uuid`).stdout);
  check('events and audit RLS grants are restricted', `not has_table_privilege('anon','kmo_queue_events','select') and not has_table_privilege('authenticated','kmo_order_audit','select') and has_table_privilege('service_role','kmo_queue_config','select')`);
  check('internal RPC grants are service-role only and public intake remains available', `has_function_privilege('service_role','public.kmo_order_replan()','execute') and not has_function_privilege('anon','public.kmo_order_replan()','execute') and not has_function_privilege('anon','public.kmo_order_submit(jsonb,text)','execute') and not has_function_privilege('authenticated','public.kmo_queue_book_pickup(uuid,date)','execute') and not has_function_privilege('anon','public.kmo_queue_ready_date(date)','execute') and has_function_privilege('anon','public.create_customer_order(jsonb)','execute') and has_function_privilege('anon','public.create_shopee_order(jsonb)','execute') and not has_function_privilege('anon','public.rebuild_production_schedule()','execute') and not has_function_privilege('anon','public.update_order_status(uuid,text)','execute')`);
  for (const role of ['anon','authenticated']) {
    const denied=psql(`set role ${role}; select public.kmo_order_replan()`,true);
    record(`${role} cannot invoke replan`,denied.status!==0);
    const directAllocation=psql(`set role ${role}; insert into production_allocations(order_id,work_date,units,source) values('${submitted.id}','2026-12-20',0.25,'customer')`,true);
    const directEvent=psql(`set role ${role}; insert into kmo_queue_events(order_id,kind,detail) values('${submitted.id}','item_units_unset','{}')`,true);
    const directConfig=psql(`set role ${role}; update kmo_queue_config set config_value='2' where config_key='capacity'`,true);
    record(`${role} cannot write allocation or queue internals`,directAllocation.status!==0 && directEvent.status!==0 && directConfig.status!==0);
  }

  clean();
  const pick=order(30,['แคชบาร์'],{delivery:'pickup'}); psql('select public.kmo_order_replan()');
  const ready=psql(`select ready_date from orders where id=${q(pick)}::uuid`).stdout;
  check('pickup options start on or after ready date',`(select min(pickup_date)>=${q(ready)}::date from kmo_queue_pickup_options(${q(pick)}::uuid,null,10))`);
  const deniedDate=psql(`select public.kmo_queue_book_pickup(${q(pick)}::uuid,public.kmo_today())`,true);
  record('pickup before ready is rejected',deniedDate.status!==0);
  clean();
  for (let i=31;i<=33;i++) psql(`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock) values (${q(id(i))}::uuid,${q('P'+i)},'Line','pending',array['แคชบาร์'],'pickup',true)`);
  for (let i=31;i<=32;i++) psql(`insert into kmo_queue_pickups(order_id,pickup_date) values(${q(id(i))}::uuid,'2026-12-09')`);
  const third=psql(`select public.kmo_queue_book_pickup(${q(id(33))}::uuid,'2026-12-09')`,true);
  record('third pickup customer per day rejected',third.status!==0);
  check('Tuesday and holiday are omitted from pickup choices',`not exists(select 1 from kmo_queue_pickup_options('${id(33)}','2026-12-07',10) where extract(isodow from pickup_date)=2)`);
  psql("insert into holidays(date) values('2026-12-10')");
  check('holiday is omitted from pickup choices',`not exists(select 1 from kmo_queue_pickup_options('${id(33)}','2026-12-10',1) where pickup_date='2026-12-10')`); psql('truncate holidays restart identity');

  clean(); const rs=order(40,['แคชบาร์'],{ready_stock:true}); const before=psql(`select coalesce(sum(units),0) from production_allocations where work_date='2026-12-09'`).stdout; psql('select public.kmo_order_replan()');
  check('ready stock has no allocation and ready today',`not exists(select 1 from production_allocations where order_id=${q(rs)}::uuid) and (select ready_date=public.kmo_today() and due_date=public.kmo_today() and production_days=0 and start_date is null from orders where id=${q(rs)}::uuid) and (select coalesce(sum(units),0)=${before} from production_allocations where work_date='2026-12-09')`);
  const marked=order(41,['แคชบาร์'],{created:'2026-12-01 10:00:00+07'}); const peer=order(44,['แคชบาร์'],{created:'2026-12-01 11:00:00+07'}); psql('select public.kmo_order_replan()'); const peerDay=psql(`select min(work_date) from production_allocations where order_id=${q(peer)}::uuid`).stdout;
  psql(`select public.kmo_order_mark_ready_stock(${q(marked)}::uuid,'Staff')`);
  check('mark-ready releases future load and does not advance other customer',`not exists(select 1 from production_allocations where order_id=${q(marked)}::uuid) and (select min(work_date)=${q(peerDay)}::date from production_allocations where order_id=${q(peer)}::uuid)`);
  psql(`select public.kmo_order_mark_ready_stock(${q(marked)}::uuid,'Staff')`);
  check('mark-ready is idempotent',`(select ready_stock from orders where id=${q(marked)}::uuid) and (select count(*)=1 from kmo_order_audit where order_id=${q(marked)}::uuid and field='ready_stock')`);
  const forbidden=psql(`set role anon; select public.kmo_order_mark_ready_stock(${q(marked)}::uuid,null)`,true);
  record('anon cannot mark ready stock',forbidden.status!==0);
  clean(); const ipFuture=order(42,['แคชบาร์'],{status:'in_progress'}); alloc(ipFuture,'2026-12-09',1);
  const ipReject=psql(`select public.kmo_order_mark_ready_stock(${q(ipFuture)}::uuid,null)`,true);
  record('in-progress future-only allocation cannot be marked ready',ipReject.status!==0);
  const started=order(47,['แคชบาร์']); alloc(started,'2026-12-07',1);
  const startedReject=psql(`select public.kmo_order_mark_ready_stock(${q(started)}::uuid,null)`,true);
  record('order with allocation today cannot be marked ready',startedReject.status!==0);

  clean(); const fullDay=order(45,['แคชบาร์'],{status:'in_progress'}); alloc(fullDay,'2026-12-09',1); psql(`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock) values('${id(46)}','T-46','Line','pending',array['แคชบาร์'],'pickup',true)`);
  check('ready-stock pickup remains available when mechanic load is full',`exists(select 1 from kmo_queue_pickup_options('${id(46)}','2026-12-09',1) where pickup_date='2026-12-09')`);
  const readyPickup=psql(`select public.kmo_queue_book_pickup('${id(46)}'::uuid,'2026-12-09')`);
  record('ready-stock pickup can book fully-loaded workday',readyPickup.status===0);
  clean(); const normalPickup=order(461,['แคชบาร์'],{delivery:'pickup'}); const mechanicFull=order(462,['แคชบาร์'],{status:'in_progress'}); alloc(mechanicFull,'2026-12-12',1); psql('select public.kmo_order_replan()');
  const normalPickupOptions=psql(`select 1 from public.kmo_queue_pickup_options(${q(normalPickup)}::uuid,'2026-12-12',1) where pickup_date='2026-12-12'`).stdout;
  const normalPickupDenied=psql(`select public.kmo_queue_book_pickup(${q(normalPickup)}::uuid,'2026-12-12')`,true);
  record('normal pickup is unavailable on a fully loaded production day',normalPickupOptions==='' && normalPickupDenied.status!==0);
  clean(); const stockedPickup=order(463,['แคชบาร์'],{delivery:'pickup',ready_stock:true}); psql('select public.kmo_order_replan()'); psql(`insert into kmo_queue_pickups(order_id,pickup_date) values(${q(stockedPickup)}::uuid,'2026-12-09')`); const fullOther=order(464,['แคชบาร์'],{status:'in_progress'}); alloc(fullOther,'2026-12-09',1); psql('select public.kmo_order_replan()');
  check('ready-stock reservation does not create a capacity conflict',`not exists(select 1 from kmo_queue_events where order_id=${q(stockedPickup)}::uuid and kind='pickup_conflict' and resolved_at is null)`);
  clean(); const frozenPickup=order(465,['แคชบาร์'],{status:'in_progress',delivery:'pickup'}); alloc(frozenPickup,'2026-12-09',1); psql(`insert into kmo_queue_pickups(order_id,pickup_date) values(${q(frozenPickup)}::uuid,'2026-12-10')`); psql('select public.kmo_order_replan()');
  check('frozen pickup conflict uses effective ready date',`(select ready_date is null from orders where id=${q(frozenPickup)}::uuid) and exists(select 1 from kmo_queue_events where order_id=${q(frozenPickup)}::uuid and kind='pickup_conflict' and resolved_at is null)`);
  const frozenConflictCount=psql(`select count(*) from kmo_queue_events where order_id=${q(frozenPickup)}::uuid and kind='pickup_conflict' and resolved_at is null`).stdout; psql('select public.kmo_order_replan()');
  check('replan does not duplicate active pickup conflicts',`(select count(*)=${frozenConflictCount} and count(*)=1 from kmo_queue_events where order_id=${q(frozenPickup)}::uuid and kind='pickup_conflict' and resolved_at is null)`);
  clean(); const closedPickup=order(466,['แคชบาร์'],{status:'done',delivery:'pickup',ready_stock:true});
  const closedPickupDenied=psql(`select public.kmo_queue_book_pickup(${q(closedPickup)}::uuid,'2026-12-09')`,true);
  record('closed order cannot book pickup',closedPickupDenied.status!==0);
  clean(); const conflictCustomer=order(48,['แคชบาร์'],{delivery:'pickup'}); psql('select public.kmo_order_replan()');
  const originalReady=psql(`select ready_date from orders where id=${q(conflictCustomer)}::uuid`).stdout;
  psql(`insert into kmo_queue_pickups(order_id,pickup_date) values(${q(conflictCustomer)}::uuid,${q(originalReady)}::date)`);
  const conflictShopee=order(49,['แคชบาร์'],{channel:'Shopee',priority:'shopee',deadline:'2026-12-12'}); psql('select public.kmo_order_replan()');
  check('queue move past reserved pickup day creates conflict without deleting appointment',`exists(select 1 from kmo_queue_pickups where order_id=${q(conflictCustomer)}::uuid and pickup_date=${q(originalReady)}::date) and exists(select 1 from kmo_queue_events where order_id=${q(conflictCustomer)}::uuid and kind='pickup_conflict' and resolved_at is null)`);
  clean();
  const early=JSON.parse(psql(`select public.kmo_order_submit('{"items":["ชื่อไม่รู้จัก"],"requested_due":"2026-12-08","delivery_type":"pickup"}','Line')`).stdout);
  check('unknown items warn and use 0.5 units; early request creates event',`(select unit=0.5 from orders where id=${q(early.id)}::uuid) and exists(select 1 from kmo_queue_events where order_id=${q(early.id)}::uuid and kind='item_units_unset') and exists(select 1 from kmo_queue_events where order_id=${q(early.id)}::uuid and kind='due_before_ready')`);
  psql(`select public.kmo_order_replan()`);
  check('due-before-ready warning persists while request is still early',`exists(select 1 from kmo_queue_events where order_id=${q(early.id)}::uuid and kind='due_before_ready' and resolved_at is null)`);
  psql(`update orders set status='done' where id=${q(early.id)}::uuid; select public.kmo_order_replan()`);
  check('closing an order resolves its due warnings',`not exists(select 1 from kmo_queue_events where order_id=${q(early.id)}::uuid and kind in ('due_shifted','due_before_ready') and resolved_at is null)`);
  const earlyCleared=JSON.parse(psql(`select public.kmo_order_submit('{"items":["ชื่อไม่รู้จัก"],"requested_due":"2026-12-08"}','Line')`).stdout);
  psql(`update kmo_queue_events e set detail=jsonb_set(e.detail,'{requested_due}',to_jsonb((select o.ready_date from orders o where o.id=e.order_id)),false) where e.order_id=${q(earlyCleared.id)}::uuid and e.kind='due_before_ready'; select public.kmo_order_replan()`);
  check('due-before-ready resolves when requested date reaches readiness',`exists(select 1 from kmo_queue_events where order_id=${q(earlyCleared.id)}::uuid and kind='due_before_ready' and resolved_at is not null)`);
  clean(); const serviceReady=JSON.parse(psql(`select public.kmo_order_submit('{"items":["แคชบาร์"],"ready_stock":true,"channel":"Assistant","actor":"staff","source":"assistant"}','Line')`).stdout);
  check('service submit accepts ready stock and returns same-day readiness',`(select ready_stock and ready_date=public.kmo_today() and due_date=public.kmo_today() and production_days=0 from orders where id=${q(serviceReady.id)}::uuid) and not exists(select 1 from production_allocations where order_id=${q(serviceReady.id)}::uuid)`);

  clean(); const access=order(50,['แคชบาร์'],{delivery:'pickup'}); psql('select public.kmo_order_replan()');
  psql(`update orders set delivery_type='delivery' where id=${q(access)}::uuid`);
  const noPickup=psql(`select * from public.kmo_queue_pickup_options(${q(access)}::uuid,null,5)`).stdout;
  record('non-pickup order gets no options',noPickup==='');
  const auditRole=psql(`select count(*) from kmo_order_audit where order_id=${q(access)}::uuid and field='delivery_type'`).stdout;
  record('audit trigger records changed delivery type',Number(auditRole)>0,auditRole);

  // Production-like schedule dry-run: only synthetic IDs and labels are used.
  clean();
  const base=[['ac1f',60,'in_progress',['2026-11-18','2026-11-19','2026-11-20']],['4b07',61,'pending',['2026-11-27','2026-11-28','2026-11-29','2026-11-30','2026-12-01','2026-12-02']],['1f29',62,'pending',['2026-12-02','2026-12-03']]];
  for (const [tag,n,status,dates] of base) { const u=order(n,[],{status,channel:'Line',unit:1}); psql(`update orders set order_id='FIX-${tag}' where id=${q(u)}::uuid`); for(const day of dates)alloc(u,day,1); }
  const shopees=[['2026-12-03','2026-12-03'],['2026-12-05','2026-12-05'],[null,'2026-12-03'],[null,'2026-12-04']];
  const ids=[];
  for (let i=0;i<4;i++) { const uuid=id(i+1); ids.push(uuid); psql(`insert into orders(id,order_id,customer_name,channel,status,priority,items,unit,created_at,shopee_order_id,shopee_deadline,due_date) values(${q(uuid)}::uuid,${q('SYNTH-'+(i+1))},'Fixture','Shopee','pending','shopee',array['แคชบาร์'],'1',${q(i<2?'2026-11-27 10:00:00+07':'2026-12-02 10:00:00+07')}::timestamptz,${q('MOCK-SHP-'+(i+1))},${shopees[i][0]?q(shopees[i][0])+'::date':'null'},${q(shopees[i][1])}::date)`); }
  psql("create or replace function public.kmo_today() returns date language sql stable as $$ select date '2026-12-02' $$");
  const dry=psql('select public.kmo_order_replan()');
  const dryRows=ids.map((uuid,i)=>JSON.parse(psql(`select json_build_object('shopee_order_id',shopee_order_id,'work_days',(select json_agg(work_date order by work_date) from production_allocations where order_id=${q(uuid)}::uuid),'ready_date',ready_date,'warnings',(select json_agg(kind) from kmo_queue_events where order_id=${q(uuid)}::uuid and resolved_at is null)) from orders where id=${q(uuid)}::uuid`).stdout));
  const frozenLoad=psql("select coalesce(sum(units),0) from production_allocations where work_date='2026-12-02'").stdout;
  const health=psql('select public.get_schedule_health()').stdout;
  writeFileSync(join(here,'RESULT.md'),`# KMO order queue PostgreSQL results\n\nDry run uses synthetic order labels and dates only. Frozen fixture load on 2026-12-02 remains ${frozenLoad} units and is reported without changing it. Schedule health: \`${health}\`.\n\n| shopee_order_id | fixture deadline | work_days | ready_date | warnings |\n|---|---|---|---|---|\n${dryRows.map((r,i)=>`| ${r.shopee_order_id} | ${shopees[i][0]??'missing'} | ${(r.work_days??[]).join(', ')} | ${r.ready_date??'null'} | ${(r.warnings??[]).join(', ')||'none'} |`).join('\n')}\n\nReplan output: ${dry.stdout}\n`);
  record('synthetic production-like dry run completed',dry.status===0,JSON.stringify(dryRows));
  psql("create or replace function public.kmo_today() returns date language sql stable as $$ select date '2026-12-07' $$");

  // Mutation checks run against isolated copies; each mutant must fail its mapped invariant.
  const mutationPath=join(os.tmpdir(),`kmo-mutant-${process.pid}.sql`);
  const canonical=fileSql(migration);
  const mutants=[
    {label:'capacity 1.0 to 1.5',from:"('capacity', '1.0'::jsonb)",to:"('capacity', '1.5'::jsonb)",setup:'',test:"select (select (config_value#>>'{}')::numeric from kmo_queue_config where config_key='capacity')=1"},
    {label:'remove Tuesday closure',from:'extract(isodow from p_day)::integer = any(coalesce(public.kmo_closed_weekdays(), array[]::integer[]))',to:'false',setup:'',test:"select not public.kmo_queue_is_workday('2026-12-08')"},
    {label:'ignore holidays',from:'and not exists (select 1 from public.holidays h where h.date=p_day)',to:'and true',setup:"insert into holidays(date) values('2026-12-10');",test:"select not public.kmo_queue_is_workday('2026-12-10')"},
    {label:'ready date uses two workdays',from:"+ coalesce((select (config_value#>>'{}')::integer from public.kmo_queue_config where config_key='paint_days'),1)",to:'+ 0',setup:`insert into orders(id,order_id,channel,status,items) values('${id(901)}','M901','Line','pending',array['แคชบาร์']); select public.kmo_order_replan();`,test:`select (select ready_date=public.kmo_queue_workday_add(max(work_date),3) from orders o join production_allocations a on a.order_id=o.id where o.id='${id(901)}' group by o.id)`},
    {label:'Shopee deadline workday is not the latest feasible day',from:'if public.kmo_queue_is_workday(d) and public.kmo_queue_workday_add(d,lead_days)<=rec.shopee_deadline then',to:'if public.kmo_queue_is_workday(d) then',setup:`insert into orders(id,order_id,channel,priority,status,items,shopee_deadline) values('${id(902)}','M902','Shopee','shopee','pending',array['แคชบาร์'],'2026-12-15'); select public.kmo_order_replan();`,test:`select (select start_date='2026-12-11' and ready_date='2026-12-14' from orders where id='${id(902)}') and not exists(select 1 from kmo_queue_events where order_id='${id(902)}' and kind='shopee_late' and resolved_at is null)`},
    {label:'Shopee does not warn when best placement is late',from:'if ready is not null and ready>rec.shopee_deadline then',to:'if ready is null or ready<=rec.shopee_deadline then',setup:`insert into orders(id,order_id,channel,priority,status,items,shopee_deadline) values('${id(913)}','M913','Shopee','shopee','pending',array['แคชบาร์'],'2026-12-08'); select public.kmo_order_replan();`,test:`select exists(select 1 from kmo_queue_events where order_id='${id(913)}' and kind='shopee_late' and resolved_at is null)`},
    {label:'Shopee does not use configured lead time',from:"+ coalesce((select (config_value#>>'{}')::integer from public.kmo_queue_config where config_key='paint_days'),1) + 1 into lead_days;",to:'+ 3 into lead_days;',setup:`update kmo_queue_config set config_value='2'::jsonb where config_key='post_work_days'; insert into orders(id,order_id,channel,priority,status,items,shopee_deadline) values('${id(914)}','M914','Shopee','shopee','pending',array['แคชบาร์'],'2026-12-15'); select public.kmo_order_replan();`,test:`select (select start_date='2026-12-10' and ready_date='2026-12-14' from orders where id='${id(914)}')`},
    {label:'Shopee missing deadline writes due date',from:'update public.orders set unit=units,start_date=first_day,ready_date=ready,production_days=coalesce(prod_days,0)',to:'update public.orders set unit=units,start_date=first_day,ready_date=ready,production_days=coalesce(prod_days,0),due_date=case when due_date is null then ready else due_date end',setup:`insert into orders(id,order_id,channel,priority,status,items) values('${id(919)}','M919','Shopee','shopee','pending',array['แคชบาร์']); select public.kmo_order_replan();`,test:`select (select due_date is null from orders where id='${id(919)}')`},
    {label:'new order emits false due-shift event',from:'if old_due is not null and old_due is distinct from ready and ready is not null then',to:'if old_due is distinct from ready and ready is not null then',setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(903)}','M903','Line','pending','normal',array['แคชบาร์']); select public.kmo_order_replan();`,test:`select not exists(select 1 from kmo_queue_events where order_id='${id(903)}' and kind='due_shifted' and resolved_at is null)`},
    {label:'due-shift event is cleared on repeated replan',from:"perform set_config('kmo.source','replan',true);",to:"perform set_config('kmo.source','replan',true); update public.kmo_queue_events set resolved_at=now() where resolved_at is null and kind in ('due_shifted','due_before_ready');",setup:`insert into orders(id,order_id,channel,status,priority,items,due_date) values('${id(915)}','M915','Line','pending','normal',array['แคชบาร์'],'2026-12-20'); insert into orders(id,order_id,channel,priority,status,items,shopee_deadline) values('${id(916)}','M916','Shopee','shopee','pending',array['แคชบาร์'],'2026-12-12'); select public.kmo_order_replan(); select public.kmo_order_replan();`,test:`select exists(select 1 from kmo_queue_events where order_id='${id(915)}' and kind='due_shifted' and resolved_at is null)`},
    {label:'due-before-ready remains active while condition holds',from:"perform set_config('kmo.source','replan',true);",to:"perform set_config('kmo.source','replan',true); update public.kmo_queue_events set resolved_at=now() where resolved_at is null and kind in ('due_shifted','due_before_ready');",setup:`select public.kmo_order_submit('{"items":["ชื่อไม่รู้จัก"],"requested_due":"2026-12-08"}','Line'); select public.kmo_order_replan();`,test:`select exists(select 1 from kmo_queue_events where kind='due_before_ready' and resolved_at is null)`},
    {label:'pickup cap two to three',from:"('pickup_daily_limit', '2'::jsonb)",to:"('pickup_daily_limit', '3'::jsonb)",setup:`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock) values('${id(905)}','M905','Line','pending',array['แคชบาร์'],'pickup',true),('${id(906)}','M906','Line','pending',array['แคชบาร์'],'pickup',true),('${id(907)}','M907','Line','pending',array['แคชบาร์'],'pickup',true); insert into kmo_queue_pickups(order_id,pickup_date) values('${id(905)}','2026-12-09'),('${id(906)}','2026-12-09');`,test:`select not exists(select 1 from kmo_queue_pickup_options('${id(907)}', '2026-12-09',1) where pickup_date='2026-12-09')`},
    {label:'pickup options allow normal order on full day',from:'and (o.ready_stock or (select coalesce(sum(pa.units),0) from public.production_allocations pa where pa.work_date=d)<cap)',to:'and true',setup:`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock,ready_date) values('${id(917)}','M917','Line','pending',array['แคชบาร์'],'pickup',false,'2026-12-09'),('${id(918)}','M918','Line','in_progress',array['แคชบาร์'],'delivery',false,'2026-12-09'); insert into production_allocations(order_id,work_date,units,source) values('${id(918)}','2026-12-09',1,'customer');`,test:`select not exists(select 1 from kmo_queue_pickup_options('${id(917)}','2026-12-09',1) where pickup_date='2026-12-09')`},
    {label:'normal pickup booking blocked at full production load',from:'or (not o.ready_stock and (select coalesce(sum(pa.units),0) from public.production_allocations pa where pa.work_date=p_date)>=cap)',to:'or false',setup:`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock,ready_date) values('${id(907)}','M907','Line','pending',array['แคชบาร์'],'pickup',false,'2026-12-09'),('${id(908)}','M908','Line','in_progress',array['แคชบาร์'],'delivery',false,'2026-12-09'); insert into production_allocations(order_id,work_date,units,source) values('${id(908)}','2026-12-09',1,'customer');`,test:`do $$ begin perform public.kmo_queue_book_pickup('${id(907)}','2026-12-09'); exception when others then null; end $$; select not exists(select 1 from kmo_queue_pickups where order_id='${id(907)}')`},
    {label:'ready-stock pickup gets false capacity conflict',from:'(not rec.ready_stock and (select coalesce(sum(pa.units),0) from public.production_allocations pa where pa.work_date=rec.pickup_date)>=cap)',to:'(true and (select coalesce(sum(pa.units),0) from public.production_allocations pa where pa.work_date=rec.pickup_date)>=cap)',setup:`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock,ready_date) values('${id(920)}','M920','Line','pending',array['แคชบาร์'],'pickup',true,'2026-12-07'),('${id(921)}','M921','Line','in_progress',array['แคชบาร์'],'delivery',false,'2026-12-07'); insert into production_allocations(order_id,work_date,units,source) values('${id(921)}','2026-12-09',1,'customer'); insert into kmo_queue_pickups(order_id,pickup_date) values('${id(920)}','2026-12-09'); select public.kmo_order_replan();`,test:`select not exists(select 1 from kmo_queue_events where order_id='${id(920)}' and kind='pickup_conflict' and resolved_at is null)`},
    {label:'frozen pickup uses stored null readiness',from:'if effective_ready is null then',to:'if false then',setup:`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock) values('${id(922)}','M922','Line','in_progress',array['แคชบาร์'],'pickup',false); insert into production_allocations(order_id,work_date,units,source) values('${id(922)}','2026-12-09',1,'customer'); insert into kmo_queue_pickups(order_id,pickup_date) values('${id(922)}','2026-12-10'); select public.kmo_order_replan();`,test:`select exists(select 1 from kmo_queue_events where order_id='${id(922)}' and kind='pickup_conflict' and resolved_at is null)`},
    {label:'partial Shopee collision checks capacity per original day',from:`if exists(
       select 1 from pg_temp.kmo_replan_original orig
        where orig.order_id=rec.id
          and (orig.work_date<=public.kmo_today()
            or not public.kmo_queue_is_workday(orig.work_date)
            or greatest(0,cap-coalesce((select sum(pa.units) from public.production_allocations pa where pa.work_date=orig.work_date and pa.order_id<>rec.id),0))<orig.units)
     ) then candidate:=null; end if;`,to:`select coalesce(sum(greatest(0,cap-coalesce((select sum(pa.units) from public.production_allocations pa where pa.work_date=orig.work_date),0))),0)
       into load from pg_temp.kmo_replan_original orig where orig.order_id=rec.id;
     if exists(select 1 from pg_temp.kmo_replan_original orig where orig.order_id=rec.id and not public.kmo_queue_is_workday(orig.work_date)) or load<units then candidate:=null; end if;`,setup:`insert into orders(id,order_id,channel,status,items,created_at) values('${id(926)}','M926','Line','pending',array['แคชบาร์','บาร์เสริม'],'2026-12-01'),('${id(927)}','M927','Line','pending',array['แร็ค','บาร์เสริม'],'2026-12-01'); insert into production_allocations(order_id,work_date,units,source) values('${id(926)}','2026-12-09',1,'customer'),('${id(926)}','2026-12-10',0.25,'customer'),('${id(927)}','2026-12-10',0.75,'customer'); insert into orders(id,order_id,channel,priority,status,items,shopee_deadline) values('${id(928)}','M928','Shopee','shopee','pending',array['แร็ค'],'2026-12-12'); select public.kmo_order_replan();`,test:`select (select count(*)=2 and bool_and((work_date='2026-12-11' and units=1) or (work_date='2026-12-12' and units=0.25)) from production_allocations where order_id='${id(926)}') and (select count(*)=1 and min(work_date)='2026-12-10' and sum(units)=0.75 from production_allocations where order_id='${id(927)}') and exists(select 1 from production_allocations where order_id='${id(928)}' and work_date='2026-12-09' and units=0.5)`},
    {label:'customer block can restart inside old span',from:'else public.kmo_queue_workday_add(last_day,1) end;',to:'else public.kmo_queue_workday_add(first_day,1) end;',setup:`insert into orders(id,order_id,channel,status,items,created_at) values('${id(923)}','M923','Line','pending',array['แคชบาร์','บาร์เสริม'],'2026-12-01'); insert into production_allocations(order_id,work_date,units,source) values('${id(923)}','2026-12-09',1,'customer'),('${id(923)}','2026-12-10',0.25,'customer'); insert into orders(id,order_id,channel,priority,status,items,shopee_deadline) values('${id(924)}','M924','Shopee','shopee','pending',array['แคชบาร์'],'2026-12-12'); select public.kmo_order_replan();`,test:`select min(work_date)>'2026-12-10' from production_allocations where order_id='${id(923)}'`},
    {label:'closed pickup order booking accepted',from:"or lower(coalesce(o.status,'')) in ('done','completed','cancelled','canceled')",to:'or false',setup:`insert into orders(id,order_id,channel,status,items,delivery_type,ready_stock,ready_date) values('${id(925)}','M925','Line','done',array['แคชบาร์'],'pickup',true,'2026-12-07');`,test:`do $$ begin perform public.kmo_queue_book_pickup('${id(925)}','2026-12-09'); exception when others then null; end $$; select not exists(select 1 from kmo_queue_pickups where order_id='${id(925)}')`},
    {label:'disable freeze',from:"where pa.work_date<=public.kmo_today() and lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled');",to:"where false and lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled');",setup:`insert into orders(id,order_id,channel,status,priority,items,created_at) values('${id(909)}','M909','Line','pending','normal',array['แคชบาร์'],'2026-12-01'),('${id(910)}','M910','Line','in_progress','normal',array['แคชบาร์'],'2026-12-01'); insert into production_allocations(order_id,work_date,units,source) values('${id(909)}','2026-12-07',1,'customer'),('${id(909)}','2026-12-09',1,'customer'),('${id(910)}','2026-12-09',1,'customer'); select public.kmo_order_replan();`,test:`select exists(select 1 from production_allocations where order_id='${id(909)}' and work_date='2026-12-09')`},
    {label:'rack weight one',from:'{"keyword":"แร็ค","units":0.5}',to:'{"keyword":"แร็ค","units":1.0}',setup:'',test:"select (public.kmo_queue_units_from_items(array['แร็ค'])->>'units')::numeric=0.5"},
    {label:'grant replan to anon',from:'public.kmo_order_mark_ready_stock(uuid,text) to service_role;',to:'public.kmo_order_mark_ready_stock(uuid,text) to service_role,anon;',setup:'',test:"select not has_function_privilege('anon','public.kmo_order_replan()','execute')"},
    {label:'idempotence changes allocation',from:'if old_alloc is distinct from alloc then moved_count:=moved_count+1; end if;',to:"insert into public.kmo_queue_events(order_id,kind,detail) values(rec.id,'due_shifted',jsonb_build_object('mutation',clock_timestamp())); if old_alloc is distinct from alloc then moved_count:=moved_count+1; end if;",setup:`insert into orders(id,order_id,channel,status,items) values('${id(911)}','M911','Line','pending',array['แคชบาร์']); select public.kmo_order_replan(); create temp table mutation_baseline as select count(*) n from kmo_queue_events;`,test:`select public.kmo_order_replan(); select (select n from mutation_baseline)=(select count(*) from kmo_queue_events)`},
    {label:'anon wrapper accepts ready-stock bypass',from:"(p_payload-'actor'-'source'-'ready_stock')||jsonb_build_object('ready_stock',false),'customer'",to:"p_payload,'customer'",setup:`set role anon; select public.create_customer_order('{"order_id":"MUT-WRAPPER","items":["แคชบาร์"],"ready_stock":true}'); reset role;`,test:"select not (select ready_stock from orders where order_id='MUT-WRAPPER')"},
    {label:'ready stock consumes mechanic capacity',from:"update public.orders set start_date=null,due_date=case when lower(coalesce(channel,''))='shopee' or lower(coalesce(priority,''))='shopee' then due_date else public.kmo_today() end,",to:"insert into public.production_allocations(order_id,work_date,units,source) select id,public.kmo_today()+1,1,'customer' from public.orders where ready_stock on conflict(order_id,work_date) do update set units=excluded.units; update public.orders set start_date=null,due_date=case when lower(coalesce(channel,''))='shopee' or lower(coalesce(priority,''))='shopee' then due_date else public.kmo_today() end,",setup:`insert into orders(id,order_id,channel,status,items,ready_stock) values('${id(912)}','M912','Line','pending',array['แคชบาร์'],true); select public.kmo_order_replan();`,test:`select not exists(select 1 from production_allocations where order_id='${id(912)}')`},
    {label:'deadline RPC accepts non-Shopee orders',from:"if lower(coalesce(o.channel,''))<>'shopee' and lower(coalesce(o.priority,''))<>'shopee' then raise exception 'Order is not a Shopee order'; end if;",to:"if false then raise exception 'Order is not a Shopee order'; end if;",setup:`insert into orders(id,order_id,channel,status,items) values('${id(931)}','M931','Line','pending',array['แร็ค']);`,test:`select public.kmo_shopee_set_deadline('${id(931)}','2026-12-07',null) is null`},
    {label:'deadline RPC accepts closed orders',from:"if lower(coalesce(o.status,'')) in ('done','completed','cancelled','canceled') then raise exception 'Order is closed'; end if;",to:"if false then raise exception 'Order is closed'; end if;",setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(932)}','M932','Shopee','cancelled','shopee',array['แร็ค']);`,test:`select public.kmo_shopee_set_deadline('${id(932)}','2026-12-07',null) is null`},
    {label:'deadline RPC accepts null date',from:"if p_date is null then raise exception 'Shopee deadline is required'; end if;",to:"if false then raise exception 'Shopee deadline is required'; end if;",setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(933)}','M933','Shopee','pending','shopee',array['แร็ค']);`,test:`select public.kmo_shopee_set_deadline('${id(933)}',null,null) is null`},
    {label:'deadline RPC accepts a past date',from:"if p_date<public.kmo_today() then raise exception 'Shopee deadline cannot be in the past'; end if;",to:"if false then raise exception 'Shopee deadline cannot be in the past'; end if;",setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(934)}','M934','Shopee','pending','shopee',array['แร็ค']);`,test:`select public.kmo_shopee_set_deadline('${id(934)}','2026-12-06',null) is null`},
    {label:'deadline RPC does not set due_date to the requested date',from:'set shopee_deadline=p_date,due_date=p_date where id=p_order;',to:'set shopee_deadline=p_date,due_date=null where id=p_order;',setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(935)}','M935','Shopee','pending','shopee',array['แร็ค']);`,test:`select coalesce((public.kmo_shopee_set_deadline('${id(935)}','2026-12-15',null)->>'due_date')::date='2026-12-15',false)`},
    {label:'frozen readiness includes past allocations',from:'select public.kmo_queue_ready_date(max(work_date)) from public.production_allocations where order_id=p_order',to:'select public.kmo_queue_ready_date(max(work_date)) from public.production_allocations where order_id=p_order and work_date>public.kmo_today()',setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(936)}','M936','Shopee','in_progress','shopee',array['แร็ค']); insert into production_allocations(order_id,work_date,units,source) values('${id(936)}','2026-12-04',0.5,'shopee');`,test:`select coalesce((public.kmo_shopee_set_deadline('${id(936)}','2026-12-15',null)->>'ready_date')::date='2026-12-09',false)`},
    {label:'frozen deadline update writes ready_date to orders',from:'if is_frozen then\n   ready:=case',to:'if is_frozen then\n   update public.orders set ready_date=public.kmo_today() where id=p_order;\n   ready:=case',setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(937)}','M937','Shopee','in_progress','shopee',array['แร็ค']); insert into production_allocations(order_id,work_date,units,source) values('${id(937)}','2026-12-04',0.5,'shopee');`,test:`select public.kmo_shopee_set_deadline('${id(937)}','2026-12-15',null); select ready_date is null from orders where id='${id(937)}'`},
    {label:'deadline wrapper returns only the legacy payload',from:'select public.kmo_shopee_set_deadline(p_order_id,p_deadline,null)',to:"select '{}'::jsonb",setup:`insert into orders(id,order_id,channel,status,priority,items) values('${id(938)}','M938','Shopee','pending','shopee',array['แร็ค']);`,test:`select public.update_shopee_deadline('${id(938)}','2026-12-15') ?& array['id','order_id','shopee_deadline','due_date','start_date','ready_date','work_days','warnings']`},
    {label:'order submit does not store trimmed note',from:"note=nullif(btrim(payload->>'note'),'')",to:'note=null',setup:'',test:`select (public.kmo_order_submit('{"items":["แร็ค"],"note":"note text"}','Line')->>'units')::numeric=0.5 and exists(select 1 from orders where note='note text')`},
    {label:'Shopee deadline wrapper grants public access',from:'public.kmo_shopee_set_deadline(uuid,date,text),public.update_shopee_deadline(uuid,date),public.rebuild_production_schedule(),public.update_order_status(uuid,text),public.get_upcoming_queue_density(date,integer) to service_role;',to:'public.kmo_shopee_set_deadline(uuid,date,text),public.update_shopee_deadline(uuid,date),public.rebuild_production_schedule(),public.update_order_status(uuid,text),public.get_upcoming_queue_density(date,integer) to service_role,anon;',setup:'',test:"select not has_function_privilege('anon','public.update_shopee_deadline(uuid,date)','execute')"},
  ];
  const mutationRows=[];
  for (const m of mutants) {
    if (!canonical.includes(m.from)) { mutationRows.push({label:m.label,failed:false,detail:'mutation target absent'}); continue; }
    const mutantSql=m.label==='ready date uses two workdays' || m.label==='idempotence changes allocation' ? canonical.replaceAll(m.from,m.to) : canonical.replace(m.from,m.to);
    writeFileSync(mutationPath,mutantSql);
    const runSql=`${fileSql(rollback)} begin; ${fileSql(mutationPath)} ${m.setup} ${m.test}; rollback;`;
    const testRun=psql(runSql,true);
    const failed=m.expectError ? testRun.status!==0 : testRun.status===0 && testRun.stdout.split(/\r?\n/).some(x=>x==='f');
    mutationRows.push({label:m.label,failed,detail:testRun.status!==0?(testRun.stderr||testRun.stdout).slice(-400):`test output=${testRun.stdout.split(/\r?\n/).filter(Boolean).slice(-3).join('; ')}`});
  }
  rmSync(mutationPath,{force:true});
  const uiCases=[
    {name:'CustomerOrder side rack weight',file:'CustomerOrder.html',probe:s=>s.includes('{id:"side_rack",label:"แร็คข้าง",emoji:"📦",unit:0.5'),mutate:s=>s.replace('{id:"side_rack",label:"แร็คข้าง",emoji:"📦",unit:0.5','{id:"side_rack",label:"แร็คข้าง",emoji:"📦",unit:1')},
    {name:'CustomerOrder rear rack weight',file:'CustomerOrder.html',probe:s=>s.includes('{id:"rear_rack",label:"แร็คท้าย",emoji:"🎒",unit:0.5'),mutate:s=>s.replace('{id:"rear_rack",label:"แร็คท้าย",emoji:"🎒",unit:0.5','{id:"rear_rack",label:"แร็คท้าย",emoji:"🎒",unit:1')},
    {name:'CustomerOrder brace weight',file:'CustomerOrder.html',probe:s=>s.includes('{id:"bar",label:"บาร์เสริม / ค้ำท้าย",emoji:"🔧",unit:0.25'),mutate:s=>s.replace('{id:"bar",label:"บาร์เสริม / ค้ำท้าย",emoji:"🔧",unit:0.25','{id:"bar",label:"บาร์เสริม / ค้ำท้าย",emoji:"🔧",unit:0.5')},
    {name:'CustomerOrder other weight',file:'CustomerOrder.html',probe:s=>s.includes('{id:"other",label:"อื่นๆ",emoji:"✏️",unit:0.5'),mutate:s=>s.replace('{id:"other",label:"อื่นๆ",emoji:"✏️",unit:0.5','{id:"other",label:"อื่นๆ",emoji:"✏️",unit:1')},
    {name:'CustomerOrder stores and summarizes note outside items',file:'CustomerOrder.html',probe:s=>s.includes('note:S.prefillNoteText&&!S.selected.other?S.prefillNoteText:null')&&s.includes("t('additionalNote')")&&!/function selLabels\(\)\{[^}]*prefillNoteText/.test(s),mutate:s=>s.replace('note:S.prefillNoteText&&!S.selected.other?S.prefillNoteText:null','')},
    {name:'CustomerOrder review conditionally shows escaped submitted note',file:'CustomerOrder.html',probe:s=>(s.match(/\bfunction\s+renderStep5\s*\(/g)||[]).length===1&&s.includes("function renderStep5(){const errorText=S.errorKey?t(S.errorKey):S.error;const note=S.prefillNoteText&&!S.selected.other?S.prefillNoteText:null;")&&s.includes("...(note?[[t('additionalNote'),note]]:[])")&&s.includes('${e(v)}') ,mutate:s=>s.replace("...(note?[[t('additionalNote'),note]]:[])","")},
    {name:'CustomerOrder review retains slip reminder and error translation',file:'CustomerOrder.html',probe:s=>{const body=s.match(/function renderStep5\(\)\{[\s\S]*?(?=\nfunction\s|$)/)?.[0]||'';return (s.match(/\bfunction\s+renderStep5\s*\(/g)||[]).length===1&&body.includes("t('slipReminder')")&&body.includes('S.errorKey?t(S.errorKey):S.error');},mutate:s=>s.replace("t('slipReminder')",'')},
    {name:'CustomerOrder estimated date labels in both languages',file:'CustomerOrder.html',probe:s=>s.includes('วันเสร็จโดยประมาณ อาจเลื่อนได้')&&s.includes('Estimated date — may change'),mutate:s=>s.replace('Estimated date — may change','Estimated completion')},
    {name:'ShopeeOrder rack weights',file:'ShopeeOrder.html',probe:s=>s.includes('{id:"side_rack",  label:"แร็คข้าง", emoji:"📦", unit:0.5}')&&s.includes('{id:"rear_rack",  label:"แร็คท้าย", emoji:"🎒", unit:0.5}'),mutate:s=>s.replace('{id:"side_rack",  label:"แร็คข้าง", emoji:"📦", unit:0.5}','{id:"side_rack",  label:"แร็คข้าง", emoji:"📦", unit:1}')},
    {name:'ShopeeOrder brace and other weights',file:'ShopeeOrder.html',probe:s=>s.includes('{id:"bar",        label:"บาร์เสริม / ค้ำท้าย", emoji:"🔧", unit:0.25}')&&s.includes('{id:"other",      label:"อื่นๆ / ระบุเพิ่มเติม", emoji:"✏️", unit:0.5}'),mutate:s=>s.replace('{id:"bar",        label:"บาร์เสริม / ค้ำท้าย", emoji:"🔧", unit:0.25}','{id:"bar",        label:"บาร์เสริม / ค้ำท้าย", emoji:"🔧", unit:0.5}')},
    {name:'ShopeeOrder note is stored and displayed separately',file:'ShopeeOrder.html',probe:s=>s.includes('note: S.itemNote.trim() || null')&&s.includes('["หมายเหตุ", S.itemNote.trim()]')&&!s.includes('if (S.itemNote.trim()) base.push'),mutate:s=>s.replace('note: S.itemNote.trim() || null','')},
    {name:'AdminOrderDashboard capacity is one unit',file:'AdminOrderDashboard.html',probe:s=>s.includes('const DAILY_UNIT_CAPACITY = 1.0;')&&s.includes('`เกิน ${DAILY_UNIT_CAPACITY}u`'),mutate:s=>s.replace('const DAILY_UNIT_CAPACITY = 1.0;','const DAILY_UNIT_CAPACITY = 2.5;')},
    {name:'AdminOrderDashboard missing Shopee deadline has no due-date fallback',file:'AdminOrderDashboard.html',probe:s=>s.includes('? order.shopee_deadline\n  : (order.due_date || order.shopee_deadline)')&&!s.includes('order.shopee_deadline || order.due_date'),mutate:s=>s.replace('? order.shopee_deadline\n  : (order.due_date || order.shopee_deadline)','? (order.shopee_deadline || order.due_date)\n  : (order.due_date || order.shopee_deadline)')},
    {name:'AdminOrderDashboard shows missing deadline explicitly',file:'AdminOrderDashboard.html',probe:s=>s.includes('ยังไม่กรอกวันต้องส่ง'),mutate:s=>s.replace('ยังไม่กรอกวันต้องส่ง','ยังไม่ได้กำหนด')},
    {name:'AdminOrderDashboard conditionally shows ready date',file:'AdminOrderDashboard.html',probe:s=>s.includes('...(order.ready_date ? [["ของเสร็จประมาณ", fmt(order.ready_date)]] : [])'),mutate:s=>s.replace('...(order.ready_date ? [["ของเสร็จประมาณ", fmt(order.ready_date)]] : [])','')},
    {name:'AdminOrderDashboard owner details conditionally render unmasked note',file:'AdminOrderDashboard.html',probe:s=>s.includes('...(order.note ? [["หมายเหตุ", order.note]] : [])'),mutate:s=>s.replace('...(order.note ? [["หมายเหตุ", order.note]] : [])','')},
    {name:'AdminOrderDashboard displays deadline RPC errors',file:'AdminOrderDashboard.html',probe:s=>s.includes('deadlineError && e("div", { role: "alert"'),mutate:s=>s.replace('deadlineError && e("div", { role: "alert"','false && e("div", { role: "alert"')},
    {name:'AdminOrderDashboard ready-stock button calls the approved RPC contract',file:'AdminOrderDashboard.html',probe:s=>s.includes('rpc("kmo_order_mark_ready_stock", { p_order: order.id, p_actor: "admin-dashboard" })')&&s.includes('if (!confirm(')&&s.includes('!isClosed && !order.ready_stock')&&s.includes('readyStockError && e("div", { role: "alert"'),mutate:s=>s.replace('rpc("kmo_order_mark_ready_stock"','rpc("update_order_status"')},
    {name:'schedule_rpc has transactional migration guard',file:'supabase/schedule_rpc.sql',probe:s=>s.startsWith('begin;\ndo $$')&&s.includes("to_regprocedure('public.kmo_order_replan()') is not null")&&s.trimEnd().endsWith('commit;'),mutate:s=>s.replace("to_regprocedure('public.kmo_order_replan()') is not null","false")},
  ];
  for(const file of ['CustomerOrder.html','ShopeeOrder.html','AdminOrderDashboard.html']){
    const probe=s=>{const names=[...s.matchAll(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g)].map(match=>match[1]);return new Set(names).size===names.length;};
    const mutate=s=>{const name=s.match(/\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/)?.[1];return name?s+`\nfunction ${name}(){}`:s;};
    uiCases.push({name:`${file} has no duplicate function declarations`,file,probe,mutate});
  }
  for(const c of uiCases){
    const source=readFileSync(resolve(root,c.file),'utf8').replaceAll('\r\n','\n');
    record(`source invariant: ${c.name}`,c.probe(source));
    const caught=!c.probe(c.mutate(source));
    mutationRows.push({label:`${c.file}: ${c.name}`,failed:caught,detail:caught?'mutated source violates mapped invariant':'mutated source still satisfies mapped invariant'});
    record(`mutation: ${c.name}`,caught,mutationRows.at(-1).detail);
  }
  writeFileSync(join(here,'MUTATION.md'),`# Mutation checks\n\n${mutationRows.filter(x=>x.failed).length}/${mutationRows.length} mutants made their mapped invariant fail.\n\n| Mutation | Result | Test evidence |\n|---|---|---|\n${mutationRows.map(x=>`| ${x.label} | ${x.failed?'RED':'NOT CAUGHT'} | ${x.detail.replaceAll('|','\\|').replaceAll('\n',' ')} |`).join('\n')}\n`);
  for(const row of mutationRows) record(`mutation: ${row.label}`,row.failed,row.detail);

  // Rollback must restore the original live definitions and remove additive schema.
  psql(fileSql(rollback));
  check('rollback removes queue schema and additive columns',`to_regclass('public.kmo_queue_config') is null and not exists(select 1 from information_schema.columns where table_schema='public' and table_name='orders' and column_name in ('ready_date','ready_stock'))`);
  for(const name of ['create_customer_order','create_shopee_order','kmo_day_has_capacity','get_schedule_health','get_upcoming_queue_density','rebuild_production_schedule','update_order_status']){
    const normalizeBody=(body)=>body.split(/\r?\n/).filter(line=>!/^\s*--/.test(line)).join(' ').replace(/\s+/g,' ').trim();
    const actual=normalizeBody(Buffer.from(psql(`select encode(convert_to(p.prosrc,'UTF8'),'base64') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=${q(name)}`).stdout,'base64').toString('utf8'));
    const expected=normalizeBody(extractFunctionBody(name));
    record(`rollback restores ${name}`,actual===expected,actual===expected?'definition body matches SQL fixture':'definition differs from SQL fixture');
  }
  check('rollback drops the new Shopee deadline RPC',`to_regprocedure('public.kmo_shopee_set_deadline(uuid,date,text)') is null`);
  check('rollback restores the production ACL matrix',prodAclCheck);

  const legacyDb=`kmo_legacy_${process.pid}`;
  let legacyCreated=false;
  try {
    const createDb=psqlLoose(`create database ${legacyDb}`);
    if(createDb.status!==0) throw new Error('could not create legacy schedule fixture database');
    legacyCreated=true;
    const roleLine='create role service_role nologin bypassrls; create role anon nologin; create role authenticated nologin; create role limited_writer nologin;\n';
    const legacyFixture=fixture.replace(roleLine,'')+'create table public.bookings(id uuid primary key);\n';
    const initLegacy=psqlLoose(legacyFixture,legacyDb);
    if(initLegacy.status!==0 || /ERROR:/i.test(initLegacy.stderr)) throw new Error('legacy schedule fixture setup failed');
    const scheduleResult=psqlLoose(fileSql(resolve(root,'supabase/schedule_rpc.sql')),legacyDb);
    const scheduleOk=scheduleResult.status===0 && !/ERROR:/i.test(scheduleResult.stderr);
    const legacyAcl=psqlLoose(`select not has_function_privilege('anon','public.update_shopee_deadline(uuid,date)','execute') and not has_function_privilege('authenticated','public.update_shopee_deadline(uuid,date)','execute') and has_function_privilege('service_role','public.update_shopee_deadline(uuid,date)','execute') and not has_function_privilege('anon','public.update_order_status(uuid,text)','execute') and not has_function_privilege('anon','public.rebuild_production_schedule()','execute') and to_regprocedure('public.kmo_order_replan()') is null`,legacyDb);
    record('schedule_rpc.sql runs on a pre-T3 database with bookings stub',scheduleOk,scheduleOk?'legacy SQL completed without errors':'legacy SQL emitted an error');
    record('legacy schedule_rpc.sql keeps guarded RPCs service-role only',legacyAcl.status===0 && legacyAcl.stdout.trim()==='t',legacyAcl.stdout.trim());
  } finally {
    if(legacyCreated) psqlLoose(`drop database ${legacyDb}`);
  }
} catch (error) {
  record('harness execution',false,error.message);
} finally {
  try { run(exe('pg_ctl'),['-D',data,'stop','-m','fast'],{stdio:'ignore'}); } catch {}
  try { rmSync(data,{recursive:true,force:true}); } catch {}
  try { rmSync(socket,{recursive:true,force:true}); } catch {}
}

const passed=results.filter(x=>x.passed).length;
const report={total:results.length,passed,failed:results.length-passed,results};
writeFileSync(join(here,'result.json'),JSON.stringify(report,null,2)+'\n');
const prior=readFileSync(join(here,'RESULT.md'),'utf8');
const reportBase=prior.split('\n## Automated cases\n')[0].trimEnd();
writeFileSync(join(here,'RESULT.md'),reportBase+`\n\n## Automated cases\n\n${passed}/${results.length} passed, ${results.length-passed} failed.\n\n| Case | Result | Detail |\n|---|---|---|\n${results.map(r=>`| ${r.name} | ${r.passed?'PASS':'FAIL'} | ${r.detail.replaceAll('|','\\|').replaceAll('\n',' ')} |`).join('\n')}\n`);
console.log(`${passed}/${results.length} passed`);
for(const r of results) if(!r.passed) console.log(`FAIL ${r.name}: ${r.detail}`);
if(report.failed) process.exitCode=1;
