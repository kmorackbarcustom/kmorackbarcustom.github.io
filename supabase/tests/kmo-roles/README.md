# KMO AI database roles

## Boundary and views

`kmo_summary_ro` and `kmo_assistant` have no effective `USAGE` or `CREATE` on `public`. The migration removes `USAGE` from `PUBLIC`, then grants it directly to roles that existed at apply time (except `kmo_*` and `pg_*`) so their effective access stays the same. It does not change ACLs on public functions, procedures, tables, sequences, or columns. Both KMO roles read through ordinary `kmo_ai` views owned by `postgres`; direct `public.*` references fail with `permission denied for schema public`.

The views created here are `orders_summary`, `bookings_summary`, `orders`, `bookings`, `customers`, `holidays`, `production_allocations`, and `ai_followups` when their source relations and approved columns exist. Before dropping or changing the type of a base column used by a view, drop that view and recreate it after the table change. After adding a base-table column, recreate its view if the new column should be visible. PostgreSQL fixes a view's output columns at creation; `CREATE OR REPLACE VIEW` cannot change existing output types or reorder/remove existing columns.

Run the migration in one transaction (`psql --single-transaction -f ...` or an equivalent transactional migration runner). Do not split its statements across transactions.

- `kmo_summary_ro`: `kmo_ai.orders_summary` and `kmo_ai.bookings_summary` only.
- `kmo_assistant`: the two summary views plus `kmo_ai.orders`, `bookings`, `customers`, `holidays`, `production_allocations`, and `ai_followups` when the source table exists. There are no views for `system_settings`, `shop_config`, `audit_logs`, or `line_*` tables.
- No write privileges are granted on views. The assistant writes through the eight allowlisted `kmo_ai` wrappers, which append audit rows in the same transaction. `actor_id` records `session_user`; valid supplied `p_actor` is retained as `metadata.actor_claimed` and must be 1–200 nonblank characters. Queue wrappers audit missing/invalid actor attempts under fixed valid `actor_claimed` values and return a structured denial. A queue operation exception rolls back the T3 sub-block, appends an `error` audit row, and returns a structured failure result.
- `default_transaction_read_only=on` is a convenience default only. A role can change its own settings; this does not grant access to `public` or write privileges on the views.
- PostgreSQL gives new functions and procedures `PUBLIC EXECUTE` by default. Every future `kmo_ai` function must revoke `EXECUTE` from `PUBLIC` in its own DDL, then grant only the intended role. `audit_exec.sql` checks the `kmo_ai` function allowlist and reports role settings; it deliberately does not use function ACLs as the public boundary check.
- PostgreSQL TEMP objects and large objects remain available under their normal defaults. Rollback reassigns/drops role-owned objects before dropping the roles.

## Roles created after apply

A role created by Supabase or an extension after this migration will not inherit `USAGE` on `public` from `PUBLIC`, because that grant was removed. Grant access only after checking that the role needs it. To find roles without `USAGE` (review the result and choose which roles should have it):

```sql
SELECT rolname
FROM pg_catalog.pg_roles
WHERE rolname !~ '^pg_'
  AND NOT pg_catalog.has_schema_privilege(oid, 'public', 'USAGE')
ORDER BY rolname;
```

Grant it to an approved role with:

```sql
GRANT USAGE ON SCHEMA public TO <role>;
```

## ขั้น smoke หลัง apply

- [ ] เปิดหน้าเว็บลูกค้าแบบ anon และตรวจหน้าสั่งของ
- [ ] ส่งคำสั่งทดสอบตามขั้นตอนที่อนุมัติ แล้วตรวจว่า RPC หลักทำงาน
- [ ] เปิดหน้าจอง แล้วตรวจการอ่านข้อมูลและส่งคำขอจอง
- [ ] ตรวจทุกฟังก์ชันที่เว็บลูกค้าเรียก ว่ายังทำงานด้วย anon/authenticated
- [ ] ตรวจว่าไม่มี error `permission denied for schema public` ในเส้นทางลูกค้า

## Portable PostgreSQL 17 tests

Run from the repository root:

```powershell
$env:KMO_ROLE_REPORT_PATH='D:/AI-Workspace/runtime/dispatch/out/T2-kmo-roles.fix2b.report.md'
node supabase/tests/kmo-roles/run.mjs
```

The harness uses the local PostgreSQL 17 binaries at `D:/AI-Workspace/tools/pg17/pgsql/bin`, creates a disposable loopback-only cluster on port `54331`, and removes its data directory on exit. It makes no Supabase or internet connection. Runtime credentials are random and are not printed. The migration and rollback are executed through `psql -U migrator`; the fixture's `migrator` has `CREATEROLE` and is not a superuser.

