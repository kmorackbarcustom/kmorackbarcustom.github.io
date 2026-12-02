-- Restore definitions captured from the read-only production reference.

CREATE OR REPLACE FUNCTION public.create_customer_order(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_order public.orders%rowtype;
begin
  perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));

  v_id := public.kmo_insert_order_from_payload(p_payload, false);
  perform public.rebuild_production_schedule();

  select * into v_order from public.orders where id = v_id;
  if nullif(v_order.order_id, '') is null then
    raise exception 'Order ID was not generated';
  end if;

  return jsonb_build_object(
    'id', v_order.id,
    'order_id', v_order.order_id,
    'start_date', v_order.start_date,
    'due_date', v_order.due_date
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.create_shopee_order(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_order public.orders%rowtype;
begin
  perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));

  if nullif(p_payload->>'shopee_deadline', '') is null then
    raise exception 'Shopee deadline is required';
  end if;

  v_id := public.kmo_insert_order_from_payload(
    p_payload || jsonb_build_object('channel', 'Shopee', 'priority', 'shopee', 'status', 'pending'),
    true
  );

  -- 🔒 LOCK: ไม่เรียก rebuild_production_schedule() — คิวจัดมือโดย Mark-1 หลังเช็ค
  select * into v_order from public.orders where id = v_id;
  return jsonb_build_object(
    'id', v_order.id,
    'order_id', v_order.order_id,
    'start_date', v_order.start_date,
    'due_date', v_order.due_date,
    'shopee_deadline', v_order.shopee_deadline
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.update_shopee_deadline(p_order_id uuid, p_deadline date)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order public.orders%rowtype;
begin
  perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));

  update public.orders
    set shopee_deadline = p_deadline,
        due_date = p_deadline,
        priority = 'shopee',
        channel = 'Shopee'
  where id = p_order_id
  returning * into v_order;

  if not found then
    raise exception 'Shopee order not found';
  end if;

  perform public.rebuild_production_schedule();
  select * into v_order from public.orders where id = p_order_id;

  return jsonb_build_object(
    'id', v_order.id,
    'order_id', v_order.order_id,
    'start_date', v_order.start_date,
    'due_date', v_order.due_date,
    'shopee_deadline', v_order.shopee_deadline
  );
end;
$function$
;

CREATE OR REPLACE FUNCTION public.kmo_day_has_capacity(p_day date, p_units numeric)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce((select sum(pa.units) from public.production_allocations pa where pa.work_date = p_day), 0) + p_units <= 3.0;
$function$
;

CREATE OR REPLACE FUNCTION public.get_schedule_health()
 RETURNS jsonb
 LANGUAGE sql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'work_date', work_date,
      'total_units', total_units,
      'shopee_units', shopee_units,
      'customer_units', customer_units,
      'over_units', greatest(0, total_units - 2.5),
      'reason', case
        when shopee_units > 2.5 then 'shopee_over_capacity'
        else 'over_capacity'
      end
    )
    order by work_date
  ), '[]'::jsonb)
  from (
    select
      work_date,
      sum(units)::numeric(6,2) as total_units,
      sum(units) filter (where source = 'shopee')::numeric(6,2) as shopee_units,
      sum(units) filter (where source = 'customer')::numeric(6,2) as customer_units
    from public.production_allocations
    group by work_date
    having sum(units) > 2.5
  ) x;
$function$
;

CREATE OR REPLACE FUNCTION public.get_upcoming_queue_density(from_date date, days integer DEFAULT 7)
 RETURNS TABLE(work_date date, units numeric, is_over_capacity boolean)
 LANGUAGE sql
 STABLE
AS $function$
  select
    d::date as work_date,
    coalesce(sum(pa.units), 0)::numeric(6,2) as units,
    coalesce(sum(pa.units), 0) > 2.5 as is_over_capacity
  from generate_series(from_date, from_date + (days - 1), interval '1 day') d
  left join public.production_allocations pa on pa.work_date = d::date
  group by d
  order by d;
$function$
;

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
    if v_order.start_date is not null and v_order.due_date is not null and v_order.due_date >= v_order.start_date then
      -- มีวันเริ่ม+วันครบที่ตั้งไว้แล้ว: เคารพวันที่เดิม สร้างแค่ allocation ตามช่วงนั้น ไม่เรียก forward ไม่เขียนวันทับ
      for v_due in
        select generate_series(v_order.start_date, v_order.due_date, interval '1 day')::date
      loop
        insert into public.production_allocations (order_id, work_date, units, source)
        values (v_order.id, v_due, public.kmo_daily_allocation_units(v_order.unit), 'customer')
        on conflict (order_id, work_date)
        do update set units = excluded.units;
      end loop;
    else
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
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'changed_count', v_changed_count);
end;
$function$
;

CREATE OR REPLACE FUNCTION public.update_order_status(p_order_id uuid, p_status text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_order public.orders%rowtype;
begin
  perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));

  update public.orders
    set status = p_status
  where id = p_order_id
  returning * into v_order;

  if not found then
    raise exception 'Order not found';
  end if;

  perform public.rebuild_production_schedule();
  select * into v_order from public.orders where id = p_order_id;

  return jsonb_build_object(
    'id', v_order.id,
    'order_id', v_order.order_id,
    'status', v_order.status,
    'start_date', v_order.start_date,
    'due_date', v_order.due_date
  );
end;
$function$
;

DROP TRIGGER IF EXISTS kmo_order_audit_after_change ON public.orders;
DROP FUNCTION IF EXISTS public.kmo_order_audit_trigger();
DROP FUNCTION IF EXISTS public.kmo_order_submit(jsonb,text);
DROP FUNCTION IF EXISTS public.kmo_order_replan();
DROP FUNCTION IF EXISTS public.kmo_queue_book_pickup(uuid,date);
DROP FUNCTION IF EXISTS public.kmo_queue_pickup_options(uuid,date,integer);
DROP FUNCTION IF EXISTS public.kmo_queue_emit(uuid,text,jsonb);
DROP FUNCTION IF EXISTS public.kmo_queue_units_from_items(text[]);
DROP FUNCTION IF EXISTS public.kmo_queue_ready_date(date);
DROP FUNCTION IF EXISTS public.kmo_queue_workday_add(date,integer);
DROP FUNCTION IF EXISTS public.kmo_queue_is_workday(date);
DROP FUNCTION IF EXISTS public.kmo_order_mark_ready_stock(uuid,text);
DROP FUNCTION IF EXISTS public.kmo_shopee_set_deadline(uuid,date,text);
DROP TABLE IF EXISTS public.kmo_order_audit;
DROP TABLE IF EXISTS public.kmo_queue_pickups;
DROP TABLE IF EXISTS public.kmo_queue_events;
DROP TABLE IF EXISTS public.kmo_queue_config;
ALTER TABLE public.orders DROP COLUMN IF EXISTS ready_stock;
ALTER TABLE public.orders DROP COLUMN IF EXISTS ready_date;

REVOKE ALL ON FUNCTION public.create_customer_order(jsonb),public.create_shopee_order(jsonb),public.get_schedule_health(),
  public.rebuild_production_schedule(),public.update_order_status(uuid,text),public.update_shopee_deadline(uuid,date),
  public.get_upcoming_queue_density(date,integer) FROM public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.create_customer_order(jsonb),public.create_shopee_order(jsonb),public.get_schedule_health()
  TO public,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.rebuild_production_schedule(),public.update_order_status(uuid,text),
  public.update_shopee_deadline(uuid,date),public.get_upcoming_queue_density(date,integer) TO service_role;
