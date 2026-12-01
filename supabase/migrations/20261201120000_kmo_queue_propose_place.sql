-- Owner-confirmed manual production queue for orders. Never touches bookings.
create table if not exists public.kmo_queue_unit_table (
  item_key text primary key,
  label_th text not null,
  units numeric not null check (units > 0)
);
insert into public.kmo_queue_unit_table(item_key,label_th,units) values
 ('cashbar','แคชบาร์',3),('rack_rear','แร็คท้าย',1),('rack_side','แร็คข้าง',1),
 ('bar_extra','บาร์เสริม',1),('tail_support','ค้ำท้าย',1)
on conflict (item_key) do nothing;

create table if not exists public.kmo_queue_config (
  key text primary key,
  value numeric not null
);
insert into public.kmo_queue_config(key,value) values
 ('cap_normal',3),('cap_shopee_extra',1),('small_max_units',1.5),
 ('small_max_jobs_per_day',3),('small_rule_applies_shopee',1),
 ('lead_days',1),('shopee_lead_days',1),('horizon_days',60),
 ('closed_dow_0',0),('closed_dow_1',0),('closed_dow_2',0),('closed_dow_3',0),
 ('closed_dow_4',0),('closed_dow_5',0),('closed_dow_6',0)
on conflict (key) do nothing;

create table if not exists public.kmo_queue_placements (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete restrict,
  work_date date not null,
  units numeric(6,2) not null check (units > 0),
  channel text,
  confirmed_by text not null,
  confirmation_note text not null,
  rule_snapshot jsonb,
  moved_from date[],
  created_at timestamptz not null default now()
);
alter table public.kmo_queue_unit_table enable row level security;
alter table public.kmo_queue_config enable row level security;
alter table public.kmo_queue_placements enable row level security;
revoke all on public.kmo_queue_unit_table, public.kmo_queue_config, public.kmo_queue_placements from public, anon, authenticated;
grant select on public.kmo_queue_unit_table, public.kmo_queue_config, public.kmo_queue_placements to service_role;
revoke insert, update, delete on public.kmo_queue_unit_table, public.kmo_queue_config, public.kmo_queue_placements from service_role;

create or replace function public.kmo_queue_units(p_items jsonb)
returns numeric language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_item jsonb; v_type text; v_qty numeric; v_unit numeric; v_total numeric:=0;
begin
  if p_items is null or jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)=0 then
    raise exception 'รายการสินค้าไม่ถูกต้องหรือว่าง';
  end if;
  for v_item in select value from jsonb_array_elements(p_items) loop
    v_type:=v_item->>'type';
    begin v_qty:=nullif(v_item->>'qty','')::numeric; exception when others then raise exception 'จำนวนสินค้าไม่ถูกต้อง: %', coalesce(v_type,'(ไม่ระบุ)'); end;
    if v_type is null or v_qty is null or v_qty<=0 then raise exception 'ชนิดหรือจำนวนสินค้าไม่ถูกต้อง: %',coalesce(v_type,'(ไม่ระบุ)'); end if;
    select units into v_unit from public.kmo_queue_unit_table where item_key=v_type;
    if not found then raise exception 'ไม่รู้จักชนิดสินค้า: %',v_type; end if;
    v_total:=v_total+v_unit*v_qty;
  end loop;
  return v_total;
end $$;

