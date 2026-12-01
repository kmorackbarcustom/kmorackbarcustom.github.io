# KMO AI database roles

This migration adds two login roles without embedding credentials in SQL:

- `kmo_summary_ro` receives column-level SELECT on the approved `orders` and `bookings` summary fields, a `default_transaction_read_only=on` convenience default, a 15 second statement timeout, and a 30 second idle transaction timeout. The read-only setting is not an enforcement boundary: the role can turn it off or set its own `statement_timeout` to `0`; table, column, schema, and function ACLs are the enforcement boundary.
- `kmo_assistant` can read only `orders`, `bookings`, `customers`, `holidays`, `production_allocations`, and `ai_followups`, and can write only through six `kmo_ai` wrappers. It cannot read `system_settings` or `shop_config` because those tables may contain configuration or rollout values.
- The migration removes PUBLIC EXECUTE from every non-extension function in `public` that currently grants it, then grants EXECUTE to every existing non-`pg_*` role except `kmo_summary_ro` and `kmo_assistant`. Changed function signatures are recorded in `kmo_ai.legacy_public_exec`; rollback restores PUBLIC only for those recorded functions. New functions created by `postgres` in `kmo_ai` do not receive PUBLIC EXECUTE by default.
- The wrappers append audit rows in the same transaction. `actor_id` is the unspoofable database `session_user`; caller-supplied `p_actor` is stored as `metadata.actor_claimed`.
- `audit_exec.sql` is a read-only audit of `public` and `kmo_ai` for both roles. `kmo_summary_ro` has no executable functions; `kmo_assistant` has only the six approved `kmo_ai` wrappers. It prints `RED:` with unexpected signatures.
- The roles have no elevated database attributes or memberships. PostgreSQL still allows TEMP objects, large objects, and self-changes to some role settings. The role can set its own `statement_timeout` to `0`; none of these settings grants table writes. PUBLIC large-object access remains an accepted limitation, with no size limit enforced by this migration.

Set role passwords separately after applying the migration, through the owner's approved credential process. The migration intentionally neither creates nor changes a password.

## Portable PostgreSQL 17 test

Run from the repository root:

```powershell
node supabase/tests/kmo-roles/run.mjs
```

The harness uses `D:/AI-Workspace/tools/pg17/pgsql/bin`, creates a disposable cluster under `D:/AI-Workspace/runtime/cache/temp`, and binds PostgreSQL to `127.0.0.1:54331`. It never connects to Supabase or the internet. It generates a random password at runtime, stores it only in a temporary SQL file inside the disposable data directory, switches local TCP auth to SCRAM for role-login checks, passes credentials only through child-process environment variables, and removes the data directory on exit.

The harness verifies both RLS enabled (`orders`) and disabled (`bookings`) tables, least-privilege reads and writes, DDL denials, PUBLIC function revocation and legacy-role preservation, function allowlists, public RPC compatibility, audit attribution and before/after values, actor validation, audit-failure atomicity, idempotent migration and rollback, absent functions/tables/columns, large-object rollback, and the privilege audit. It also applies temporary mutation copies; every mutation must be detected for the harness to exit successfully. Set `KMO_ROLE_REPORT_PATH` to select the report destination; by default it writes under the operating system temporary directory.

## Source functions and stubs

- The actual `public.get_schedule_health()` definition is extracted from `supabase/schedule_rpc.sql` and loaded into the portable cluster.
- The actual `public.get_upcoming_queue_density(date,integer)` definition is loaded from `supabase/migrations/20260815170000_queue_density_rpc.sql`.
- The four public write RPCs (`create_shopee_order`, `create_customer_order`, `update_order_status`, `update_shopee_deadline`), `rebuild_production_schedule()`, and `generate_job_id(text)` are test stubs. The writer stubs model the existing signatures, return JSON containing an order ID, and support a synthetic payload failure. The rebuild stub does not model scheduling behavior. `setup.sql` defines the minimal tables and an audit-failure trigger needed to test the T2 boundary.
- The portable suite therefore proves the role/ACL boundary and wrapper transaction/audit contract. It does not prove the production scheduling algorithms or that the hosted KMO schema matches these fixtures; use `audit_exec.sql` only after the migration is applied to the intended database.

## T3 extension point

Add queue function wrappers under `kmo_ai` following the existing `SECURITY DEFINER` and pinned `search_path` pattern. Grant only the intended wrapper execution to `kmo_assistant` and call `kmo_ai.write_audit` for writes. Update the six-function allowlist and portable tests with the T3 change.
