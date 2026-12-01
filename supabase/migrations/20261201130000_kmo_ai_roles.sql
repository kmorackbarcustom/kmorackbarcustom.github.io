-- KMO least-privilege roles. The schema boundary blocks every current and future
-- object in public without changing any function/table ACL there.
DO $public_owner_precheck$
DECLARE owner_oid oid;
BEGIN
  SELECT nspowner INTO owner_oid FROM pg_catalog.pg_namespace WHERE nspname='public';
  IF owner_oid IS NULL OR (owner_oid <> (SELECT oid FROM pg_catalog.pg_roles WHERE rolname=session_user)
      AND NOT pg_catalog.pg_has_role(session_user,owner_oid,'MEMBER')) THEN
    RAISE EXCEPTION 'KMO role migration requires ownership or owner membership for schema public (current_user=%, owner=%)',
      current_user,coalesce(owner_oid::regrole::text,'missing');
  END IF;
END $public_owner_precheck$;
DO $roles$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_summary_ro') THEN
    CREATE ROLE kmo_summary_ro LOGIN CONNECTION LIMIT 3;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_assistant') THEN
    CREATE ROLE kmo_assistant LOGIN CONNECTION LIMIT 5;
  END IF;
END $roles$;
ALTER ROLE kmo_summary_ro CONNECTION LIMIT 3;
ALTER ROLE kmo_assistant CONNECTION LIMIT 5;
ALTER ROLE kmo_summary_ro SET default_transaction_read_only=on;
ALTER ROLE kmo_summary_ro SET statement_timeout='15s';
ALTER ROLE kmo_summary_ro SET idle_in_transaction_session_timeout='30s';
ALTER ROLE kmo_assistant SET statement_timeout='10s';
ALTER ROLE kmo_assistant SET idle_in_transaction_session_timeout='30s';

CREATE SCHEMA IF NOT EXISTS kmo_ai AUTHORIZATION postgres;
ALTER SCHEMA kmo_ai OWNER TO postgres;
REVOKE ALL ON SCHEMA kmo_ai FROM PUBLIC;
REVOKE CREATE ON SCHEMA kmo_ai FROM kmo_summary_ro,kmo_assistant;
GRANT USAGE ON SCHEMA kmo_ai TO kmo_assistant,kmo_summary_ro;

CREATE TABLE IF NOT EXISTS kmo_ai.public_acl_snapshot(snapshot_id boolean PRIMARY KEY DEFAULT true CHECK(snapshot_id), owner_name text NOT NULL, acl aclitem[]);
ALTER TABLE kmo_ai.public_acl_snapshot OWNER TO postgres;
REVOKE ALL ON kmo_ai.public_acl_snapshot FROM PUBLIC,kmo_summary_ro,kmo_assistant;
CREATE TABLE IF NOT EXISTS kmo_ai.public_usage_grants(role_name text PRIMARY KEY);
ALTER TABLE kmo_ai.public_usage_grants OWNER TO postgres;
REVOKE ALL ON kmo_ai.public_usage_grants FROM PUBLIC,kmo_summary_ro,kmo_assistant;
INSERT INTO kmo_ai.public_acl_snapshot(snapshot_id,owner_name,acl)
SELECT true,r.rolname,n.nspacl FROM pg_catalog.pg_namespace n JOIN pg_catalog.pg_roles r ON r.oid=n.nspowner WHERE n.nspname='public'
ON CONFLICT(snapshot_id) DO NOTHING;

-- Keep effective public.USAGE unchanged for current non-system roles, while new
-- kmo roles and roles created later stay outside the schema until explicitly granted.
DO $public_boundary$
DECLARE r record; target_schema oid;
BEGIN
  SELECT oid INTO target_schema FROM pg_catalog.pg_namespace WHERE nspname='public';
  FOR r IN
    SELECT oid AS role_oid,rolname FROM pg_catalog.pg_roles
    WHERE rolname NOT IN ('kmo_summary_ro','kmo_assistant') AND rolname !~ '^pg_'
      AND has_schema_privilege(pg_roles.oid,'public','USAGE')
  LOOP
    IF NOT EXISTS (
      SELECT 1 FROM aclexplode(coalesce((SELECT nspacl FROM pg_catalog.pg_namespace WHERE oid=target_schema),
                                         acldefault('n',(SELECT nspowner FROM pg_catalog.pg_namespace WHERE oid=target_schema)))) a
      WHERE a.grantee=r.role_oid
        AND a.privilege_type='USAGE'
    ) THEN
      INSERT INTO kmo_ai.public_usage_grants(role_name) VALUES(r.rolname) ON CONFLICT DO NOTHING;
    END IF;
  END LOOP;
  REVOKE USAGE ON SCHEMA public FROM PUBLIC;
  FOR r IN SELECT role_name FROM kmo_ai.public_usage_grants LOOP
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname=r.role_name) THEN
      EXECUTE format('GRANT USAGE ON SCHEMA public TO %I',r.role_name);
    END IF;
  END LOOP;
END $public_boundary$;
REVOKE USAGE,CREATE ON SCHEMA public FROM kmo_summary_ro,kmo_assistant;

