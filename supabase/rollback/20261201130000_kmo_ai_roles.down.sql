DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['orders','bookings','customers','holidays','production_allocations','system_settings','shop_config','ai_followups'] LOOP
    IF to_regclass(format('public.%I', t)) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS kmo_summary_ro_select ON public.%I', t);
      EXECUTE format('DROP POLICY IF EXISTS kmo_assistant_select ON public.%I', t);
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_summary_ro') THEN
        EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM kmo_summary_ro', t);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_assistant') THEN
        EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM kmo_assistant', t);
      END IF;
      IF t = 'orders' THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_summary_ro') THEN
          EXECUTE 'REVOKE ALL (customer_name,brand,model,items,due_date,status,assigned_mechanic_username,priority,channel,shopee_order_id,created_at) ON TABLE public.orders FROM kmo_summary_ro';
        END IF;
      ELSIF t = 'bookings' THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname='kmo_summary_ro') THEN
          EXECUTE 'REVOKE ALL (customer_name,brand,model,product,appointment_date,pickup_date,production_status,assigned_mechanic_username,created_at) ON TABLE public.bookings FROM kmo_summary_ro';
        END IF;
      END IF;
    END IF;
  END LOOP;
END
$policies$;

DO $legacy_acl$
DECLARE f regprocedure;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    to_regprocedure('public.create_shopee_order(jsonb)'),
    to_regprocedure('public.create_customer_order(jsonb)'),
    to_regprocedure('public.update_order_status(uuid,text)'),
    to_regprocedure('public.update_shopee_deadline(uuid,date)'),
    to_regprocedure('public.rebuild_production_schedule()'),
    to_regprocedure('public.generate_job_id(text)')
  ] LOOP
    IF f IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO PUBLIC', f);
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated, service_role, postgres', f);
    END IF;
  END LOOP;
END
$legacy_acl$;

DROP SCHEMA IF EXISTS kmo_ai CASCADE;
DROP ROLE IF EXISTS kmo_assistant;
DROP ROLE IF EXISTS kmo_summary_ro;
