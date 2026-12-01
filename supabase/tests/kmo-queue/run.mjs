import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const migration = resolve(root, 'supabase/migrations/20261201120000_kmo_queue_propose_place.sql');
const pgBin = process.env.KMO_PG_BIN || 'D:/AI-Workspace/tools/pg16/pgsql/bin';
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
const sqlFile = (path) => readFileSync(path, 'utf8');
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
  psql(`insert into public.orders(id,channel,status,due_date,shopee_deadline,unit,priority) values (${q(id)}::uuid,${q(channel)},${q(status)},${due ? q(due)+'::date' : 'null'},${deadline ? q(deadline)+'::date' : 'null'},${unit},${q(priority)})`);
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

  reset(); order('00000000-0000-0000-0000-000000000008','Customer','pending','2026-12-15'); allocation('00000000-0000-0000-0000-000000000008','2026-12-14',3);
  order('00000000-0000-0000-0000-000000000009','Shopee','pending','2026-12-15','2026-12-15');
  check('S4 Shopee cannot exceed 4', `(public.kmo_queue_check_day('2026-12-14',3,'Shopee','2026-12-15')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-14',3,'Shopee','2026-12-15')->>'rule')='4'`);
  check('S4 no impossible displacement option', `jsonb_array_length(public.kmo_queue_propose('[{"type":"cashbar","qty":1}]','Shopee','2026-12-15','2026-12-14')->'options')=0`);
  check('S4 Tuesday general disallowed rule 5', `(public.kmo_queue_check_day('2026-12-15',3,'Customer','2026-12-15')->>'allowed')='false' and (public.kmo_queue_check_day('2026-12-15',3,'Customer','2026-12-15')->>'rule')='5'`);

  reset(); order('00000000-0000-0000-0000-000000000010','Customer','pending','2026-12-16'); allocation('00000000-0000-0000-0000-000000000010','2026-12-14',3);
  order('00000000-0000-0000-0000-000000000011','Shopee','pending','2026-12-15','2026-12-15');
  const opt = JSON.parse(psql(`select public.kmo_queue_propose('[{"type":"cashbar","qty":1}]','Shopee','2026-12-15','2026-12-14')->'options'`).stdout);
  record('S4b displace option offered to Tuesday', opt.length > 0 && opt[0].move[0].to === '2026-12-15', JSON.stringify(opt));
  if (opt.length) {
    const mid = opt[0].move[0].order_id;
    psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000011','[{"type":"cashbar","qty":1}]','2026-12-14','Owner','อนุมัติแทรกคิว','[{"order_id":"${mid}","to_day":"2026-12-15"}]')`);
  }
  check('S4b placement and moved allocation persisted', `exists(select 1 from public.production_allocations where order_id='00000000-0000-0000-0000-000000000011' and work_date='2026-12-14') and exists(select 1 from public.production_allocations where order_id='00000000-0000-0000-0000-000000000010' and work_date='2026-12-15')`);

  reset(); order('00000000-0000-0000-0000-000000000012');
  check('S6 item table returns 3 not orders.unit=1', `public.kmo_queue_units('[{"type":"cashbar","qty":1}]')=3`);
  let unknown = psql(`select public.kmo_queue_units('[{"type":"missing","qty":1}]')`, true);
  record('S6 unknown type raises', unknown.status !== 0, 'ชนิดที่ไม่มีในตารางต้อง raise');
  psql(`update public.kmo_queue_unit_table set units=5 where item_key='cashbar'`);
  check('S6 unit value is data driven', `public.kmo_queue_units('[{"type":"cashbar","qty":1}]')=5`);
  psql(`update public.kmo_queue_unit_table set units=3 where item_key='cashbar'`);

  const bookingBefore = psql(`select md5(string_agg(row_to_json(b)::text,',' order by id)) from public.bookings b`).stdout;
  psql(`select public.kmo_queue_propose('[{"type":"rack_side","qty":1}]','Customer','2026-12-17')`);
  psql(`select public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')`);
  reset(); order('00000000-0000-0000-0000-000000000013','Customer','pending','2026-12-17');
  psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000013','[{"type":"rack_side","qty":1}]','2026-12-10','Owner','อนุมัติ')`);
  record('S7 bookings checksum unchanged', bookingBefore === psql(`select md5(string_agg(row_to_json(b)::text,',' order by id)) from public.bookings b`).stdout, bookingBefore);

  check('S8 anon/authenticated denied and service_role granted', `not has_function_privilege('anon','public.kmo_queue_units(jsonb)','execute') and not has_function_privilege('authenticated','public.kmo_queue_propose(jsonb,text,date,date,uuid)','execute') and has_function_privilege('service_role','public.kmo_queue_place(uuid,jsonb,date,text,text,jsonb)','execute')`);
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
  reset(); order('00000000-0000-0000-0000-000000000021'); allocation('00000000-0000-0000-0000-000000000021','2026-12-10',3);
  psql(`update public.kmo_queue_config set value=4 where key='cap_normal'`);
  record('MUT cap_normal 3->4 breaks S1 guard', psql(`select (public.kmo_queue_check_day('2026-12-10',1,'Customer','2026-12-17')->>'allowed')='true'`).stdout==='t');
  reset(); for (const id of ['00000000-0000-0000-0000-000000000022','00000000-0000-0000-0000-000000000023','00000000-0000-0000-0000-000000000024']) { order(id); allocation(id,'2026-12-11',1); }
  psql(`update public.kmo_queue_config set value=4 where key='small_max_jobs_per_day'`);
  record('MUT small_max_jobs 3->4 breaks S3 guard', psql(`select (public.kmo_queue_check_day('2026-12-11',1,'Customer','2026-12-17')->>'allowed')='true'`).stdout==='t');
  psql(`update public.kmo_queue_config set value=3 where key='small_max_jobs_per_day'; update public.kmo_queue_config set value=0 where key='lead_days'`);
  record('MUT lead_days 1->0 breaks S4 due guard', psql(`select (public.kmo_queue_check_day('2026-12-15',1,'Customer','2026-12-15')->>'allowed')='true'`).stdout==='t');
  reset(); order('00000000-0000-0000-0000-000000000025');
  const canonicalSql=sqlFile(migration);
  const confirmationLine="  if nullif(btrim(coalesce(p_confirmed_by,'')),'') is null or nullif(btrim(coalesce(p_confirmation_note,'')),'') is null then raise exception 'ต้องมีการยืนยันจาก Owner ก่อนลงคิว'; end if;";
  if (!canonicalSql.includes(confirmationLine)) throw new Error('confirmation mutation target not found');
  const mutatedPath=join(data,'mutated-confirmation.sql');
  writeFileSync(mutatedPath,canonicalSql.replace(confirmationLine,'  -- MUTATION: confirmation guard removed'));
  psql(sqlFile(mutatedPath));
  const noConfirmation=psql(`select public.kmo_queue_place('00000000-0000-0000-0000-000000000025','[{"type":"rack_rear","qty":1}]','2026-12-10',null,null)`,true);
  record('MUT remove confirmation check breaks S2 guard', noConfirmation.status!==0 && !noConfirmation.stderr.includes('P0001'), noConfirmation.stderr || noConfirmation.stdout);
  psql(canonicalSql);
  psql(`revoke execute on function public.kmo_queue_units(jsonb) from anon; grant execute on function public.kmo_queue_units(jsonb) to anon`);
  record('MUT grant anon execute breaks S8 guard', psql(`select has_function_privilege('anon','public.kmo_queue_units(jsonb)','execute')`).stdout==='t');
  psql(canonicalSql);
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
