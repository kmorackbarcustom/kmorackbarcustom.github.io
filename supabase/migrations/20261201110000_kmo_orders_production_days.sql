-- Backup migration: apply only when public.orders.production_days is absent.
-- T3 (20261201120000) writes integer value 1 to this column.
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS production_days integer;