create or replace function public.kmo_queue_check_day(p_day date,p_units numeric,p_channel text,p_due date,p_exclude_order uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_load numeric; v_jobs integer; v_cap numeric; v_small numeric; v_max_jobs integer; v_lead numeric; v_small_shopee numeric; v_closed numeric; v_is_shopee boolean; v_rule integer; v_reason text; v_allowed boolean:=true;
begin
  if p_day is null or p_units is null or p_units<=0 then raise exception 'วันผลิตหรือจำนวนยูนิตไม่ถูกต้อง'; end if;
  v_is_shopee:=lower(coalesce(p_channel,''))='shopee';
  select coalesce(sum(pa.units),0),count(distinct pa.order_id)::int
    into v_load,v_jobs from public.production_allocations pa join public.orders o on o.id=pa.order_id
   where pa.work_date=p_day and coalesce(o.status,'pending') not in ('done','completed','cancelled','canceled')
     and (p_exclude_order is null or o.id<>p_exclude_order);
  select value into v_cap from public.kmo_queue_config where key='cap_normal';
  if v_is_shopee then v_cap:=v_cap+(select value from public.kmo_queue_config where key='cap_shopee_extra'); end if;
  select value into v_small from public.kmo_queue_config where key='small_max_units';
  select value::int into v_max_jobs from public.kmo_queue_config where key='small_max_jobs_per_day';
  select value into v_small_shopee from public.kmo_queue_config where key='small_rule_applies_shopee';
  select value into v_closed from public.kmo_queue_config where key='closed_dow_'||extract(dow from p_day)::int;
  if v_is_shopee then select value into v_lead from public.kmo_queue_config where key='shopee_lead_days';
    else select value into v_lead from public.kmo_queue_config where key='lead_days'; end if;
  if p_day<=public.kmo_today() then v_allowed:=false; v_rule:=null; v_reason:='วันผลิตต้องเริ่มพรุ่งนี้ตามกติกาข้อ 1';
  elsif coalesce(v_closed,0)=1 then v_allowed:=false; v_rule:=null; v_reason:='วันปิดประจำสัปดาห์ ไม่ลงคิวผลิตได้';
  elsif exists(select 1 from public.holidays h where h.date=p_day) then v_allowed:=false; v_rule:=null; v_reason:='วันหยุด ไม่ลงคิวผลิตได้ตามกติกาข้อ 1';
  elsif p_due is not null and p_day>p_due-v_lead::int then v_allowed:=false; v_rule:=case when v_is_shopee then null else 5 end; v_reason:=case when v_is_shopee then 'เกินวันส่ง Shopee ตามกติกาข้อ 8' else 'ผลิตต้องเสร็จก่อนวันส่งอย่างน้อย 1 วัน ตามกติกาข้อ 5' end;
  elsif p_units<=v_small and (not v_is_shopee or coalesce(v_small_shopee,1)=1) and coalesce((select bool_and(x.units<=v_small) from (select pa.order_id,sum(pa.units) units from public.production_allocations pa join public.orders o on o.id=pa.order_id where pa.work_date=p_day and coalesce(o.status,'pending') not in ('done','completed','cancelled','canceled') and (p_exclude_order is null or o.id<>p_exclude_order) group by pa.order_id) x),true) then
    if v_jobs+1<=v_max_jobs then v_allowed:=true; v_rule:=3; v_reason:='จำนวนงานเล็กไม่เกินกำหนด ตามกติกาข้อ 3'; else v_allowed:=false; v_rule:=3; v_reason:='มีงานเล็กครบจำนวนสูงสุดแล้ว ตามกติกาข้อ 3'; end if;
  elsif v_load+p_units>v_cap then v_allowed:=false; v_rule:=case when v_is_shopee then 4 else 2 end; v_reason:=case when v_is_shopee then 'เกินกำลัง Shopee 3+1 ยูนิต ตามกติกาข้อ 4' else 'กำลังผลิตปกติเต็ม 3 ยูนิต ตามกติกาข้อ 2' end;
  else v_rule:=case when v_is_shopee then 4 else 2 end; v_reason:=case when v_is_shopee then 'กำลังผลิตไม่เกิน 4 ยูนิต ตามกติกาข้อ 4' else 'กำลังผลิตไม่เกิน 3 ยูนิต ตามกติกาข้อ 2' end;
  end if;
  return jsonb_build_object('allowed',v_allowed,'rule',v_rule,'reason',v_reason,'load_units',v_load,'load_jobs',v_jobs,'cap',v_cap);
end $$;

create or replace function public.kmo_queue_propose(p_items jsonb,p_channel text,p_due date,p_from date default null,p_exclude_order uuid default null)
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare v_units numeric; v_start date; v_end date; v_horizon integer; d date; v_check jsonb; v_after_displace jsonb; v_suggestions jsonb:='[]'; v_rejected jsonb:='[]'; v_options jsonb:='[]'; v_moves jsonb; v_candidate record; v_to date; v_found boolean; v_is_shopee boolean; v_check_channel text;
begin
  v_units:=public.kmo_queue_units(p_items);
  v_is_shopee:=lower(coalesce(p_channel,''))='shopee';
  v_check_channel:=case when v_is_shopee then 'Shopee' else coalesce(p_channel,'Customer') end;
  v_start:=greatest(coalesce(p_from,public.kmo_today()+1),public.kmo_today()+1);
  select value::int into strict v_horizon from public.kmo_queue_config where key='horizon_days';
  v_end:=least(coalesce(p_due-(case when v_is_shopee then (select value::int from public.kmo_queue_config where key='shopee_lead_days') else (select value::int from public.kmo_queue_config where key='lead_days') end),public.kmo_today()+v_horizon),public.kmo_today()+v_horizon);
  for d in select generate_series(v_start,v_end,interval '1 day')::date loop
    v_check:=public.kmo_queue_check_day(d,v_units,v_check_channel,p_due,p_exclude_order);
    if (v_check->>'allowed')::boolean and jsonb_array_length(v_suggestions)<5 then
      v_suggestions:=v_suggestions||jsonb_build_array(jsonb_build_object('work_date',d,'load_units_after',(v_check->>'load_units')::numeric+v_units,'load_jobs_after',(v_check->>'load_jobs')::int+1,'reason',v_check->>'reason'));
    elsif not (v_check->>'allowed')::boolean and jsonb_array_length(v_rejected)<14 then
      v_rejected:=v_rejected||jsonb_build_array(jsonb_build_object('work_date',d,'rule',v_check->'rule','reason',v_check->>'reason'));
    end if;
    if v_is_shopee and not (v_check->>'allowed')::boolean and (v_check->>'rule')::int in (2,3,4) and jsonb_array_length(v_options)<5 then
      for v_candidate in select o.id,o.due_date,pa.work_date,pa.units from public.production_allocations pa join public.orders o on o.id=pa.order_id
        where pa.work_date=d and coalesce(o.status,'pending')='pending' and lower(coalesce(o.channel,''))<>'shopee' and lower(coalesce(o.priority,''))<>'shopee'
          and (select count(*) from public.production_allocations x where x.order_id=o.id)=1 order by o.created_at,o.id loop
        v_after_displace:=public.kmo_queue_check_day(d,v_units,p_channel,p_due,v_candidate.id);
        if (v_after_displace->>'allowed')::boolean then
          v_to:=null; v_found:=false;
          for v_to in select generate_series(greatest(public.kmo_today()+1,d+1),least(coalesce(v_candidate.due_date-(select value::int from public.kmo_queue_config where key='lead_days'),public.kmo_today()+v_horizon),public.kmo_today()+v_horizon),interval '1 day')::date loop
            if v_to<>d and (public.kmo_queue_check_day(v_to,v_candidate.units,'customer',v_candidate.due_date,v_candidate.id)->>'allowed')::boolean then v_found:=true; exit; end if;
          end loop;
          if v_found then v_moves:=jsonb_build_array(jsonb_build_object('order_id',v_candidate.id,'from',d,'to',v_to,'to_day',v_to)); v_options:=v_options||jsonb_build_array(jsonb_build_object('kind','displace','day',d,'move',v_moves)); exit; end if;
        end if;
      end loop;
    end if;
  end loop;
  return jsonb_build_object('ok',jsonb_array_length(v_suggestions)>0,'units',v_units,'suggestions',v_suggestions,'rejected',v_rejected,'options',v_options,'note',case when jsonb_array_length(v_suggestions)=0 then 'ไม่มีวันผลิตที่ลงได้ในช่วงที่ตรวจ โปรดพิจารณาวันส่งหรือคิว ตามกติกาข้อ 5' else null end);
end $$;

create or replace function public.kmo_queue_place(p_order_id uuid,p_items jsonb,p_day date,p_confirmed_by text,p_confirmation_note text,p_moves jsonb default '[]')
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare v_order public.orders%rowtype; v_units numeric; v_due date; v_move jsonb; v_old public.production_allocations%rowtype; v_to date; v_move_units numeric; v_moved jsonb:='[]'; v_check jsonb; v_snapshot jsonb; v_is_shopee boolean; v_check_channel text;
begin
  if nullif(btrim(coalesce(p_confirmed_by,'')),'') is null or nullif(btrim(coalesce(p_confirmation_note,'')),'') is null then raise exception 'ต้องมีการยืนยันจาก Owner ก่อนลงคิว'; end if;
  perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
  select * into v_order from public.orders where id=p_order_id for update;
  if not found then raise exception 'ไม่พบออเดอร์'; end if;
  if v_order.status is distinct from 'pending' then raise exception 'ลงคิวได้เฉพาะออเดอร์สถานะ pending'; end if;
  if exists(select 1 from public.production_allocations where order_id=p_order_id) then raise exception 'ลงแล้ว'; end if;
  v_units:=public.kmo_queue_units(p_items);
  v_is_shopee:=lower(coalesce(v_order.channel,''))='shopee' or lower(coalesce(v_order.priority,''))='shopee';
  v_due:=case when v_is_shopee then coalesce(v_order.shopee_deadline,v_order.due_date) else v_order.due_date end;
  if v_due is null then raise exception 'ต้องระบุวันกำหนดส่งก่อนลงคิว'; end if;
  for v_move in select value from jsonb_array_elements(coalesce(p_moves,'[]')) loop
    select * into v_order from public.orders where id=(v_move->>'order_id')::uuid for update;
    if not found or coalesce(v_order.status,'pending')<>'pending' or lower(coalesce(v_order.channel,''))='shopee' or lower(coalesce(v_order.priority,''))='shopee' then raise exception 'ย้ายได้เฉพาะออเดอร์ทั่วไปสถานะ pending'; end if;
    if (select count(*) from public.production_allocations where order_id=v_order.id)<>1 then raise exception 'ออเดอร์ที่ย้ายต้องมี allocation เดียว'; end if;
    select * into v_old from public.production_allocations where order_id=v_order.id;
    if v_old.work_date<>p_day then raise exception 'วันต้นทางของออเดอร์ที่ย้ายไม่ตรงกับวันที่ลงคิว'; end if;
    if v_move ? 'from' and (v_move->>'from')::date is distinct from v_old.work_date then raise exception 'วันต้นทางของออเดอร์ที่ย้ายไม่ตรงกับ allocation'; end if;
    v_to:=coalesce(nullif(v_move->>'to_day','')::date,nullif(v_move->>'to','')::date);
    if v_to is null then raise exception 'ต้องระบุวันปลายทางของออเดอร์ที่ย้าย'; end if;
    if v_to=p_day then raise exception 'วันปลายทางต้องต่างจากวันผลิตที่กำลังลง'; end if;
    v_move_units:=v_old.units;
    v_check:=public.kmo_queue_check_day(v_to,v_move_units,'Customer',v_order.due_date,v_order.id);
    if not (v_check->>'allowed')::boolean then raise exception 'วันปลายทางย้ายไม่ได้: %',v_check->>'reason'; end if;
    delete from public.production_allocations where id=v_old.id;
    insert into public.production_allocations(order_id,work_date,units,source) values(v_order.id,v_to,v_move_units,'customer');
    update public.orders set start_date=v_to,production_days=1 where id=v_order.id;
    v_moved:=v_moved||jsonb_build_array(jsonb_build_object('order_id',v_order.id,'from',v_old.work_date,'to',v_to,'units',v_move_units));
  end loop;
  select * into v_order from public.orders where id=p_order_id;
  v_is_shopee:=lower(coalesce(v_order.channel,''))='shopee' or lower(coalesce(v_order.priority,''))='shopee';
  v_due:=case when v_is_shopee then coalesce(v_order.shopee_deadline,v_order.due_date) else v_order.due_date end;
  if v_due is null then raise exception 'ต้องระบุวันกำหนดส่งก่อนลงคิว'; end if;
  v_check_channel:=case when v_is_shopee then 'Shopee' else coalesce(v_order.channel,'Customer') end;
  v_check:=public.kmo_queue_check_day(p_day,v_units,v_check_channel,v_due,null);
  if not (v_check->>'allowed')::boolean then raise exception 'ลงคิวไม่ได้: %',v_check->>'reason'; end if;
  insert into public.production_allocations(order_id,work_date,units,source) values(p_order_id,p_day,v_units,case when v_is_shopee then 'shopee' else 'customer' end);
  update public.orders set start_date=p_day,unit=v_units,production_days=1 where id=p_order_id;
  v_snapshot:=jsonb_build_object('check',v_check,'items',p_items,'config',(select jsonb_object_agg(key,value) from public.kmo_queue_config),'unit_table',(select jsonb_object_agg(item_key,units) from public.kmo_queue_unit_table));
  insert into public.kmo_queue_placements(order_id,work_date,units,channel,confirmed_by,confirmation_note,rule_snapshot,moved_from)
  values(p_order_id,p_day,v_units,v_order.channel,btrim(p_confirmed_by),btrim(p_confirmation_note),v_snapshot,case when jsonb_array_length(v_moved)>0 then array(select distinct (x->>'from')::date from jsonb_array_elements(v_moved) x) else null end);
  return jsonb_build_object('ok',true,'order_id',p_order_id,'work_date',p_day,'units',v_units,'moved',v_moved);
end $$;

revoke execute on function public.kmo_queue_units(jsonb),public.kmo_queue_check_day(date,numeric,text,date,uuid),public.kmo_queue_propose(jsonb,text,date,date,uuid),public.kmo_queue_place(uuid,jsonb,date,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.kmo_queue_units(jsonb),public.kmo_queue_check_day(date,numeric,text,date,uuid),public.kmo_queue_propose(jsonb,text,date,date,uuid),public.kmo_queue_place(uuid,jsonb,date,text,text,jsonb) to service_role;
