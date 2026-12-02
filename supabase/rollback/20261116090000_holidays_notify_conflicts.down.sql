-- Phase A targeted down only. Do not use this file to roll back Phase B
-- migration 20261201090000_kmo_notify_and_schedule_guards.sql.
-- Applying this file removes the Phase A holiday notification trigger and
-- function, so Phase A holiday notifications will stop until restored.
-- Targeted down for the holidays_notify_conflicts component from
-- supabase/migrations/20261116090000_booking_rpc_hardening.sql:245-276
-- This removes the trigger and function introduced/replaced by that component.
-- WARNING: the holidays trigger is used by Phase A; applying this also disables
-- Phase A holiday conflict notifications until the trigger is deliberately restored.

DROP TRIGGER IF EXISTS holidays_notify_conflicts ON public.holidays;
DROP FUNCTION IF EXISTS public.holidays_notify_conflicts();
