drop trigger if exists new_booking_notification on public.bookings;
drop trigger if exists on_order_ready_line on public.orders;
drop trigger if exists on_shopee_insert_line on public.orders;
drop function if exists public.notify_new_booking();
drop function if exists public.notify_new_order();

create or replace function public.notify_telegram_order()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_secret text;
begin
  select decrypted_secret into v_secret
  from vault.decrypted_secrets
  where name = 'TELEGRAM_NOTIFY_SECRET';

  if v_secret is null or v_secret = '' then
    raise warning 'TELEGRAM_NOTIFY_SECRET missing; order notification skipped';
  else
    perform net.http_post(
      url := 'https://xfhpwxjywqgqefbncumm.supabase.co/functions/v1/telegram-notify',
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-kmo-notify-secret', v_secret),
      body := jsonb_build_object(
        'type', 'INSERT',
        'table', 'orders',
        'record', row_to_json(new)
      )
    );
  end if;

  return new;
exception when others then
  raise warning 'notify_telegram_order failed; order write preserved';
  return new;
end;
$$;
revoke all on function public.notify_telegram_order() from public, anon, authenticated;

drop trigger if exists on_order_insert on public.orders;
drop trigger if exists trigger_order_new_notification on public.orders;
drop trigger if exists on_shopee_insert_telegram on public.orders;
drop trigger if exists on_order_insert_telegram on public.orders;
drop trigger if exists on_order_ready_telegram on public.orders;

create trigger on_order_insert_telegram
after insert on public.orders
for each row
when (
  new.order_id is not null
  and new.start_date is not null
  and new.due_date is not null
)
execute function public.notify_telegram_order();

create trigger on_order_ready_telegram
after update of order_id, start_date, due_date on public.orders
for each row
when (
  new.order_id is not null
  and new.start_date is not null
  and new.due_date is not null
  and (
    old.order_id is null
    or old.due_date is null
    or old.start_date is null
  )
)
execute function public.notify_telegram_order();
