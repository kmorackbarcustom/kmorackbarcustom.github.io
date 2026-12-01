-- Roll back Phase B only: 20261201090000_kmo_notify_and_schedule_guards.sql.
-- Target state: schema immediately after Phase A
-- (20261116090000_booking_rpc_hardening.sql), before Phase B.
--
-- N3 prerequisite: pause/disable every cron job that calls schedule functions
-- before applying this down. Also deploy/restore schedule function versions
-- that do not call claim_kmo_schedule_run, or keep those cron jobs paused until
-- that is true. Do not drop the claim RPCs/table while a deployed function can
-- still call them.
--
-- Definition sources for the pre-Phase-B state:
-- - holidays_notify_conflicts():
--   supabase/migrations/20261116090000_booking_rpc_hardening.sql:245-276
-- - notify_telegram_booking() and notify_telegram_order():
--   supabase/baseline/live-20261115/functions.sql, function blocks recorded
--   by the baseline manifest. Phase A does not replace these functions.
-- - notification triggers: supabase/baseline/live-20261115/triggers.sql.
--   Phase B does not create, replace, alter, or drop triggers, so their Phase A
--   definitions remain in place; this down intentionally leaves them intact.
--
-- Before any real deployment, compare these definitions and ACLs with the
-- live capture required by runbook v3 §3.0.3. If live differs, do not apply
-- this file unchanged; reconcile it to the captured pre-B state and review it.

-- Restore the Phase-A holiday notification function. Phase A revoked public
-- execution, and Phase B preserved that ACL while replacing the definition.
CREATE OR REPLACE FUNCTION public.holidays_notify_conflicts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_conflicts jsonb;
BEGIN
  SELECT jsonb_agg(jsonb_build_object(
    'job_id', b.job_id, 'customer_name', b.customer_name, 'brand', b.brand, 'model', b.model,
    'appointment_date', b.appointment_date, 'pickup_date', b.pickup_date,
    'hit', CASE WHEN b.appointment_date = NEW.date AND b.pickup_date = NEW.date THEN 'both'
                WHEN b.appointment_date = NEW.date THEN 'appointment' ELSE 'pickup' END
  )) INTO v_conflicts
  FROM public.bookings b
  WHERE public.booking_uses_slot(b.queue_status, b.production_status)
    AND (b.appointment_date = NEW.date OR b.pickup_date = NEW.date);
  IF v_conflicts IS NOT NULL THEN
    PERFORM net.http_post(
      url := 'https://xfhpwxjywqgqefbncumm.supabase.co/functions/v1/telegram-notify',
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object('type', 'HOLIDAY_CONFLICT', 'table', 'holidays',
        'record', row_to_json(NEW), 'bookings', v_conflicts)
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END
$function$;
REVOKE ALL ON FUNCTION public.holidays_notify_conflicts()
  FROM PUBLIC, anon, authenticated;

-- Restore both notification functions to their committed pre-B baseline.
CREATE OR REPLACE FUNCTION public.notify_telegram_booking()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
BEGIN
  PERFORM net.http_post(
    url     := 'https://xfhpwxjywqgqefbncumm.supabase.co/functions/v1/telegram-notify',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body    := json_build_object(
                 'type',   'INSERT',
                 'table',  'bookings',
                 'record', row_to_json(NEW)
               )::jsonb
  );
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION public.notify_telegram_booking() FROM service_role;
GRANT EXECUTE ON FUNCTION public.notify_telegram_booking()
  TO PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.notify_telegram_order()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
AS $function$
begin
  perform net.http_post(
    url := 'https://xfhpwxjywqgqefbncumm.supabase.co/functions/v1/telegram-notify',
    headers := '{"Content-Type": "application/json"}'::jsonb,
    body := json_build_object(
      'type', 'INSERT',
      'table', 'orders',
      'record', row_to_json(new)
    )::jsonb
  );

  return new;
exception when others then
  return new;
end;
$function$;
REVOKE ALL ON FUNCTION public.notify_telegram_order() FROM service_role;
GRANT EXECUTE ON FUNCTION public.notify_telegram_order()
  TO PUBLIC, anon, authenticated, service_role;

-- Remove only the objects introduced by Phase B. Drop RPCs before their table.
DROP FUNCTION IF EXISTS public.release_kmo_schedule_run(text, date);
DROP FUNCTION IF EXISTS public.claim_kmo_schedule_run(text, date);
DROP TABLE IF EXISTS public.kmo_schedule_runs;
