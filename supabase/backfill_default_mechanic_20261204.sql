update public.orders
set assigned_mechanic_username = nullif(btrim((
  select value from public.system_settings where key = 'order_mechanic_default'
)), '')
where nullif(btrim(assigned_mechanic_username), '') is null
  and nullif(btrim((select value from public.system_settings where key = 'order_mechanic_default')), '') is not null
  and not (lower(coalesce(status, '')) like any (array[
    '%เสร็จ%', '%done%', '%completed%', '%ยกเลิก%', '%cancel%', '%ส่งมอบ%', '%delivered%',
    '%ไม่มาตามนัด%', '%ยังไม่มา%', '%no_show%'
  ]));

update public.bookings
set assigned_mechanic_username = nullif(btrim((
  select value from public.system_settings where key = 'booking_mechanic_default'
)), '')
where nullif(btrim(assigned_mechanic_username), '') is null
  and nullif(btrim((select value from public.system_settings where key = 'booking_mechanic_default')), '') is not null
  and not (lower(coalesce(production_status, '')) like any (array[
    '%เสร็จ%', '%done%', '%completed%', '%ยกเลิก%', '%cancel%', '%ส่งมอบ%', '%delivered%',
    '%ไม่มาตามนัด%', '%ยังไม่มา%', '%no_show%'
  ]));
