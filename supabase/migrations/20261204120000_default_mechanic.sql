create or replace function public.kmo_assign_default_mechanic()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  mechanic_setting text;
begin
  if nullif(btrim(new.assigned_mechanic_username), '') is not null then
    return new;
  end if;

  if tg_table_name = 'orders' then
    select nullif(btrim(value), '') into mechanic_setting
    from public.system_settings
    where key = 'order_mechanic_default';
  else
    select nullif(btrim(value), '') into mechanic_setting
    from public.system_settings
    where key = 'booking_mechanic_default';
  end if;

  new.assigned_mechanic_username := mechanic_setting;
  return new;
end;
$$;

revoke execute on function public.kmo_assign_default_mechanic() from public;

drop trigger if exists kmo_assign_default_mechanic_before_insert on public.orders;
create trigger kmo_assign_default_mechanic_before_insert
before insert on public.orders
for each row execute function public.kmo_assign_default_mechanic();

drop trigger if exists kmo_assign_default_mechanic_before_insert on public.bookings;
create trigger kmo_assign_default_mechanic_before_insert
before insert on public.bookings
for each row execute function public.kmo_assign_default_mechanic();
