SET ROLE migrator;
CREATE SCHEMA extensions;
CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;
CREATE SCHEMA test_support;
GRANT USAGE ON SCHEMA test_support TO postgres;
CREATE TABLE public.orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_name text, contact text, phone text,
  brand text, model text, items jsonb, due_date date, status text, assigned_mechanic_username text,
  priority text, channel text, shopee_order_id text, created_at timestamptz DEFAULT now(),
  shopee_deadline date, order_id text, start_date date, unit numeric, secret_token text
);
CREATE TABLE public.bookings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_name text, brand text, model text,
  product text, appointment_date date, pickup_date date, production_status text,
  assigned_mechanic_username text, created_at timestamptz DEFAULT now(), phone text
);
CREATE TABLE public.customers (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, phone text, email text);
CREATE TABLE public.holidays (date date PRIMARY KEY, reason text);
CREATE TABLE public.production_allocations (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), work_date date, units numeric, source text);
CREATE TABLE public.system_settings (key text PRIMARY KEY, value jsonb);
CREATE TABLE public.shop_config (id integer PRIMARY KEY, config jsonb);
CREATE TABLE public.ai_followups (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), customer_id uuid, due_at timestamptz, state text);
CREATE TABLE public.audit_logs (
  id uuid PRIMARY KEY, actor_id text, actor_type text NOT NULL, action text NOT NULL,
  entity_type text NOT NULL, entity_id text NOT NULL, before jsonb, after jsonb,
  metadata jsonb, timestamp timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.line_inbox_messages (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), message text, token text);
CREATE TABLE test_support.audit_switch (fail boolean NOT NULL DEFAULT false);
INSERT INTO test_support.audit_switch VALUES(false);
GRANT SELECT ON test_support.audit_switch TO postgres;
CREATE FUNCTION test_support.fail_audit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (SELECT fail FROM test_support.audit_switch) THEN RAISE EXCEPTION 'TEST_AUDIT_FAILURE'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER fail_audit BEFORE INSERT ON public.audit_logs FOR EACH ROW EXECUTE FUNCTION test_support.fail_audit();
ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.line_inbox_messages ENABLE ROW LEVEL SECURITY;

CREATE FUNCTION public.create_shopee_order(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_id uuid; v_row jsonb;
BEGIN
  IF p_payload->>'force_error'='true' THEN RAISE EXCEPTION 'TEST_BAD_PAYLOAD'; END IF;
  INSERT INTO public.orders(customer_name,brand,model,items,due_date,status,priority,channel,shopee_order_id,shopee_deadline,order_id)
  VALUES(p_payload->>'customer_name',p_payload->>'brand',p_payload->>'model',coalesce(p_payload->'items','[]'),
    nullif(p_payload->>'shopee_deadline','')::date,'pending','shopee','Shopee',p_payload->>'shopee_order_id',
    nullif(p_payload->>'shopee_deadline','')::date,coalesce(p_payload->>'order_id','SHP-TEST')) RETURNING id INTO v_id;
  SELECT to_jsonb(o) INTO v_row FROM public.orders o WHERE o.id=v_id;
  RETURN jsonb_build_object('id',v_id,'order_id',v_row->>'order_id','due_date',v_row->'due_date');
END $$;
CREATE FUNCTION public.create_customer_order(p_payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_id uuid;
BEGIN
  IF p_payload->>'force_error'='true' THEN RAISE EXCEPTION 'TEST_BAD_PAYLOAD'; END IF;
  INSERT INTO public.orders(customer_name,brand,model,items,due_date,status,priority,channel,order_id)
  VALUES(p_payload->>'customer_name',p_payload->>'brand',p_payload->>'model',coalesce(p_payload->'items','[]'),
    nullif(p_payload->>'due_date','')::date,'pending','normal','customer',coalesce(p_payload->>'order_id','ORD-TEST')) RETURNING id INTO v_id;
  RETURN jsonb_build_object('id',v_id,'order_id',(SELECT order_id FROM public.orders WHERE id=v_id));
END $$;
CREATE FUNCTION public.update_order_status(p_order_id uuid,p_status text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_row public.orders%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
  UPDATE public.orders SET status=p_status WHERE id=p_order_id RETURNING * INTO v_row;
  IF NOT FOUND THEN RAISE EXCEPTION 'Order not found'; END IF;
  RETURN jsonb_build_object('id',v_row.id,'status',v_row.status,'order_id',v_row.order_id);
END $$;
CREATE FUNCTION public.update_shopee_deadline(p_order_id uuid,p_deadline date) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
DECLARE v_row public.orders%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
  UPDATE public.orders SET shopee_deadline=p_deadline,due_date=p_deadline WHERE id=p_order_id RETURNING * INTO v_row;
  IF NOT FOUND THEN RAISE EXCEPTION 'Shopee order not found'; END IF;
  RETURN jsonb_build_object('id',v_row.id,'shopee_deadline',v_row.shopee_deadline,'due_date',v_row.due_date);
END $$;
CREATE FUNCTION public.rebuild_production_schedule() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT '{"ok":true}'::jsonb $$;
CREATE FUNCTION public.generate_job_id(p_platform text) RETURNS text
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT 'TEST-'||p_platform $$;
CREATE FUNCTION public.get_schedule_health() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=public,pg_temp AS $$ SELECT '[]'::jsonb $$;
-- Deliberately PUBLIC-executable SECURITY DEFINER fixtures model functions
-- created outside migrations. They must be included by the R1/R2 ACL sweep.
CREATE FUNCTION public.update_shop_config_setting(p_key text,p_value text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN INSERT INTO public.system_settings(key,value) VALUES(p_key,to_jsonb(p_value))
  ON CONFLICT(key) DO UPDATE SET value=excluded.value; END $$;
CREATE FUNCTION public.fixture_write_orders() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN INSERT INTO public.orders(customer_name) VALUES('public-definer-fixture'); END $$;
CREATE FUNCTION public.fixture_write_settings() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path=public,pg_temp AS $$
BEGIN INSERT INTO public.system_settings(key,value) VALUES('fixture','true'::jsonb); END $$;
CREATE FUNCTION public.get_upcoming_queue_density(from_date date, days integer DEFAULT 7)
RETURNS TABLE(work_date date,units numeric,is_over_capacity boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=public,pg_temp AS $$
  SELECT d::date,0::numeric,false FROM generate_series(from_date,from_date+(days-1),interval '1 day') d
$$;

CREATE TABLE public._t2_missing_marker (x integer);
DROP TABLE public._t2_missing_marker;
CREATE ROLE anon LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE authenticated LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE supabase_admin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE supabase_auth_admin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE legacy_custom LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE authenticator NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE;
GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role,supabase_admin,supabase_auth_admin,legacy_custom;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon,authenticated,service_role,supabase_admin,supabase_auth_admin,legacy_custom,postgres;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO PUBLIC;
REVOKE UPDATE,DELETE ON public.audit_logs FROM anon,authenticated,service_role;
