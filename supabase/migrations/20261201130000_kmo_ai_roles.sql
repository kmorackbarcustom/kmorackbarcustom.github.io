-- Least-privilege database roles and audited AI write wrappers for KMO.
-- LOGIN roles are deliberately created without passwords. Set credentials separately.

DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'kmo_summary_ro') THEN
    CREATE ROLE kmo_summary_ro LOGIN CONNECTION LIMIT 3;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'kmo_assistant') THEN
    CREATE ROLE kmo_assistant LOGIN CONNECTION LIMIT 5;
  END IF;
END
$roles$;

ALTER ROLE kmo_summary_ro CONNECTION LIMIT 3;
ALTER ROLE kmo_assistant CONNECTION LIMIT 5;
ALTER ROLE kmo_summary_ro SET default_transaction_read_only = on;
ALTER ROLE kmo_summary_ro SET statement_timeout = '15s';
ALTER ROLE kmo_summary_ro SET idle_in_transaction_session_timeout = '30s';
ALTER ROLE kmo_assistant SET statement_timeout = '10s';
ALTER ROLE kmo_assistant SET idle_in_transaction_session_timeout = '30s';

-- Remove inherited direct memberships if these role names existed before this migration.
DO $memberships$
DECLARE m record;
BEGIN
  FOR m IN
    SELECT granted.rolname AS granted_role, member.rolname AS member_role
    FROM pg_catalog.pg_auth_members am
    JOIN pg_catalog.pg_roles granted ON granted.oid = am.roleid
    JOIN pg_catalog.pg_roles member ON member.oid = am.member
    WHERE member.rolname IN ('kmo_summary_ro', 'kmo_assistant')
  LOOP
    EXECUTE format('REVOKE %I FROM %I', m.granted_role, m.member_role);
  END LOOP;
END
$memberships$;

REVOKE CREATE ON SCHEMA public FROM kmo_summary_ro, kmo_assistant;

DO $table_grants$
DECLARE
  t text;
  col text;
  summary_orders text[] := ARRAY['customer_name','brand','model','items','due_date','status','assigned_mechanic_username','priority','channel','shopee_order_id','created_at'];
  summary_bookings text[] := ARRAY['customer_name','brand','model','product','appointment_date','pickup_date','production_status','assigned_mechanic_username','created_at'];
  assistant_tables text[] := ARRAY['orders','bookings','customers','holidays','production_allocations','ai_followups'];
BEGIN
  FOREACH t IN ARRAY ARRAY['orders','bookings','customers','holidays','production_allocations','system_settings','shop_config','ai_followups'] LOOP
    IF to_regclass(format('public.%I', t)) IS NULL THEN
      RAISE NOTICE 'Skipping missing table public.%', t;
      CONTINUE;
    END IF;

    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM kmo_summary_ro, kmo_assistant', t);
    EXECUTE format('DROP POLICY IF EXISTS kmo_summary_ro_select ON public.%I', t);
    EXECUTE format('DROP POLICY IF EXISTS kmo_assistant_select ON public.%I', t);
    IF t IN ('orders','bookings') THEN
      IF t = 'orders' THEN
        FOREACH col IN ARRAY summary_orders LOOP
          IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t AND c.column_name=col) THEN
            EXECUTE format('REVOKE ALL (%I) ON TABLE public.%I FROM kmo_summary_ro', col, t);
          END IF;
        END LOOP;
      ELSE
        FOREACH col IN ARRAY summary_bookings LOOP
          IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t AND c.column_name=col) THEN
            EXECUTE format('REVOKE ALL (%I) ON TABLE public.%I FROM kmo_summary_ro', col, t);
          END IF;
        END LOOP;
      END IF;
      IF t = 'orders' THEN
        FOREACH col IN ARRAY summary_orders LOOP
          IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t AND c.column_name=col) THEN
            EXECUTE format('GRANT SELECT (%I) ON TABLE public.%I TO kmo_summary_ro', col, t);
          ELSE
            RAISE NOTICE 'Skipping missing column public.%.%', t, col;
          END IF;
        END LOOP;
      ELSE
        FOREACH col IN ARRAY summary_bookings LOOP
          IF EXISTS (SELECT 1 FROM information_schema.columns c WHERE c.table_schema='public' AND c.table_name=t AND c.column_name=col) THEN
            EXECUTE format('GRANT SELECT (%I) ON TABLE public.%I TO kmo_summary_ro', col, t);
          ELSE
            RAISE NOTICE 'Skipping missing column public.%.%', t, col;
          END IF;
        END LOOP;
      END IF;
      EXECUTE format('CREATE POLICY kmo_summary_ro_select ON public.%I FOR SELECT TO kmo_summary_ro USING (true)', t);
      EXECUTE format('CREATE POLICY kmo_assistant_select ON public.%I FOR SELECT TO kmo_assistant USING (true)', t);
    END IF;

    IF t = ANY(assistant_tables) THEN
      EXECUTE format('GRANT SELECT ON TABLE public.%I TO kmo_assistant', t);
      IF t NOT IN ('orders','bookings') THEN
        EXECUTE format('CREATE POLICY kmo_assistant_select ON public.%I FOR SELECT TO kmo_assistant USING (true)', t);
      END IF;
    END IF;
  END LOOP;
END
$table_grants$;

