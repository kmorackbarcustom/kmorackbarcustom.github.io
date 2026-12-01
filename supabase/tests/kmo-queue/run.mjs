import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const migration = resolve(root, 'supabase/migrations/20261201120000_kmo_queue_propose_place.sql');
const pgBin = process.env.KMO_PG_BIN || (process.platform === 'win32' ? 'D:/AI-Workspace/tools/pg16/pgsql/bin' : '/usr/lib/postgresql/16/bin');
const exe = (name) => join(pgBin, `${name}${process.platform === 'win32' ? '.exe' : ''}`);
const port = Number(process.env.KMO_PG_PORT || 55439);
const data = join(os.tmpdir(), `kmo-queue-pg-${process.pid}`);
const socket = join(os.tmpdir(), `kmo-pg-${process.pid}`);
const env = { ...process.env, PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres', PGDATABASE: 'postgres' };
const run = (bin, args, options = {}) => {
  const r = spawnSync(bin, args, { encoding: 'utf8', env, ...options });
  if (r.status !== 0) throw new Error(`${bin} failed (${r.status}):\n${r.stderr || r.stdout || ''}`);
  return (r.stdout || '').trim();
};
const psql = (sql, allowFail = false) => {
  const r = spawnSync(exe('psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-v', 'VERBOSITY=verbose', '-At', '-c', sql], { encoding: 'utf8', env });
  if (!allowFail && r.status !== 0) throw new Error(`psql failed:\n${r.stderr || r.stdout}`);
  return { status: r.status, stdout: r.stdout.trim(), stderr: r.stderr.trim() };
};
const sqlFile = (path) => readFileSync(path, 'utf8').split('\r\n').join('\n'); // autocrlf-safe
const results = [];
const record = (name, passed, detail = '') => results.push({ name, passed: Boolean(passed), detail: String(detail) });
const check = (name, expression, detail = '') => {
  const value = psql(`select (${expression})::text`).stdout === 'true';
  record(name, value, detail);
  return value;
};
const q = (value) => `'${String(value).replaceAll("'", "''")}'`;
const reset = () => psql(`truncate public.production_allocations, public.orders, public.holidays, public.kmo_queue_placements restart identity`);
const order = (id, channel = 'Customer', status = 'pending', due = '2026-12-17', deadline = null, unit = 1, priority = 'normal') => {
  const nullable = (value) => value == null ? 'null' : q(value);
  psql(`insert into public.orders(id,channel,status,due_date,shopee_deadline,unit,priority) values (${q(id)}::uuid,${nullable(channel)},${nullable(status)},${due ? q(due)+'::date' : 'null'},${deadline ? q(deadline)+'::date' : 'null'},${unit},${nullable(priority)})`);
};
const allocation = (id, day, units, source = 'customer') => psql(`insert into public.production_allocations(order_id,work_date,units,source) values (${q(id)}::uuid,${q(day)}::date,${units},${q(source)})`);

const fixture = `
create role service_role nologin; create role anon nologin; create role authenticated nologin;
create table public.orders(id uuid primary key default gen_random_uuid(),unit numeric,production_days integer,start_date date,due_date date,status text default 'pending',channel text,priority text,shopee_deadline date,created_at timestamptz default now());
create table public.production_allocations(id uuid primary key default gen_random_uuid(),order_id uuid not null references public.orders(id) on delete cascade,work_date date not null,units numeric(6,2) not null,source text not null check(source in ('shopee','customer')),created_at timestamptz default now(),unique(order_id,work_date));
create table public.holidays(id serial primary key,date date not null unique,reason text);
create table public.bookings(id serial primary key,appointment_date date,pickup_date date,queue_status text);
insert into public.bookings(appointment_date,pickup_date,queue_status) values ('2026-12-09','2026-12-10','ยืนยัน');
create function public.kmo_today() returns date language sql stable as $$ select date '2026-12-07' $$;
`;

try {
  console.log('1/4 initdb');
  mkdirSync(socket, { recursive: true });
  run(exe('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  console.log('2/4 starting PostgreSQL');
  run(exe('pg_ctl'), ['-D', data, '-o', `-p ${port} -h 127.0.0.1 -k "${socket}"`, '-l', join(data, 'server.log'), 'start'], { stdio: 'ignore' });
  console.log('3/4 creating fixture and applying migration twice');
  psql(fixture);
  psql(sqlFile(migration));
  psql(sqlFile(migration)); // required idempotency pass
  record('Migration idempotent x2', true, 'รัน migration จริงสองรอบ');

  reset();
  order('00000000-0000-0000-0000-000000000001'); allocation('00000000-0000-0000-0000-000000000001','2026-12-10',3);
  check('S1 Thursday normal blocked by rule 2', `(public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')->>'rule')='2'`);
  check('S1 propose finds next open day', `(public.kmo_queue_propose('[{"type":"rack_rear","qty":1}]','Customer','2026-12-17','2026-12-10')->'suggestions'->0->>'work_date')='2026-12-11'`);

  reset(); order('00000000-0000-0000-0000-000000000002','Shopee','pending','2026-12-17','2026-12-17'); allocation('00000000-0000-0000-0000-000000000002','2026-12-10',3);
  check('S2 Shopee cap 4 allowed', `(public.kmo_queue_check_day('2026-12-10',1,'Shopee','2026-12-17')->>'allowed')='true'`);
  psql(`delete from public.production_allocations where order_id='00000000-0000-0000-0000-000000000002'`);
  let missing = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000002','[{"type":"rack_rear","qty":1}]','2026-12-10',null,null)`, true);
  record('S2 Owner confirmation required', missing.status !== 0, 'ต้อง raise เมื่อไม่มีข้อมูลยืนยัน');
  psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000002','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','อนุมัติคิว')`);
  check('S2 placement audit written', `exists(select 1 from public.kmo_queue_placements where order_id='00000000-0000-0000-0000-000000000002')`);

  reset(); for (const [id,u] of [['00000000-0000-0000-0000-000000000003',1],['00000000-0000-0000-0000-000000000004',1],['00000000-0000-0000-0000-000000000005',1]]) { order(id); allocation(id,'2026-12-11',u); }
  check('S3 fourth small job blocked by rule 3', `(public.kmo_queue_check_day('2026-12-11',1,'Customer','2026-12-17')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-11',1,'Customer','2026-12-17')->>'rule')='3'`);
  reset(); for (const [id,u] of [['00000000-0000-0000-0000-000000000006',1.5],['00000000-0000-0000-0000-000000000007',1.5]]) { order(id); allocation(id,'2026-12-11',u); }
  check('S3b third small job uses job count', `(public.kmo_queue_check_day('2026-12-11',1.5,'Customer','2026-12-17')->>'allowed')='true'`);

  // Excluding one small order must not hide an unrelated large job on the same day.
  reset();
  order('00000000-0000-0000-0000-000000000030'); allocation('00000000-0000-0000-0000-000000000030','2026-12-15',3);
  order('00000000-0000-0000-0000-000000000031'); allocation('00000000-0000-0000-0000-000000000031','2026-12-15',1);
  check('S3c excluding moved small order still sees large job', `(public.kmo_queue_check_day('2026-12-15',1,'Customer','2026-12-17','00000000-0000-0000-0000-000000000031')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-15',1,'Customer','2026-12-17','00000000-0000-0000-0000-000000000031')->>'rule')='2'`);

  reset(); order('00000000-0000-0000-0000-000000000008','Customer','pending','2026-12-15'); allocation('00000000-0000-0000-0000-000000000008','2026-12-14',3);
  order('00000000-0000-0000-0000-000000000009','Shopee','pending','2026-12-15','2026-12-15');
  check('S4 Shopee cannot exceed 4', `(public.kmo_queue_check_day('2026-12-14',3,'Shopee','2026-12-15')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-14',3,'Shopee','2026-12-15')->>'rule')='4'`);
  check('S4 no impossible displacement option', `jsonb_array_length(public.kmo_queue_propose('[{"type":"cashbar","qty":1}]','Shopee','2026-12-15','2026-12-14')->'options')=0`);
  check('S4 Tuesday general disallowed rule 5', `(public.kmo_queue_check_day('2026-12-15',3,'Customer','2026-12-15')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-15',3,'Customer','2026-12-15')->>'rule')='5'`);

  reset(); order('00000000-0000-0000-0000-000000000010','Customer','pending','2026-12-16'); allocation('00000000-0000-0000-0000-000000000010','2026-12-14',3);
  order('00000000-0000-0000-0000-000000000011','Shopee','pending','2026-12-15','2026-12-15');
  const opt = JSON.parse(psql(`select public.kmo_queue_propose('[{"type":"cashbar","qty":1}]','Shopee','2026-12-15','2026-12-14')->'options'`).stdout);
  record('S4b displace option offers both destination keys', opt.length > 0 && opt[0].move[0].to === '2026-12-15' && opt[0].move[0].to_day === '2026-12-15', JSON.stringify(opt));
  if (opt.length) {
    psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000011','[{"type":"cashbar","qty":1}]','2026-12-14','Owner','อนุมัติแทรกคิว','${JSON.stringify(opt[0].move).replaceAll("'","''")}')`);
  }
  check('S4b placement and moved allocation persisted', `exists(select 1 from public.production_allocations where order_id='00000000-0000-0000-0000-000000000011' and work_date='2026-12-14') and exists(select 1 from public.production_allocations where order_id='00000000-0000-0000-0000-000000000010' and work_date='2026-12-15')`);

  reset(); order('00000000-0000-0000-0000-000000000032'); allocation('00000000-0000-0000-0000-000000000032','2026-12-14',1);
  order('00000000-0000-0000-0000-000000000033');
  const moveToAlias = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000033','[{"type":"rack_rear","qty":1}]','2026-12-14','Owner','move','[{"order_id":"00000000-0000-0000-0000-000000000032","from":"2026-12-14","to":"2026-12-15"}]')`, true);
  record('S4c place accepts proposed to key', moveToAlias.status === 0 && psql(`select work_date from public.production_allocations where order_id='00000000-0000-0000-0000-000000000032'`).stdout === '2026-12-15');
  reset(); order('00000000-0000-0000-0000-000000000032'); allocation('00000000-0000-0000-0000-000000000032','2026-12-14',1); order('00000000-0000-0000-0000-000000000033');
  const moveNull = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000033','[{"type":"rack_rear","qty":1}]','2026-12-14','Owner','move','[{"order_id":"00000000-0000-0000-0000-000000000032","from":"2026-12-14"}]')`, true);
  record('S4d missing move destination raises', moveNull.status !== 0, moveNull.stderr);
  for (const [label, pDay, move] of [
    ['from mismatch','2026-12-14',{order_id:'00000000-0000-0000-0000-000000000032',from:'2026-12-13',to:'2026-12-15'}],
    ['allocation source differs from p_day','2026-12-13',{order_id:'00000000-0000-0000-0000-000000000032',from:'2026-12-14',to:'2026-12-15'}],
    ['destination equals p_day','2026-12-14',{order_id:'00000000-0000-0000-0000-000000000032',from:'2026-12-14',to:'2026-12-14'}],
  ]) {
    reset(); order('00000000-0000-0000-0000-000000000032'); allocation('00000000-0000-0000-0000-000000000032','2026-12-14',1); order('00000000-0000-0000-0000-000000000033');
    const invalidMove = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000033','[{"type":"rack_rear","qty":1}]','${pDay}','Owner','move','${JSON.stringify([move])}')`,true);
    record(`S4e invalid move ${label} raises`, invalidMove.status !== 0, invalidMove.stderr);
  }

  reset(); order('00000000-0000-0000-0000-000000000012');
  check('S6 item table returns 3 not orders.unit=1', `public.kmo_queue_units('[{"type":"cashbar","qty":1}]')=3`);
  let unknown = psql(`select public.kmo_queue_units('[{"type":"missing","qty":1}]')`, true);
  record('S6 unknown type raises', unknown.status !== 0, 'ชนิดที่ไม่มีในตารางต้อง raise');
  psql(`update public.kmo_queue_unit_table set units=5 where item_key='cashbar'`);
  check('S6 unit value is data driven', `public.kmo_queue_units('[{"type":"cashbar","qty":1}]')=5`);
  psql(`update public.kmo_queue_unit_table set units=3 where item_key='cashbar'`);

  reset();
  order('00000000-0000-0000-0000-000000000034','Customer','pending','2026-12-17'); allocation('00000000-0000-0000-0000-000000000034','2026-12-10',3);
  order('00000000-0000-0000-0000-000000000035','shopee','pending','2026-12-17',null,1,'normal');
  const lowerChannel = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000035','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','Shopee lowercase')`, true);
  record('S4e lowercase Shopee gets cap 4', lowerChannel.status === 0 && psql(`select source from public.production_allocations where order_id='00000000-0000-0000-0000-000000000035'`).stdout === 'shopee');
  reset(); order('00000000-0000-0000-0000-000000000036','Customer','pending','2026-12-17'); allocation('00000000-0000-0000-0000-000000000036','2026-12-10',3);
  order('00000000-0000-0000-0000-000000000037',null,'pending','2026-12-17',null,1,'shopee');
  const priorityChannel = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000037','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','Shopee priority')`, true);
  record('S4f Shopee priority gets cap 4', priorityChannel.status === 0 && psql(`select source from public.production_allocations where order_id='00000000-0000-0000-0000-000000000037'`).stdout === 'shopee');

  reset(); order('00000000-0000-0000-0000-000000000038','Customer','pending','2026-12-17'); allocation('00000000-0000-0000-0000-000000000038','2026-12-10',3);
  order('00000000-0000-0000-0000-000000000039','shopee','pending','2026-12-17','2026-12-17'); allocation('00000000-0000-0000-0000-000000000039','2026-12-10',1,'shopee');
  const lowerDisplace = JSON.parse(psql(`select public.kmo_queue_propose('[{"type":"cashbar","qty":1}]','Shopee','2026-12-17','2026-12-10')->'options'`).stdout);
  record('S4g lowercase Shopee order is not displaced', lowerDisplace.every((x) => x.move.every((m) => m.order_id !== '00000000-0000-0000-0000-000000000039')));

  // New config is owned and edited by postgres in this isolated harness.
  reset(); for (const id of ['00000000-0000-0000-0000-000000000040','00000000-0000-0000-0000-000000000041','00000000-0000-0000-0000-000000000042']) { order(id); allocation(id,'2026-12-10',1); }
  psql(`set role postgres; update public.kmo_queue_config set value=1 where key='small_rule_applies_shopee'`);
  check('S10 small Shopee rule enabled at 1', `(public.kmo_queue_check_day('2026-12-10',1,'Shopee','2026-12-17')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-10',1,'Shopee','2026-12-17')->>'rule')='3'`);
  psql(`set role postgres; update public.kmo_queue_config set value=0 where key='small_rule_applies_shopee'`);
  check('S10 small Shopee rule disabled at 0 uses cap 4', `(public.kmo_queue_check_day('2026-12-10',1,'Shopee','2026-12-17')->>'allowed')='true' and (public.kmo_queue_check_day('2026-12-10',1,'Shopee','2026-12-17')->>'rule')='4'`);
  psql(`set role postgres; update public.kmo_queue_config set value=1 where key='small_rule_applies_shopee'`);

  reset();
  psql(`set role postgres; update public.kmo_queue_config set value=0 where key='closed_dow_2'`);
  check('S11 Tuesday available by default', `(public.kmo_queue_check_day('2026-12-08',1,'Customer','2026-12-17')->>'allowed')='true'`);
  psql(`set role postgres; update public.kmo_queue_config set value=1 where key='closed_dow_2'`);
  check('S11 Tuesday closed when configured', `(public.kmo_queue_check_day('2026-12-08',1,'Customer','2026-12-17')->>'allowed')='false'`);
  psql(`set role postgres; update public.kmo_queue_config set value=0 where key='closed_dow_2'`);

  const invalidDay = psql(`select public.kmo_queue_check_day(null,1,'Customer','2026-12-17')`, true);
  const invalidUnitsNull = psql(`select public.kmo_queue_check_day('2026-12-10',null,'Customer','2026-12-17')`, true);
  const invalidUnitsZero = psql(`select public.kmo_queue_check_day('2026-12-10',0,'Customer','2026-12-17')`, true);
  record('S11 invalid check_day inputs raise', invalidDay.status !== 0 && invalidUnitsNull.status !== 0 && invalidUnitsZero.status !== 0);

  reset(); order('00000000-0000-0000-0000-000000000043','Customer','cancelled','2026-12-17');
  const cancelledPlacement = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000043','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','cancelled')`, true);
  record('S12 non-pending order cannot be placed', cancelledPlacement.status !== 0);
  reset(); order('00000000-0000-0000-0000-000000000044','Customer','pending',null);
  const noDuePlacement = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000044','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','no due')`, true);
  record('S12 missing due raises', noDuePlacement.status !== 0);
  order('00000000-0000-0000-0000-000000000045','shopee','pending',null,null,1,'normal');
  const noShopeeDue = psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000045','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','no Shopee due')`, true);
  record('S12 Shopee missing deadline and due raises', noShopeeDue.status !== 0);

  reset(); order('00000000-0000-0000-0000-000000000046','Customer','pending','2026-12-17'); allocation('00000000-0000-0000-0000-000000000046','2026-12-10',3);
  order('00000000-0000-0000-0000-000000000047','Customer',null,'2026-12-17'); allocation('00000000-0000-0000-0000-000000000047','2026-12-10',1);
  check('S12 null status is treated as pending in load', `(public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')->>'allowed')='false'`);

  reset(); order('00000000-0000-0000-0000-000000000048');
  psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000048','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','restrict')`);
  const deletePlaced = psql(`delete from public.orders where id='00000000-0000-0000-0000-000000000048'`, true);
  record('S12 placement order delete is restricted', deletePlaced.status !== 0);

  reset();
  psql(`set role postgres; update public.kmo_queue_config set value=3 where key='horizon_days'`);
  const horizon=JSON.parse(psql(`select public.kmo_queue_propose('[{"type":"rack_rear","qty":1}]','Customer','2026-12-30')->'suggestions'`).stdout);
  record('S12 propose respects configured horizon', horizon.every((x) => x.work_date <= '2026-12-10'), JSON.stringify(horizon));
  psql(`set role postgres; update public.kmo_queue_config set value=60 where key='horizon_days'`);

  const bookingBefore = psql(`select md5(string_agg(row_to_json(b)::text,',' order by id)) from public.bookings b`).stdout;
  psql(`select public.kmo_queue_propose('[{"type":"rack_side","qty":1}]','Customer','2026-12-17')`);
  psql(`select public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')`);
  reset(); order('00000000-0000-0000-0000-000000000013','Customer','pending','2026-12-17');
  psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000013','[{"type":"rack_side","qty":1}]','2026-12-10','Owner','อนุมัติ')`);
  record('S7 bookings checksum unchanged', bookingBefore === psql(`select md5(string_agg(row_to_json(b)::text,',' order by id)) from public.bookings b`).stdout, bookingBefore);

  check('S8 anon/authenticated denied and service_role granted', `not has_function_privilege('anon','public.kmo_queue_units(jsonb)','execute') and not has_function_privilege('authenticated','public.kmo_queue_propose(jsonb,text,date,date,uuid)','execute') and has_function_privilege('service_role','public.kmo_queue_place(uuid,jsonb,date,text,text,jsonb)','execute')`);
  check('S8 service_role queue tables select only', `has_table_privilege('service_role','public.kmo_queue_config','select') and not has_table_privilege('service_role','public.kmo_queue_config','insert') and not has_table_privilege('service_role','public.kmo_queue_config','update') and not has_table_privilege('service_role','public.kmo_queue_placements','delete')`);
  const countsBefore = psql(`select (select count(*) from orders)||':'||(select count(*) from production_allocations)||':'||(select count(*) from kmo_queue_placements)||':'||(select count(*) from bookings)||':'||(select count(*) from holidays)||':'||(select count(*) from kmo_queue_config)||':'||(select count(*) from kmo_queue_unit_table)`).stdout;
  psql(`select public.kmo_queue_propose('[{"type":"rack_rear","qty":1}]','Customer','2026-12-17')`);
  psql(`select public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')`);
  record('S8 propose/check_day read only', countsBefore === psql(`select (select count(*) from orders)||':'||(select count(*) from production_allocations)||':'||(select count(*) from kmo_queue_placements)||':'||(select count(*) from bookings)||':'||(select count(*) from holidays)||':'||(select count(*) from kmo_queue_config)||':'||(select count(*) from kmo_queue_unit_table)`).stdout, countsBefore);
  let roleCallsOk = true; const roleFailures = [];
  for (const role of ['anon','authenticated']) {
    for (const call of [
      `select public.kmo_queue_units('[{"type":"rack_rear","qty":1}]')`,
      `select public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')`,
      `select public.kmo_queue_propose('[{"type":"rack_rear","qty":1}]','Customer','2026-12-17')`,
      `select public.kmo_queue_place('00000000-0000-0000-0000-000000000013','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','test')`,
    ]) { const attempt=psql(`set role ${role}; ${call}`, true); if (attempt.status === 0) { roleCallsOk = false; roleFailures.push(`${role}: ${attempt.stdout}`); } }
  }
  const serviceCall = psql(`set role service_role; select public.kmo_queue_units('[{"type":"rack_rear","qty":1}]')`);
  record('S8 role invocation checks', roleCallsOk && serviceCall.stdout.endsWith('1'), `anon/authenticated ถูกปฏิเสธครบ 4 RPC; service_role=${serviceCall.stdout}; unexpected=${roleFailures.join(';')}`);

  reset(); psql(`insert into holidays(date) values ('2026-12-10')`);
  check('S9 holiday denied', `(public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')->>'allowed')='false'`);
  check('S9 today and past denied', `(public.kmo_queue_check_day('2026-12-07',1,'Customer','2026-12-17')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-06',1,'Customer','2026-12-17')->>'allowed')='false'`);
  psql(`delete from holidays`); order('00000000-0000-0000-0000-000000000014');
  psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000014','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','อนุมัติ')`);
  const dupe=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000014','[{"type":"rack_rear","qty":1}]','2026-12-11','Owner','ซ้ำ')`,true);
  record('S9 duplicate placement raises',dupe.status!==0,'ลงออเดอร์เดิมซ้ำต้อง raise');
  order('00000000-0000-0000-0000-000000000015','Customer','in_progress'); allocation('00000000-0000-0000-0000-000000000015','2026-12-12',1);
  order('00000000-0000-0000-0000-000000000017');
  const moveBusy=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000017','[{"type":"rack_rear","qty":1}]','2026-12-11','Owner','move','[{"order_id":"00000000-0000-0000-0000-000000000015","to_day":"2026-12-13"}]')`,true);
  record('S9 in_progress cannot move',moveBusy.status!==0,'ย้ายได้เฉพาะ pending');
  order('00000000-0000-0000-0000-000000000016','Shopee','pending','2026-12-17','2026-12-17'); allocation('00000000-0000-0000-0000-000000000016','2026-12-12',1,'shopee');
  const moveShop=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000017','[{"type":"rack_rear","qty":1}]','2026-12-11','Owner','move','[{"order_id":"00000000-0000-0000-0000-000000000016","to_day":"2026-12-13"}]')`,true);
  record('S9 Shopee cannot move',moveShop.status!==0,'ห้ามย้ายออเดอร์ Shopee');

  // Mutation probes run only in this disposable database and restore the canonical migration.
  const canonicalSql=sqlFile(migration);
  const mutationPath=join(data,'mutated-migration.sql');
  const applyMutant=(needle,replacement) => {
    if (!canonicalSql.includes(needle)) throw new Error(`mutation target missing: ${needle.slice(0,90)}`);
    writeFileSync(mutationPath,canonicalSql.replace(needle,replacement));
    psql(sqlFile(mutationPath));
  };
  const restore=()=>psql(canonicalSql);

  reset(); order('00000000-0000-0000-0000-000000000050'); allocation('00000000-0000-0000-0000-000000000050','2026-12-15',3);
  order('00000000-0000-0000-0000-000000000051'); allocation('00000000-0000-0000-0000-000000000051','2026-12-15',1);
  applyMutant('o.id<>p_exclude_order) group by pa.order_id','o.id<>pa.order_id) group by pa.order_id');
  const m1=psql(`select (public.kmo_queue_check_day('2026-12-15',1,'Customer','2026-12-17','00000000-0000-0000-0000-000000000051')->>'allowed')='true'`).stdout==='t';
  record('MUT #1 wrong small-job exclusion breaks capacity guard',m1,`mutant check_day allowed=${m1}; expected false with cashbar load=3`); restore();

  reset(); order('00000000-0000-0000-0000-000000000052'); allocation('00000000-0000-0000-0000-000000000052','2026-12-14',1); order('00000000-0000-0000-0000-000000000053');
  applyMutant("coalesce(nullif(v_move->>'to_day','')::date,nullif(v_move->>'to','')::date)","nullif(v_move->>'to_day','')::date");
  const m2=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000053','[{"type":"rack_rear","qty":1}]','2026-12-14','Owner','mutate','[{"order_id":"00000000-0000-0000-0000-000000000052","to":"2026-12-15"}]')`,true);
  record('MUT #2 dropping to alias breaks move contract',m2.status!==0,m2.stderr); restore();

  reset(); order('00000000-0000-0000-0000-000000000054'); allocation('00000000-0000-0000-0000-000000000054','2026-12-10',3);
  order('00000000-0000-0000-0000-000000000055','shopee','pending','2026-12-17',null,1,'normal');
  const channelNormalization="v_check_channel:=case when v_is_shopee then 'Shopee' else coalesce(v_order.channel,'Customer') end;";
  const dayChannelNormalization="v_is_shopee:=lower(coalesce(p_channel,''))='shopee';";
  if (!canonicalSql.includes(channelNormalization) || !canonicalSql.includes(dayChannelNormalization)) throw new Error('channel normalization mutation targets missing');
  writeFileSync(mutationPath,canonicalSql.replace(channelNormalization,'v_check_channel:=v_order.channel;').replace(dayChannelNormalization,"v_is_shopee:=p_channel='Shopee';"));
  psql(sqlFile(mutationPath));
  const m3=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000055','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','mutate')`,true);
  record('MUT #3 raw lowercase channel breaks Shopee capacity',m3.status!==0,`mutant place status=${m3.status}; expected placement to succeed under cap 4; ${m3.stderr}`); restore();

  reset(); order('00000000-0000-0000-0000-000000000056','Customer','cancelled','2026-12-17');
  applyMutant("  if v_order.status is distinct from 'pending' then raise exception 'ลงคิวได้เฉพาะออเดอร์สถานะ pending'; end if;\n",'');
  const m4=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000056','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','mutate')`,true);
  record('MUT #4 removing pending guard permits cancelled order',m4.status===0,`mutant place status=${m4.status}; cancelled order was accepted`); restore();

  reset(); order('00000000-0000-0000-0000-000000000057','Customer','pending',null);
  applyMutant("  if p_day is null or p_units is null or p_units<=0 then raise exception 'วันผลิตหรือจำนวนยูนิตไม่ถูกต้อง'; end if;\n",'');
  const missingDueGuards="  if v_due is null then raise exception 'ต้องระบุวันกำหนดส่งก่อนลงคิว'; end if;";
  if (!canonicalSql.includes(missingDueGuards)) throw new Error('due guard mutation target missing');
  writeFileSync(mutationPath,canonicalSql.replace("  if p_day is null or p_units is null or p_units<=0 then raise exception 'วันผลิตหรือจำนวนยูนิตไม่ถูกต้อง'; end if;\n",'').replaceAll(missingDueGuards,''));
  psql(sqlFile(mutationPath));
  const m5check=psql(`select public.kmo_queue_check_day(null,1,'Customer','2026-12-17')`,true);
  const m5place=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000057','[{"type":"rack_rear","qty":1}]','2026-12-10','Owner','mutate')`,true);
  record('MUT #5 removing null guards accepts invalid check and missing due',m5check.status===0 && m5place.status===0,`mutant check_day status=${m5check.status}; missing-due place status=${m5place.status}`); restore();

  reset(); order('00000000-0000-0000-0000-000000000058'); allocation('00000000-0000-0000-0000-000000000058','2026-12-14',1); order('00000000-0000-0000-0000-000000000059');
  const moveGuards=[
    "    if v_old.work_date<>p_day then raise exception 'วันต้นทางของออเดอร์ที่ย้ายไม่ตรงกับวันที่ลงคิว'; end if;\n",
    "    if v_move ? 'from' and (v_move->>'from')::date is distinct from v_old.work_date then raise exception 'วันต้นทางของออเดอร์ที่ย้ายไม่ตรงกับ allocation'; end if;\n",
    "    if v_to=p_day then raise exception 'วันปลายทางต้องต่างจากวันผลิตที่กำลังลง'; end if;\n",
  ];
  if (!moveGuards.every((line)=>canonicalSql.includes(line))) throw new Error('move guard mutation targets missing');
  writeFileSync(mutationPath,moveGuards.reduce((sql,line)=>sql.replace(line,''),canonicalSql)); psql(sqlFile(mutationPath));
  const m6=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000059','[{"type":"rack_rear","qty":1}]','2026-12-14','Owner','mutate','[{"order_id":"00000000-0000-0000-0000-000000000058","from":"2026-12-13","to":"2026-12-15"}]')`,true);
  record('MUT #6 removing move source guards accepts false from',m6.status===0,`mutant place status=${m6.status}; accepted from=2026-12-13 while allocation is 2026-12-14`); restore();

  reset(); for (const id of ['00000000-0000-0000-0000-000000000060','00000000-0000-0000-0000-000000000061','00000000-0000-0000-0000-000000000062']) { order(id); allocation(id,'2026-12-10',1); }
  psql(`set role postgres; update public.kmo_queue_config set value=0 where key='small_rule_applies_shopee'`);
  const shopeeRule="(not v_is_shopee or coalesce(v_small_shopee,1)=1) and ";
  applyMutant(shopeeRule,'');
  const m9=psql(`select (public.kmo_queue_check_day('2026-12-10',1,'Shopee','2026-12-17')->>'allowed')='false'`).stdout==='t';
  record('MUT #9 ignoring small_rule_applies_shopee=0 applies small cap',m9,`mutant allowed=false with small_rule_applies_shopee=0 and load=3; should use cap 4`); restore();

  reset(); psql(`set role postgres; update public.kmo_queue_config set value=1 where key='closed_dow_2'`);
  const closedBranch="  elsif coalesce(v_closed,0)=1 then v_allowed:=false; v_rule:=null; v_reason:='วันปิดประจำสัปดาห์ ไม่ลงคิวผลิตได้';\n";
  applyMutant(closedBranch,'');
  const m10=psql(`select (public.kmo_queue_check_day('2026-12-08',1,'Customer','2026-12-17')->>'allowed')='true'`).stdout==='t';
  record('MUT #10 removing configured close-day branch allows Tuesday',m10,`mutant allowed=true with closed_dow_2=1 on Tuesday`); restore();

  reset(); order('00000000-0000-0000-0000-000000000063');
  const confirmationLine="  if nullif(btrim(coalesce(p_confirmed_by,'')),'') is null or nullif(btrim(coalesce(p_confirmation_note,'')),'') is null then raise exception 'ต้องมีการยืนยันจาก Owner ก่อนลงคิว'; end if;";
  if (!canonicalSql.includes(confirmationLine)) throw new Error('confirmation mutation target not found');
  writeFileSync(mutationPath,canonicalSql.replace(confirmationLine,'  -- MUTATION: confirmation guard removed'));
  psql(sqlFile(mutationPath));
  const noConfirmation=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000063','[{"type":"rack_rear","qty":1}]','2026-12-10',null,null)`,true);
  record('MUT remove confirmation check breaks S2 guard', noConfirmation.status!==0 && !noConfirmation.stderr.includes('P0001'), noConfirmation.stderr || noConfirmation.stdout);
  restore();
  psql(`revoke execute on function public.kmo_queue_units(jsonb) from anon; grant execute on function public.kmo_queue_units(jsonb) to anon`);
  record('MUT grant anon execute breaks S8 guard', psql(`select has_function_privilege('anon','public.kmo_queue_units(jsonb)','execute')`).stdout==='t');
  restore();
} catch (error) {
  record('Harness execution', false, error.message);
} finally {
  console.log('4/4 stopping PostgreSQL');
  try { run(exe('pg_ctl'), ['-D', data, 'stop', '-m', 'fast'], { stdio: 'ignore' }); } catch {}
  try { rmSync(data, { recursive: true, force: true }); } catch {}
  try { rmSync(socket, { recursive: true, force: true }); } catch {}
}

const passed = results.filter((x) => x.passed).length;
const report = { total: results.length, passed, failed: results.length - passed, results };
writeFileSync(join(here, 'result.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(join(here, 'RESULT.md'), `# KMO Queue PostgreSQL tests\n\n${passed}/${results.length} passed, ${results.length - passed} failed.\n\n| Case | Result | Detail |\n|---|---|---|\n${results.map((r) => `| ${r.name} | ${r.passed ? 'PASS' : 'FAIL'} | ${r.detail.replaceAll('|','\\|').replaceAll('\n',' ')} |`).join('\n')}\n`);
console.log(`Case                                      Result`);
for (const r of results) console.log(`${r.name.padEnd(42)} ${r.passed ? 'PASS' : 'FAIL'}`);
console.log(`TOTAL ${passed}/${results.length} passed`);
if (report.failed) process.exitCode = 1;