-- Simple views owned by postgres are the only public data path for the AI roles.
DO $views$
DECLARE t text; selected_cols text; cols text[] := ARRAY['orders','bookings','customers','holidays','production_allocations','ai_followups'];
BEGIN
  IF to_regclass('public.orders') IS NOT NULL THEN
    SELECT string_agg(format('%I',c),',' ORDER BY ord) INTO selected_cols
    FROM unnest(ARRAY['customer_name','brand','model','items','due_date','status','assigned_mechanic_username','priority','channel','shopee_order_id','created_at']) WITH ORDINALITY u(c,ord)
    WHERE EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name='orders' AND x.column_name=c);
    IF selected_cols IS NOT NULL THEN
      EXECUTE format('CREATE OR REPLACE VIEW kmo_ai.orders_summary AS SELECT %s FROM public.orders',selected_cols);
      ALTER VIEW kmo_ai.orders_summary OWNER TO postgres;
    ELSE RAISE NOTICE 'Skipping public.orders_summary because no approved columns exist'; END IF;
  END IF;
  IF to_regclass('public.bookings') IS NOT NULL THEN
    SELECT string_agg(format('%I',c),',' ORDER BY ord) INTO selected_cols
    FROM unnest(ARRAY['customer_name','brand','model','product','appointment_date','pickup_date','production_status','assigned_mechanic_username','created_at']) WITH ORDINALITY u(c,ord)
    WHERE EXISTS (SELECT 1 FROM information_schema.columns x WHERE x.table_schema='public' AND x.table_name='bookings' AND x.column_name=c);
    IF selected_cols IS NOT NULL THEN
      EXECUTE format('CREATE OR REPLACE VIEW kmo_ai.bookings_summary AS SELECT %s FROM public.bookings',selected_cols);
      ALTER VIEW kmo_ai.bookings_summary OWNER TO postgres;
    ELSE RAISE NOTICE 'Skipping public.bookings_summary because no approved columns exist'; END IF;
  END IF;
  FOREACH t IN ARRAY cols LOOP
    IF to_regclass(format('public.%I',t)) IS NULL THEN
      RAISE NOTICE 'Skipping missing public.%',t;
      CONTINUE;
    END IF;
    EXECUTE format('CREATE OR REPLACE VIEW kmo_ai.%I AS SELECT * FROM public.%I',t,t);
    EXECUTE format('ALTER VIEW kmo_ai.%I OWNER TO postgres',t);
  END LOOP;
END $views$;
DO $view_grants$
DECLARE t text;
BEGIN
  IF to_regclass('kmo_ai.orders_summary') IS NOT NULL THEN GRANT SELECT ON kmo_ai.orders_summary TO kmo_summary_ro,kmo_assistant; END IF;
  IF to_regclass('kmo_ai.bookings_summary') IS NOT NULL THEN GRANT SELECT ON kmo_ai.bookings_summary TO kmo_summary_ro,kmo_assistant; END IF;
  FOREACH t IN ARRAY ARRAY['orders','bookings','customers','holidays','production_allocations','ai_followups'] LOOP
    IF to_regclass(format('kmo_ai.%I',t)) IS NOT NULL THEN EXECUTE format('GRANT SELECT ON kmo_ai.%I TO kmo_assistant',t); END IF;
  END LOOP;
END $view_grants$;

CREATE OR REPLACE FUNCTION kmo_ai.write_audit(p_action text,p_entity_type text,p_entity_id text,p_before jsonb,p_after jsonb,p_actor text,p_meta jsonb)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
BEGIN
  INSERT INTO public.audit_logs(id,actor_id,actor_type,action,entity_type,entity_id,before,after,metadata)
  VALUES(gen_random_uuid(),session_user,'ai_assistant',p_action,p_entity_type,p_entity_id,p_before,p_after,
    coalesce(p_meta,'{}'::jsonb)||jsonb_build_object('db_user',session_user,'actor_claimed',p_actor));
END $fn$;
ALTER FUNCTION kmo_ai.write_audit(text,text,text,jsonb,jsonb,text,jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION kmo_ai.write_audit(text,text,text,jsonb,jsonb,text,jsonb) FROM PUBLIC,kmo_assistant;

CREATE OR REPLACE FUNCTION kmo_ai.create_shopee_order(p_payload jsonb,p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor),'') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  IF length(p_actor)>200 THEN RAISE EXCEPTION 'KMO_AI_ACTOR_INVALID'; END IF;
  v_result:=public.create_shopee_order(p_payload);
  PERFORM kmo_ai.write_audit('create_shopee_order','order',v_result->>'id',NULL,v_result,p_actor,NULL);
  RETURN v_result;
END $fn$;
CREATE OR REPLACE FUNCTION kmo_ai.create_customer_order(p_payload jsonb,p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor),'') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  IF length(p_actor)>200 THEN RAISE EXCEPTION 'KMO_AI_ACTOR_INVALID'; END IF;
  v_result:=public.create_customer_order(p_payload);
  PERFORM kmo_ai.write_audit('create_customer_order','order',v_result->>'id',NULL,v_result,p_actor,NULL);
  RETURN v_result;
