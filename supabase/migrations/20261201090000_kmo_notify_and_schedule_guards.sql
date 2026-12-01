-- Local candidate only. Before applying, store TELEGRAM_NOTIFY_SECRET in Supabase Vault.
CREATE TABLE IF NOT EXISTS public.kmo_schedule_runs (
  function_name text NOT NULL CHECK (function_name IN ('morning-summary', 'daily-summary', 'pickup-reminder')),
  run_date date NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (function_name, run_date)
);
ALTER TABLE public.kmo_schedule_runs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.kmo_schedule_runs FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.claim_kmo_schedule_run(p_function_name text, p_run_date date)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF p_function_name NOT IN ('morning-summary', 'daily-summary', 'pickup-reminder') OR p_run_date IS NULL THEN
    RETURN false;
  END IF;
  INSERT INTO public.kmo_schedule_runs(function_name, run_date)
  VALUES (p_function_name, p_run_date)
  ON CONFLICT (function_name, run_date) DO NOTHING;
  RETURN FOUND;
END
$function$;
REVOKE ALL ON FUNCTION public.claim_kmo_schedule_run(text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_kmo_schedule_run(text, date) TO service_role;

CREATE OR REPLACE FUNCTION public.release_kmo_schedule_run(p_function_name text, p_run_date date)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
BEGIN
  IF p_function_name IN ('morning-summary', 'daily-summary', 'pickup-reminder') AND p_run_date IS NOT NULL THEN
    DELETE FROM public.kmo_schedule_runs WHERE function_name = p_function_name AND run_date = p_run_date;
  END IF;
END
$function$;
REVOKE ALL ON FUNCTION public.release_kmo_schedule_run(text, date) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.release_kmo_schedule_run(text, date) TO service_role;

-- Keep the trigger targets, but require the secret supplied from Vault on each request.
CREATE OR REPLACE FUNCTION public.holidays_notify_conflicts()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_conflicts jsonb;
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'TELEGRAM_NOTIFY_SECRET';
  IF v_secret IS NULL OR v_secret = '' THEN
    RAISE WARNING 'TELEGRAM_NOTIFY_SECRET missing; holiday notification skipped';
  END IF;
  SELECT jsonb_agg(jsonb_build_object(
    'job_id', b.job_id, 'customer_name', b.customer_name, 'brand', b.brand, 'model', b.model,
    'appointment_date', b.appointment_date, 'pickup_date', b.pickup_date,
    'hit', CASE WHEN b.appointment_date = NEW.date AND b.pickup_date = NEW.date THEN 'both'
                WHEN b.appointment_date = NEW.date THEN 'appointment' ELSE 'pickup' END
  )) INTO v_conflicts
  FROM public.bookings b
  WHERE public.booking_uses_slot(b.queue_status, b.production_status)
    AND (b.appointment_date = NEW.date OR b.pickup_date = NEW.date);
  IF v_conflicts IS NOT NULL AND v_secret IS NOT NULL AND v_secret <> '' THEN
    PERFORM net.http_post(
      url := 'https://xfhpwxjywqgqefbncumm.supabase.co/functions/v1/telegram-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-kmo-notify-secret', v_secret),
      body := jsonb_build_object('type', 'HOLIDAY_CONFLICT', 'table', 'holidays',
        'record', row_to_json(NEW), 'bookings', v_conflicts)
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'holidays_notify_conflicts failed; holiday write preserved';
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.notify_telegram_booking()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'TELEGRAM_NOTIFY_SECRET';
  IF v_secret IS NULL OR v_secret = '' THEN
    RAISE WARNING 'TELEGRAM_NOTIFY_SECRET missing; booking notification skipped';
  ELSE
    PERFORM net.http_post(
      url := 'https://xfhpwxjywqgqefbncumm.supabase.co/functions/v1/telegram-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-kmo-notify-secret', v_secret),
      body := jsonb_build_object('type', 'INSERT', 'table', 'bookings', 'record', row_to_json(NEW))
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_telegram_booking failed; booking write preserved';
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION public.notify_telegram_order()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER
SET search_path = public, pg_temp
AS $function$
DECLARE
  v_secret text;
BEGIN
  SELECT decrypted_secret INTO v_secret
  FROM vault.decrypted_secrets
  WHERE name = 'TELEGRAM_NOTIFY_SECRET';
  IF v_secret IS NULL OR v_secret = '' THEN
    RAISE WARNING 'TELEGRAM_NOTIFY_SECRET missing; order notification skipped';
  ELSE
    PERFORM net.http_post(
      url := 'https://xfhpwxjywqgqefbncumm.supabase.co/functions/v1/telegram-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-kmo-notify-secret', v_secret),
      body := jsonb_build_object('type', 'INSERT', 'table', 'orders', 'record', row_to_json(NEW))
    );
  END IF;
  RETURN NEW;
EXCEPTION WHEN OTHERS THEN
  RAISE WARNING 'notify_telegram_order failed; order write preserved';
  RETURN NEW;
END
$function$;

REVOKE ALL ON FUNCTION public.holidays_notify_conflicts(), public.notify_telegram_booking(), public.notify_telegram_order() FROM PUBLIC, anon, authenticated;
