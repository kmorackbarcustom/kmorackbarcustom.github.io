-- Backup tables of deleted bookings hold customer phone numbers, but RLS was off
-- while anon/authenticated had full table grants (reachable via the public REST API).
-- Enable RLS with no policies: anon/authenticated get no rows; service_role and the owner still bypass.
-- No data is changed or removed. Owner GO 2026-12-04 "GO เปิด RLS".
alter table public.bookings_backup_deleted_20261117 enable row level security;
alter table public.bookings_backup_deleted_20261123 enable row level security;
