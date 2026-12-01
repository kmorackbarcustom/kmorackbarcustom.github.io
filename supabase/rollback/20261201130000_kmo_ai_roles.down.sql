-- Remove role-owned objects (including large objects), then their grants.
DO $owned$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_assistant') THEN
    EXECUTE 'REASSIGN OWNED BY kmo_assistant TO postgres';
    EXECUTE 'DROP OWNED BY kmo_assistant';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_summary_ro') THEN
    EXECUTE 'REASSIGN OWNED BY kmo_summary_ro TO postgres';
    EXECUTE 'DROP OWNED BY kmo_summary_ro';
  END IF;
END
$owned$;

DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['orders','bookings','customers','holidays','production_allocations','system_settings','shop_config','ai_followups'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS kmo_summary_ro_select ON public.%I', t);
      EXECUTE format('DROP POLICY IF EXISTS kmo_assistant_select ON public.%I', t);
    END IF;
  END LOOP;
END
$policies$;

DO $legacy_acl$
DECLARE f record; fn regprocedure;
BEGIN
  IF to_regclass('kmo_ai.legacy_public_exec') IS NOT NULL THEN
    FOR f IN SELECT legacy.fn FROM kmo_ai.legacy_public_exec legacy LOOP
      fn := to_regprocedure(f.fn);
      IF fn IS NOT NULL THEN
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC', fn);
      END IF;
    END LOOP;
  END IF;
END
$legacy_acl$;

DO $defaults$
BEGIN
  IF to_regnamespace('kmo_ai') IS NOT NULL THEN
    EXECUTE 'ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA kmo_ai GRANT EXECUTE ON FUNCTIONS TO PUBLIC';
  END IF;
END
$defaults$;
DROP SCHEMA IF EXISTS kmo_ai CASCADE;
DROP ROLE IF EXISTS kmo_assistant;
DROP ROLE IF EXISTS kmo_summary_ro;
