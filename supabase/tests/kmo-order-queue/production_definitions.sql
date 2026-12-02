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

CREATE OR REPLACE FUNCTION public.kmo_day_has_capacity(p_day date, p_units numeric)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
  select coalesce((select sum(pa.units) from public.production_allocations pa where pa.work_date = p_day), 0) + p_units <= 3.0;
$function$
;

CREATE OR REPLACE FUNCTION public.kmo_insert_order_from_payload(p_payload jsonb, p_is_shopee boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_id uuid;
  v_items_type text;
  v_items_text text[];
  v_order_id text := nullif(p_payload->>'order_id', '');
begin
  select data_type
    into v_items_type
  from information_schema.columns
  where table_schema = 'public'
    and table_name = 'orders'
    and column_name = 'items';

  select coalesce(array_agg(value), array[]::text[])
    into v_items_text
  from jsonb_array_elements_text(coalesce(p_payload->'items', '[]'::jsonb));

  if p_is_shopee and v_order_id is null then
    v_order_id := 'SHP-' || to_char(public.kmo_today(), 'YYYYMMDD') || '-' ||
      upper(right(coalesce(p_payload->>'shopee_order_id', md5(random()::text)), 4));
    if exists (select 1 from public.orders where order_id = v_order_id) then
      v_order_id := v_order_id || '-' || upper(substr(md5(clock_timestamp()::text || random()::text), 1, 4));
    end if;
  end if;

  if not p_is_shopee and v_order_id is null then
    v_order_id := 'ORD-' || to_char(public.kmo_today(), 'YYYYMMDD') || '-' ||
      upper(substr(md5(clock_timestamp()::text || random()::text), 1, 4));
    while exists (select 1 from public.orders where order_id = v_order_id) loop
      v_order_id := 'ORD-' || to_char(public.kmo_today(), 'YYYYMMDD') || '-' ||
        upper(substr(md5(clock_timestamp()::text || random()::text), 1, 4));
    end loop;
  end if;

  if v_items_type = 'ARRAY' then
    insert into public.orders (
      customer_name, contact, channel, brand, model, items, color, unit,
      payment_type, delivery_type, delivery_address, status, priority,
      shopee_order_id, shopee_deadline, due_date, order_id,
      cart_meta, estimated_total, source_page,
      line_user_id, line_linked_at
    )
    values (
      coalesce(p_payload->>'customer_name', case when p_is_shopee then 'Shopee' else null end),
      nullif(p_payload->>'contact', ''),
      coalesce(p_payload->>'channel', case when p_is_shopee then 'Shopee' else null end),
      p_payload->>'brand',
      p_payload->>'model',
      v_items_text,
      p_payload->>'color',
      nullif(p_payload->>'unit', '')::numeric,
      nullif(p_payload->>'payment_type', ''),
      nullif(p_payload->>'delivery_type', ''),
      nullif(p_payload->>'delivery_address', ''),
      coalesce(nullif(p_payload->>'status', ''), 'pending'),
      coalesce(nullif(p_payload->>'priority', ''), case when p_is_shopee then 'shopee' else 'normal' end),
      nullif(p_payload->>'shopee_order_id', ''),
      nullif(p_payload->>'shopee_deadline', '')::date,
      case when p_is_shopee then nullif(p_payload->>'shopee_deadline', '')::date else null end,
      v_order_id,
      p_payload->'cart_meta',
      nullif(p_payload->>'estimated_total', '')::numeric,
      nullif(p_payload->>'source_page', ''),
      nullif(p_payload->>'line_user_id', ''),
      case when nullif(p_payload->>'line_user_id', '') is not null then now() else null end
    )
    returning id into v_id;
  else
    insert into public.orders (
      customer_name, contact, channel, brand, model, items, color, unit,
      payment_type, delivery_type, delivery_address, status, priority,
      shopee_order_id, shopee_deadline, due_date, order_id,
      cart_meta, estimated_total, source_page,
      line_user_id, line_linked_at
    )
    values (
      coalesce(p_payload->>'customer_name', case when p_is_shopee then 'Shopee' else null end),
      nullif(p_payload->>'contact', ''),
      coalesce(p_payload->>'channel', case when p_is_shopee then 'Shopee' else null end),
      p_payload->>'brand',
      p_payload->>'model',
      coalesce(p_payload->'items', '[]'::jsonb),
      p_payload->>'color',
      nullif(p_payload->>'unit', '')::numeric,
      nullif(p_payload->>'payment_type', ''),
      nullif(p_payload->>'delivery_type', ''),
      nullif(p_payload->>'delivery_address', ''),
      coalesce(nullif(p_payload->>'status', ''), 'pending'),
      coalesce(nullif(p_payload->>'priority', ''), case when p_is_shopee then 'shopee' else 'normal' end),
      nullif(p_payload->>'shopee_order_id', ''),
      nullif(p_payload->>'shopee_deadline', '')::date,
      case when p_is_shopee then nullif(p_payload->>'shopee_deadline', '')::date else null end,
      v_order_id,
      p_payload->'cart_meta',
      nullif(p_payload->>'estimated_total', '')::numeric,
      nullif(p_payload->>'source_page', ''),
      nullif(p_payload->>'line_user_id', ''),
      case when nullif(p_payload->>'line_user_id', '') is not null then now() else null end
    )
    returning id into v_id;
  end if;

  update public.orders
    set order_id = 'ORD-' || to_char(public.kmo_today(), 'YYYYMMDD') || '-' || upper(substr(md5(v_id::text), 1, 4))
  where id = v_id
    and nullif(order_id, '') is null;

  return v_id;
end;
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
  delete from public.production_allocations pa
  where exists (
    select 1 from public.orders o
    where o.id = pa.order_id
      and o.status in ('done', 'completed', 'cancelled', 'canceled')
  );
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
