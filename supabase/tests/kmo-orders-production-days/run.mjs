import { spawnSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const migration = resolve(root, 'supabase/migrations/20261201110000_kmo_orders_production_days.sql');
const t3 = resolve(root, 'supabase/migrations/20261201120000_kmo_queue_propose_place.sql');
const pgBin = process.env.KMO_PG17_BIN || (process.platform === 'win32' ? 'D:/AI-Workspace/tools/pg17/pgsql/bin' : '/usr/lib/postgresql/17/bin');
const exe = (name) => join(pgBin, `${name}${process.platform === 'win32' ? '.exe' : ''}`);
const port = Number(process.env.KMO_PG_PORT || (55000 + (process.pid % 900)));
const data = join(os.tmpdir(), `kmo-orders-pd-pg17-${process.pid}`);
const socket = join(os.tmpdir(), `kmo-orders-pd-socket-${process.pid}`);
const baseEnv = { ...process.env, PGHOST: '127.0.0.1', PGPORT: String(port), PGUSER: 'postgres' };
const run = (bin, args, options = {}) => {
  const result = spawnSync(bin, args, { encoding: 'utf8', env: baseEnv, ...options });
  if (result.status !== 0) throw new Error(`${bin} failed (${result.status}):\n${result.stderr || result.stdout || ''}`);
  return (result.stdout || '').trim();
};
const psql = (database, sql, allowFail = false) => {
  const result = spawnSync(exe('psql'), ['-X', '-v', 'ON_ERROR_STOP=1', '-At', '-d', database, '-c', sql], { encoding: 'utf8', env: baseEnv });
  if (!allowFail && result.status !== 0) throw new Error(`psql failed (${database}):\n${result.stderr || result.stdout}`);
  return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
};
const sqlFile = (path) => readFileSync(path, 'utf8').split('\r\n').join('\n');
const results = [];
const record = (name, passed, detail = '') => results.push({ name, passed: Boolean(passed), detail: String(detail) });
const fixture = (column = '') => `
do $$ begin
  if not exists (select 1 from pg_roles where rolname='service_role') then create role service_role nologin; end if;
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end $$;
create table public.orders(id uuid primary key default gen_random_uuid(),unit numeric,${column}start_date date,due_date date,status text default 'pending',channel text,priority text,shopee_deadline date,created_at timestamptz default now());
create table public.production_allocations(id uuid primary key default gen_random_uuid(),order_id uuid not null references public.orders(id) on delete cascade,work_date date not null,units numeric(6,2) not null,source text not null check(source in ('shopee','customer')),created_at timestamptz default now(),unique(order_id,work_date));
create table public.holidays(id serial primary key,date date not null unique,reason text);
create table public.bookings(id serial primary key,appointment_date date,pickup_date date,queue_status text);
create function public.kmo_today() returns date language sql stable as $$ select date '2026-12-07' $$;
`;

try {
  console.log('1/4 initdb PostgreSQL 17');
  mkdirSync(socket, { recursive: true });
  run(exe('initdb'), ['-D', data, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  run(exe('pg_ctl'), ['-D', data, '-o', `-p ${port} -h 127.0.0.1 -k "${socket}"`, '-l', join(data, 'server.log'), 'start'], { stdio: 'ignore' });

  const absent = 'kmo_orders_pd_absent';
  run(exe('createdb'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', absent]);
  psql(absent, fixture());
  psql(absent, sqlFile(migration));
  const shape = psql(absent, `select data_type||'|'||is_nullable||'|'||coalesce(column_default,'<null>') from information_schema.columns where table_schema='public' and table_name='orders' and column_name='production_days'`).stdout;
  record('Missing column added as nullable integer without default', shape === 'integer|YES|<null>', shape);
  psql(absent, sqlFile(migration));
  record('Backup migration applies twice', true, 'second application succeeded');
  const mutant = sqlFile(migration).replace('ADD COLUMN IF NOT EXISTS production_days', 'ADD COLUMN production_days');
  const mutation = psql(absent, mutant, true);
  record('MUT removing IF NOT EXISTS is caught', mutation.status !== 0 && /already exists/i.test(mutation.stderr), mutation.stderr);
  psql(absent, sqlFile(t3));
  psql(absent, `insert into public.orders(id,unit,due_date,status,channel,priority) values ('00000000-0000-0000-0000-000000000101',1,'2026-12-17','pending','Customer','normal')`);
  const proposed = psql(absent, `select public.kmo_queue_propose('[{"type":"rack_rear","qty":1}]','Customer','2026-12-17','2026-12-10')->'suggestions'->0->>'work_date'`).stdout;
  record('T3 propose works after backup migration', proposed === '2026-12-10', proposed);
  const placed = psql(absent, `select public.kmo_queue_place('00000000-0000-0000-0000-000000000101','[{"type":"rack_rear","qty":1}]','${proposed}','Owner','portable test')->>'ok'`).stdout;
  const persisted = psql(absent, `select production_days||'|'||start_date from public.orders where id='00000000-0000-0000-0000-000000000101'`).stdout;
  record('T3 place writes production_days on proposed day', placed === 'true' && persisted === `1|${proposed}`, `${placed}; ${persisted}`);

  const present = 'kmo_orders_pd_present';
  run(exe('createdb'), ['-h', '127.0.0.1', '-p', String(port), '-U', 'postgres', present]);
  psql(present, fixture('production_days text not null default \'legacy\','));
  psql(present, sqlFile(migration));
  const unchanged = psql(present, `select data_type||'|'||is_nullable||'|'||column_default from information_schema.columns where table_schema='public' and table_name='orders' and column_name='production_days'`).stdout;
  record('Existing column type and constraints preserved', unchanged === "text|NO|'legacy'::text", unchanged);
} catch (error) {
  record('Harness execution', false, error.message);
} finally {
  try { run(exe('pg_ctl'), ['-D', data, 'stop', '-m', 'fast'], { stdio: 'ignore' }); } catch {}
  try { rmSync(data, { recursive: true, force: true }); } catch {}
  try { rmSync(socket, { recursive: true, force: true }); } catch {}
}

const passed = results.filter((result) => result.passed).length;
const report = { total: results.length, passed, failed: results.length - passed, results };
writeFileSync(join(here, 'result.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(join(here, 'RESULT.md'), `# KMO orders production_days PostgreSQL 17 tests\n\n${passed}/${results.length} passed, ${results.length - passed} failed.\n\n| Case | Result | Detail |\n|---|---|---|\n${results.map((result) => `| ${result.name} | ${result.passed ? 'PASS' : 'FAIL'} | ${result.detail.replaceAll('|', '\\|').replaceAll('\n', ' ')} |`).join('\n')}\n`);
for (const result of results) console.log(`${result.name}: ${result.passed ? 'PASS' : 'FAIL'}${result.detail ? ` (${result.detail.replaceAll('\n', ' ')})` : ''}`);
console.log(`TOTAL ${passed}/${results.length} passed`);
if (report.failed) process.exitCode = 1;