END $fn$;
CREATE OR REPLACE FUNCTION kmo_ai.update_order_status(p_order_id uuid,p_status text,p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE v_before jsonb; v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor),'') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  IF length(p_actor)>200 THEN RAISE EXCEPTION 'KMO_AI_ACTOR_INVALID'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
  SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id FOR UPDATE;
  v_result:=public.update_order_status(p_order_id,p_status);
  PERFORM kmo_ai.write_audit('update_order_status','order',p_order_id::text,v_before,v_result,p_actor,NULL);
  RETURN v_result;
END $fn$;
CREATE OR REPLACE FUNCTION kmo_ai.update_shopee_deadline(p_order_id uuid,p_deadline date,p_actor text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
DECLARE v_before jsonb; v_result jsonb;
BEGIN
  IF nullif(btrim(p_actor),'') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  IF length(p_actor)>200 THEN RAISE EXCEPTION 'KMO_AI_ACTOR_INVALID'; END IF;
  PERFORM pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
  SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id FOR UPDATE;
  v_result:=public.update_shopee_deadline(p_order_id,p_deadline);
  PERFORM kmo_ai.write_audit('update_shopee_deadline','order',p_order_id::text,v_before,v_result,p_actor,NULL);
  RETURN v_result;
END $fn$;
CREATE OR REPLACE FUNCTION kmo_ai.get_schedule_health() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$ BEGIN RETURN public.get_schedule_health(); END $fn$;
CREATE OR REPLACE FUNCTION kmo_ai.get_upcoming_queue_density(from_date date,days integer DEFAULT 7)
RETURNS TABLE(work_date date,units numeric,is_over_capacity boolean)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $fn$
BEGIN RETURN QUERY SELECT * FROM public.get_upcoming_queue_density(from_date,days); END $fn$;
ALTER FUNCTION kmo_ai.create_shopee_order(jsonb,text) OWNER TO postgres;
ALTER FUNCTION kmo_ai.create_customer_order(jsonb,text) OWNER TO postgres;
ALTER FUNCTION kmo_ai.update_order_status(uuid,text,text) OWNER TO postgres;
ALTER FUNCTION kmo_ai.update_shopee_deadline(uuid,date,text) OWNER TO postgres;
ALTER FUNCTION kmo_ai.get_schedule_health() OWNER TO postgres;
ALTER FUNCTION kmo_ai.get_upcoming_queue_density(date,integer) OWNER TO postgres;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA kmo_ai FROM PUBLIC;
GRANT EXECUTE ON FUNCTION kmo_ai.create_shopee_order(jsonb,text),kmo_ai.create_customer_order(jsonb,text),kmo_ai.update_order_status(uuid,text,text),kmo_ai.update_shopee_deadline(uuid,date,text),kmo_ai.get_schedule_health(),kmo_ai.get_upcoming_queue_density(date,integer) TO kmo_assistant;
COMMENT ON SCHEMA kmo_ai IS 'T3 queue wrappers must revoke PUBLIC EXECUTE in their own DDL and grant only intended wrappers to kmo_assistant; call kmo_ai.write_audit for writes.';
ALTER ROLE kmo_summary_ro SET search_path='kmo_ai, pg_catalog';
ALTER ROLE kmo_assistant SET search_path='kmo_ai, pg_catalog';

DO $postcondition$
DECLARE bad text[] := ARRAY[]::text[]; r record; role_name text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['kmo_assistant','kmo_summary_ro'] LOOP
    IF has_schema_privilege(role_name,'public','USAGE') THEN bad:=array_append(bad,role_name||' has public.USAGE'); END IF;
    IF has_schema_privilege(role_name,'public','CREATE') THEN bad:=array_append(bad,role_name||' has public.CREATE'); END IF;
    IF has_schema_privilege(role_name,'kmo_ai','CREATE') THEN bad:=array_append(bad,role_name||' has kmo_ai.CREATE'); END IF;
  END LOOP;
  IF EXISTS (SELECT 1 FROM pg_catalog.pg_namespace n CROSS JOIN LATERAL aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a
             WHERE n.nspname='public' AND a.grantee=0 AND a.privilege_type='USAGE') THEN
    bad:=array_append(bad,'PUBLIC retains USAGE on public');
  END IF;
  IF has_function_privilege('kmo_assistant','kmo_ai.write_audit(text,text,text,jsonb,jsonb,text,jsonb)','EXECUTE') THEN
    bad:=array_append(bad,'kmo_assistant has EXECUTE kmo_ai.write_audit');
  END IF;
  FOR r IN SELECT g.role_name AS snap_role FROM kmo_ai.public_usage_grants g
           JOIN pg_catalog.pg_roles p ON p.rolname=g.role_name LOOP
    IF NOT has_schema_privilege(r.snap_role,'public','USAGE') THEN
      bad:=array_append(bad,r.snap_role||' lost snapshotted public.USAGE');
    END IF;
  END LOOP;
  IF cardinality(bad)>0 THEN RAISE EXCEPTION 'KMO role migration post-condition failed: %',array_to_string(bad,'; '); END IF;
END $postcondition$;
