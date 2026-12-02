-- ROLLBACK: restore rebuild_production_schedule() to the definition that was
-- live before 20261202120000_rebuild_keep_manual_dates.sql (pending loop always
-- re-queues forward and overwrites start_date/due_date).

CREATE OR REPLACE FUNCTION public.rebuild_production_schedule()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order public.orders%rowtype;
  v_alloc record;
  v_due date;
  v_changed_count integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));

  -- 🔒 LOCK: ลบเฉพาะ allocation ของออเดอร์ที่จบ/ยกเลิกเท่านั้น (ไม่ลบทั้งระบบ)
  delete from public.production_allocations pa
  where exists (
    select 1 from public.orders o
    where o.id = pa.order_id
      and o.status in ('done', 'completed', 'cancelled', 'canceled')
  );

  -- customer in_progress: เฉพาะตัวที่ยังไม่มี allocation
  for v_order in
    select o.*
    from public.orders o
    where o.status = 'in_progress'
      and coalesce(o.channel, '') <> 'Shopee'
      and coalesce(o.priority, '') <> 'shopee'
      and not exists (select 1 from public.production_allocations pa where pa.order_id = o.id)
    order by o.created_at, o.id
  loop
    if v_order.start_date is not null and v_order.due_date is not null and v_order.due_date >= v_order.start_date then
      for v_due in
        select generate_series(v_order.start_date, v_order.due_date, interval '1 day')::date
      loop
        insert into public.production_allocations (order_id, work_date, units, source)
        values (v_order.id, v_due, public.kmo_daily_allocation_units(v_order.unit), 'customer')
        on conflict (order_id, work_date)
        do update set units = excluded.units;
      end loop;
    elsif v_order.due_date is not null then
      begin
        select *
          into v_alloc
        from public.kmo_allocate_backward(
          v_order.id,
          v_order.unit,
          v_order.due_date,
          'customer'
        );
        update public.orders
          set start_date = v_alloc.start_date,
              due_date = v_alloc.due_date
        where id = v_order.id;
      exception when others then
        raise notice 'rebuild_production_schedule: skipping stale in_progress order % (due_date % already past, cannot backward-allocate) - left untouched', v_order.id, v_order.due_date;
      end;
    end if;
  end loop;

  -- pending customer: เฉพาะตัวที่ยังไม่มี allocation
  for v_order in
    select o.*
    from public.orders o
    where o.status = 'pending'
      and coalesce(o.channel, '') <> 'Shopee'
      and coalesce(o.priority, '') <> 'shopee'
      and not exists (select 1 from public.production_allocations pa where pa.order_id = o.id)
    order by o.created_at, o.id
  loop
    select *
      into v_alloc
    from public.kmo_allocate_forward(
      v_order.id,
      v_order.unit,
      public.kmo_today() + 1
    );

    if v_order.start_date is distinct from v_alloc.start_date
       or v_order.due_date is distinct from v_alloc.due_date then
      update public.orders
        set start_date = v_alloc.start_date,
            due_date = v_alloc.due_date
      where id = v_order.id;
      v_changed_count := v_changed_count + 1;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'changed_count', v_changed_count);
end;
$function$;
