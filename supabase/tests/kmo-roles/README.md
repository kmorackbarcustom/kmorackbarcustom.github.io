# KMO AI database roles

This migration adds two login roles without embedding credentials in SQL:

- `kmo_summary_ro` receives column-level SELECT on the approved `orders` and `bookings` summary fields, read-only defaults, a 15 second statement timeout, and a 30 second idle transaction timeout.
- `kmo_assistant` can read only the eight approved tables and can write only through six `kmo_ai` wrappers. Four wrappers call existing order RPCs and append an audit row in the same transaction. The two remaining wrappers expose schedule reads.
- Both roles have no database/schema creation attributes or memberships. Temporary objects can still be created because PostgreSQL grants TEMPORARY to PUBLIC by default; this does not allow persistent tables or changes to production tables.
- `audit_exec.sql` is a read-only production audit. It lists functions in `kmo_ai` executable by `kmo_assistant` and prints a `RED:` result if any signature falls outside the six approved wrappers.

Set role passwords separately after applying the migration, through the owner's approved credential process. The migration intentionally neither creates nor changes a password.

## Portable PostgreSQL 17 test

Run from the repository root:

```powershell
node supabase/tests/kmo-roles/run.mjs
```

The harness uses `D:/AI-Workspace/tools/pg17/pgsql/bin`, creates a disposable cluster under `D:/AI-Workspace/runtime/cache/temp`, and binds PostgreSQL to `127.0.0.1:54331`. It never connects to Supabase or the internet. It generates a random password at runtime, stores it only in a temporary SQL file inside the disposable data directory, switches local TCP auth to SCRAM for role-login checks, passes credentials only through child-process environment variables, and removes the data directory on exit.

The harness verifies both RLS enabled (`orders`) and disabled (`bookings`) tables, least-privilege reads and writes, DDL denials, public RPC compatibility, audit attribution and before/after values, actor validation, audit-failure atomicity, idempotent migration and rollback, absent tables/columns, and the read-only privilege audit. It also applies four temporary mutation copies; all four must be detected as invariant failures for the harness to exit successfully.

## Source functions and stubs

- The actual `public.get_schedule_health()` definition is extracted from `supabase/schedule_rpc.sql` and loaded into the portable cluster.
- The actual `public.get_upcoming_queue_density(date,integer)` definition is loaded from `supabase/migrations/20260815170000_queue_density_rpc.sql`.
- The four public write RPCs (`create_shopee_order`, `create_customer_order`, `update_order_status`, `update_shopee_deadline`), `rebuild_production_schedule()`, and `generate_job_id(text)` are test stubs. The writer stubs model the existing signatures, return JSON containing an order ID, and support a synthetic payload failure. The rebuild stub does not model scheduling behavior. `setup.sql` defines the minimal tables and an audit-failure trigger needed to test the T2 boundary.
- The portable suite therefore proves the role/ACL boundary and wrapper transaction/audit contract. It does not prove the production scheduling algorithms or that the hosted KMO schema matches these fixtures; use `audit_exec.sql` only after the migration is applied to the intended database.

## T3 extension point

Add queue function wrappers under `kmo_ai` following the existing `SECURITY DEFINER` and pinned `search_path` pattern. Grant only the intended wrapper execution to `kmo_assistant` and call `kmo_ai.write_audit` for writes. Update the six-function allowlist and portable tests with the T3 change.