### Public schema owner precheck before applying

Before applying to the real Supabase project, run these read-only checks and record their output. They inspect ownership and callable signatures only; never connect this portable test harness to Supabase:

```sql
select nspowner::regrole, nspacl from pg_namespace where nspname='public';
select pg_has_role(current_user,'pg_database_owner','member');
select c.oid::regclass, pg_get_userbyid(c.relowner) as owner
from pg_class c join pg_namespace n on n.oid=c.relnamespace
where n.nspname='public' and c.relname in ('audit_logs','orders','bookings','customers','holidays','production_allocations','ai_followups');
select p.oid::regprocedure as signature
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname='public' and p.oid in (
  'public.create_shopee_order(jsonb)'::regprocedure,
  'public.create_customer_order(jsonb)'::regprocedure,
  'public.update_order_status(uuid,text)'::regprocedure,
  'public.update_shopee_deadline(uuid,date)'::regprocedure
);
```

Stop if the public schema owner, `pg_has_role` result, owner of `audit_logs` or any view source table, or any RPC signature differs from the expected project values. The migration requires the applying role to own `public` or be a member of its owner role. The portable suite supports `KMO_ROLE_LAYOUT=A` (default Supabase layout: `public` owned by `pg_database_owner`, migrator owns the database), `B` (public owned by migrator), and `C` (unrelated public owner; must fail closed). Each successful layout applies and rolls back the complete suite in one transaction per migration invocation. Mode A seeds the PUBLIC USAGE ACL with grantor `pg_database_owner` and gives `audit_logs` to `supabase_admin`.

After a successful apply, call each write wrapper exactly once on the real database inside a transaction that is then rolled back: `kmo_ai.create_shopee_order`, `kmo_ai.create_customer_order`, `kmo_ai.update_order_status`, and `kmo_ai.update_shopee_deadline`. Use a disposable known order for both update calls, and check the return values and audit rows before `ROLLBACK`. Portable fixture results are not hosted proof. `kmo_assistant` has `statement_timeout=10s`; if an advisory-lock wait exceeds 10 seconds, the call aborts and rolls back. Retry after the competing schedule update finishes.

The rollback test first compares `nspacl::text` exactly in layout A; if a PostgreSQL version changes grantor/order so the text differs, it falls back to the complete `(grantee, privilege, grantable)` set and reports that limitation. `GRANTED BY` is excluded because PostgreSQL rejects the simulated prior grantor with `grantor must be current user`. The C1 effective privilege snapshot must still match exactly (zero differing role/object/privilege pairs).

Coverage includes snapshots of effective schema/function/table/sequence privileges for the existing role set before/after apply and rollback, real RPC/read checks for anon/authenticated/service_role, views and public schema denials (including procedures and a function created after apply), wrapper audits/atomicity, idempotency, missing objects/columns, large-object rollback, `audit_exec.sql`, and four mutation checks. Source availability is noted in the generated report.

## Source functions and stubs

- `public.get_schedule_health()` is extracted from `supabase/schedule_rpc.sql`.
- `public.get_upcoming_queue_density(date,integer)` is loaded from `supabase/migrations/20260815170000_queue_density_rpc.sql`.
- The four public write RPCs, `rebuild_production_schedule()`, `generate_job_id(text)`, `update_shop_config_setting(text,text)`, and later-writer fixtures are test stubs. They verify role boundaries and wrapper transaction behavior; they do not prove hosted production algorithms or that the deployed schema matches the fixtures.

## T3 extension point

Queue wrappers in `kmo_ai` use the pinned `search_path` pattern. Revoke `PUBLIC EXECUTE` in each function's DDL, grant only intended execution to `kmo_assistant`, include each signature in `audit_exec.sql`'s allowlist, and call `kmo_ai.write_audit` for every invocation path. Every returned JSON object has exactly `ok`, `code`, `message`, and `data`. Successful calls use `ok=true`, `code='OK'`, a short standard message, and the T3 result in `data`. Missing or invalid actors return `ok=false` with `KMO_AI_ACTOR_REQUIRED` or `KMO_AI_ACTOR_INVALID`. Caught T3 exceptions return `ok=false`, the SQLSTATE in `code`, a standard safe message, and `data=null`; the raw exception message is never returned.

Audits record `outcome` as `ok`, `rejected`, or `error`, plus the same `code`. Serialization failures (`40001`), deadlocks (`40P01`), cancellations (`57014`), and SQLSTATE classes `53`, `57`, and `58` are re-raised. The wrapper does not write an audit before re-raising these errors. Audit rows are part of the caller's transaction: if an outer transaction later rolls back, the audit row does not persist.