CREATE SCHEMA IF NOT EXISTS kmo_ai AUTHORIZATION postgres;
ALTER SCHEMA kmo_ai OWNER TO postgres;
REVOKE ALL ON SCHEMA kmo_ai FROM PUBLIC;
REVOKE CREATE ON SCHEMA kmo_ai FROM kmo_summary_ro, kmo_assistant;
GRANT USAGE ON SCHEMA kmo_ai TO kmo_assistant;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA kmo_ai REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

CREATE TABLE IF NOT EXISTS kmo_ai.legacy_public_exec (
  fn text PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE kmo_ai.legacy_public_exec OWNER TO postgres;
REVOKE ALL ON TABLE kmo_ai.legacy_public_exec FROM PUBLIC, kmo_summary_ro, kmo_assistant;

CREATE OR REPLACE FUNCTION kmo_ai.write_audit(
  p_action text, p_entity_type text, p_entity_id text, p_before jsonb,
  p_after jsonb, p_actor text, p_meta jsonb
) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
BEGIN
  INSERT INTO public.audit_logs (id, actor_id, actor_type, action, entity_type, entity_id, before, after, metadata)
  VALUES (gen_random_uuid(), session_user, 'ai_assistant', p_action, p_entity_type, p_entity_id,
          p_before, p_after, coalesce(p_meta, '{}'::jsonb) || jsonb_build_object('db_user', session_user, 'actor_claimed', p_actor));
END
$function$;
REVOKE ALL ON FUNCTION kmo_ai.write_audit(text,text,text,jsonb,jsonb,text,jsonb) FROM PUBLIC, kmo_assistant;

CREATE OR REPLACE FUNCTION kmo_ai.create_shopee_order(p_payload jsonb, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor), '') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  v_result := public.create_shopee_order(p_payload);
  PERFORM kmo_ai.write_audit('create_shopee_order','order',v_result->>'id',NULL,v_result,p_actor,NULL);
  RETURN v_result;
END
$function$;

CREATE OR REPLACE FUNCTION kmo_ai.create_customer_order(p_payload jsonb, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor), '') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  v_result := public.create_customer_order(p_payload);
  PERFORM kmo_ai.write_audit('create_customer_order','order',v_result->>'id',NULL,v_result,p_actor,NULL);
  RETURN v_result;
END
$function$;

CREATE OR REPLACE FUNCTION kmo_ai.update_order_status(p_order_id uuid, p_status text, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_before jsonb; v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor), '') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id;
  v_result := public.update_order_status(p_order_id,p_status);
  PERFORM kmo_ai.write_audit('update_order_status','order',p_order_id::text,v_before,v_result,p_actor,NULL);
  RETURN v_result;
END
$function$;

CREATE OR REPLACE FUNCTION kmo_ai.update_shopee_deadline(p_order_id uuid, p_deadline date, p_actor text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$
DECLARE v_before jsonb; v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor), '') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id;
  v_result := public.update_shopee_deadline(p_order_id,p_deadline);
  PERFORM kmo_ai.write_audit('update_shopee_deadline','order',p_order_id::text,v_before,v_result,p_actor,NULL);
  RETURN v_result;
END
$function$;

CREATE OR REPLACE FUNCTION kmo_ai.get_schedule_health()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $function$ BEGIN RETURN public.get_schedule_health(); END $function$;

CREATE OR REPLACE FUNCTION kmo_ai.get_upcoming_queue_density(from_date date, days integer DEFAULT 7)
RETURNS TABLE(work_date date, units numeric, is_over_capacity boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $function$ BEGIN RETURN QUERY SELECT * FROM public.get_upcoming_queue_density(from_date, days); END $function$;

-- ฟังก์ชันคิวของ T3 เพิ่ม wrapper ใน kmo_ai ด้วยรูปแบบเดียวกัน แล้ว GRANT EXECUTE ให้ kmo_assistant + เรียก kmo_ai.write_audit
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA kmo_ai FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kmo_ai.create_shopee_order(jsonb,text), kmo_ai.create_customer_order(jsonb,text),
  kmo_ai.update_order_status(uuid,text,text), kmo_ai.update_shopee_deadline(uuid,date,text),
  kmo_ai.get_schedule_health(), kmo_ai.get_upcoming_queue_density(date,integer) TO kmo_assistant;

DO $legacy_acl$
DECLARE f record; r record;
BEGIN
  FOR f IN
    SELECT p.oid, p.oid::regprocedure::text AS fn
    FROM pg_catalog.pg_proc p
    JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
    WHERE n.nspname='public'
      AND EXISTS (
        SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f',p.proowner))) a
        WHERE a.grantee=0 AND a.privilege_type='EXECUTE'
      )
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.pg_depend d
        WHERE d.classid='pg_catalog.pg_proc'::regclass AND d.objid=p.oid AND d.deptype='e'
      )
  LOOP
    INSERT INTO kmo_ai.legacy_public_exec(fn) VALUES (f.fn) ON CONFLICT (fn) DO NOTHING;
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', f.oid::regprocedure);
    FOR r IN SELECT rolname FROM pg_catalog.pg_roles
      WHERE rolname NOT IN ('kmo_summary_ro','kmo_assistant') AND rolname !~ '^pg_'
    LOOP
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', f.oid::regprocedure, r.rolname);
    END LOOP;
  END LOOP;
END
$legacy_acl$;
