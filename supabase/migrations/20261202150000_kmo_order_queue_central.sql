-- Central order intake and deterministic production queue.
alter table public.orders add column if not exists ready_date date;
alter table public.orders add column if not exists ready_stock boolean not null default false;

create table if not exists public.kmo_queue_config (
  config_key text primary key,
  config_value jsonb not null
);
insert into public.kmo_queue_config(config_key, config_value) values
 ('capacity', '1.0'::jsonb),
 ('post_work_days', '1'::jsonb),
 ('paint_days', '1'::jsonb),
 ('pickup_daily_limit', '2'::jsonb),
 ('unknown_units', '0.5'::jsonb),
 ('keywords', '[{"keyword":"แคชบาร์","units":1.0},{"keyword":"แร็ค","units":0.5},{"keyword":"บาร์เสริม","units":0.25},{"keyword":"ค้ำท้าย","units":0.25}]'::jsonb)
on conflict (config_key) do nothing;

create table if not exists public.kmo_queue_events (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  kind text not null check (kind in ('due_shifted','shopee_late','shopee_missing_deadline','item_units_unset','pickup_conflict','due_before_ready')),
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index if not exists kmo_queue_events_active_idx on public.kmo_queue_events(order_id, kind) where resolved_at is null;

create table if not exists public.kmo_queue_pickups (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null unique references public.orders(id) on delete cascade,
  pickup_date date not null,
  created_at timestamptz not null default now()
);

create table if not exists public.kmo_order_audit (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null,
  field text not null,
  old_value text,
  new_value text,
  changed_at timestamptz not null default now(),
  actor text not null,
  source text not null
);
create index if not exists kmo_order_audit_order_idx on public.kmo_order_audit(order_id, changed_at);

alter table public.kmo_queue_config enable row level security;
alter table public.kmo_queue_events enable row level security;
alter table public.kmo_queue_pickups enable row level security;
alter table public.kmo_order_audit enable row level security;
revoke all on public.kmo_queue_config, public.kmo_queue_events, public.kmo_queue_pickups, public.kmo_order_audit from public, anon, authenticated;
grant select on public.kmo_queue_config, public.kmo_queue_events, public.kmo_queue_pickups, public.kmo_order_audit to service_role;

create or replace function public.kmo_queue_is_workday(p_day date)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select p_day is not null
    and not (extract(isodow from p_day)::integer = any(coalesce(public.kmo_closed_weekdays(), array[]::integer[])))
    and not exists (select 1 from public.holidays h where h.date=p_day)
$$;

create or replace function public.kmo_queue_workday_add(p_day date, p_days integer)
returns date language plpgsql stable security definer set search_path=public,pg_temp as $$
declare d date:=p_day; n integer:=0; dir integer:=case when p_days<0 then -1 else 1 end;
begin
 if p_day is null then return null; end if;
 while n<abs(coalesce(p_days,0)) loop
   d:=d+dir;
   if public.kmo_queue_is_workday(d) then n:=n+1; end if;
 end loop;
 return d;
end $$;

create or replace function public.kmo_queue_ready_date(p_last_work date)
returns date language sql stable security definer set search_path=public,pg_temp as $$
 select public.kmo_queue_workday_add(p_last_work,
   coalesce((select (config_value#>>'{}')::integer from public.kmo_queue_config where config_key='post_work_days'),1)
   + coalesce((select (config_value#>>'{}')::integer from public.kmo_queue_config where config_key='paint_days'),1)
   + 1)
$$;

create or replace function public.kmo_queue_units_from_items(p_items text[])
returns jsonb language plpgsql stable security definer set search_path=public,pg_temp as $$
declare item text; kw jsonb; item_units numeric; total numeric:=0; unknown_items text[]:=array[]::text[]; matched boolean;
begin
 for item in select unnest(coalesce(p_items,array[]::text[])) loop
   item_units:=null; matched:=false;
   for kw in select value from public.kmo_queue_config c, jsonb_array_elements(c.config_value) value where c.config_key='keywords' loop
     if item ilike '%'||(kw->>'keyword')||'%' then
       matched:=true;
       item_units:=greatest(coalesce(item_units,0), (kw->>'units')::numeric);
     end if;
   end loop;
   if not matched then
     select (config_value#>>'{}')::numeric into item_units from public.kmo_queue_config where config_key='unknown_units';
     unknown_items:=array_append(unknown_items,item);
   end if;
   total:=total+coalesce(item_units,0);
 end loop;
 if total=0 then
   select (config_value#>>'{}')::numeric into item_units from public.kmo_queue_config where config_key='unknown_units';
   total:=item_units;
   unknown_items:=array_append(unknown_items,'(empty)');
 end if;
 return jsonb_build_object('units',total,'unknown_items',to_jsonb(unknown_items));
end $$;

create or replace function public.kmo_queue_emit(p_order uuid,p_kind text,p_detail jsonb)
returns void language plpgsql security definer set search_path=public,pg_temp as $$
begin
 if exists(select 1 from public.kmo_queue_events e where e.order_id=p_order and e.kind=p_kind and e.resolved_at is null and e.detail=p_detail) then return; end if;
 insert into public.kmo_queue_events(order_id,kind,detail) values(p_order,p_kind,coalesce(p_detail,'{}'::jsonb));
end $$;

create or replace function public.kmo_order_audit_trigger()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare fields text[]:=array['status','start_date','due_date','ready_date','shopee_deadline','delivery_type','unit','ready_stock']; f text; ov text; nv text; claims jsonb; who text; src text;
begin
 claims:=coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb;
 who:=nullif(current_setting('kmo.actor',true),'');
 if who is null then who:=current_user||case when (claims->>'role') is null then '' else ' ('||(claims->>'role')||')' end; end if;
 src:=coalesce(nullif(current_setting('kmo.source',true),''),'unknown');
 foreach f in array fields loop
   if TG_OP='INSERT' then ov:=null; nv:=to_jsonb(NEW)->>f; if f<>'status' then continue; end if;
   else ov:=to_jsonb(OLD)->>f; nv:=to_jsonb(NEW)->>f; if ov is not distinct from nv then continue; end if; end if;
   insert into public.kmo_order_audit(order_id,field,old_value,new_value,actor,source) values(NEW.id,f,ov,nv,who,src);
 end loop;
 return NEW;
end $$;
drop trigger if exists kmo_order_audit_after_change on public.orders;
create trigger kmo_order_audit_after_change after insert or update on public.orders for each row execute function public.kmo_order_audit_trigger();

create or replace function public.kmo_order_replan()
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
 cap numeric; lead_days integer; rec record; d date; last_day date; first_day date; candidate date; remaining numeric; chunk numeric; load numeric; effective_ready date;
 existing_days date[]; units numeric; ready date; prod_days integer; warnings jsonb; moved_count integer:=0; changed boolean;
 old_start date; old_due date; old_ready date; old_days integer; old_unit numeric; old_alloc jsonb; alloc jsonb;
begin
 perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
 select (config_value#>>'{}')::numeric into cap from public.kmo_queue_config where config_key='capacity';
 perform set_config('kmo.source','replan',true);
 -- Completed work releases only future load; historical allocations remain as records.
 delete from public.production_allocations pa using public.orders o
  where o.id=pa.order_id and lower(coalesce(o.status,'')) in ('done','completed','cancelled','canceled') and pa.work_date>public.kmo_today();
 update public.kmo_queue_events e set resolved_at=now()
  where e.resolved_at is null and exists(select 1 from public.orders o where o.id=e.order_id and lower(coalesce(o.status,'')) in ('done','completed','cancelled','canceled'));

 -- Frozen orders and ready stock are immutable inputs. Rebuild movable future allocations.
 create temporary table if not exists pg_temp.kmo_replan_keep(order_id uuid primary key) on commit drop;
 truncate pg_temp.kmo_replan_keep;
 insert into pg_temp.kmo_replan_keep
  select distinct o.id from public.orders o join public.production_allocations pa on pa.order_id=o.id
   where pa.work_date<=public.kmo_today() and lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled');
 insert into pg_temp.kmo_replan_keep select o.id from public.orders o where lower(coalesce(o.status,''))='in_progress' on conflict do nothing;
 insert into pg_temp.kmo_replan_keep select o.id from public.orders o where o.ready_stock on conflict do nothing;
 update public.kmo_queue_events e set resolved_at=now()
  where e.resolved_at is null and e.kind in ('due_shifted','due_before_ready')
    and exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=e.order_id);
 create temporary table if not exists pg_temp.kmo_replan_original(order_id uuid,work_date date,units numeric,source text) on commit drop;
 truncate pg_temp.kmo_replan_original;
 insert into pg_temp.kmo_replan_original
  select pa.order_id,pa.work_date,pa.units,pa.source from public.production_allocations pa
   where pa.work_date>public.kmo_today()
     and not exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=pa.order_id);
 delete from public.production_allocations pa where pa.work_date>public.kmo_today()
  and not exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=pa.order_id)
  and exists(select 1 from public.orders o where o.id=pa.order_id and lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled'));

 -- Shopee orders are placed first, latest feasible workday first, by deadline then FIFO.
 for rec in select o.* from public.orders o where lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled')
   and (lower(coalesce(o.channel,''))='shopee' or lower(coalesce(o.priority,''))='shopee') and not o.ready_stock
   and not exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=o.id)
   order by o.shopee_deadline nulls last,o.created_at,o.id::text loop
   select coalesce(o.unit,0) into units from public.orders o where o.id=rec.id;
   select coalesce(sum(pa.units),0) into load from public.production_allocations pa where pa.order_id=rec.id and pa.work_date>public.kmo_today();
   -- unit is recomputed from items and never inherited from the form.
   units:=(public.kmo_queue_units_from_items(rec.items)->>'units')::numeric;
   old_alloc:=coalesce((select jsonb_agg(jsonb_build_array(pa.work_date,pa.units) order by pa.work_date) from pg_temp.kmo_replan_original pa where pa.order_id=rec.id),'[]'::jsonb);
   select min(work_date),max(work_date),count(*)::integer into first_day,last_day,prod_days from public.production_allocations where order_id=rec.id and work_date>public.kmo_today();
   -- Find the latest workday whose configured ready date meets the deadline.
   candidate:=null;
   if rec.shopee_deadline is not null then
     select coalesce((select (config_value#>>'{}')::integer from public.kmo_queue_config where config_key='post_work_days'),1)
       + coalesce((select (config_value#>>'{}')::integer from public.kmo_queue_config where config_key='paint_days'),1) + 1 into lead_days;
     d:=rec.shopee_deadline;
     while d>public.kmo_today() loop
       if public.kmo_queue_is_workday(d) and public.kmo_queue_workday_add(d,lead_days)<=rec.shopee_deadline then candidate:=d; exit; end if;
       d:=d-1;
     end loop;
   end if;
   changed:=false; remaining:=units; alloc:='[]'::jsonb;
   if candidate is not null and candidate>public.kmo_today() then
     d:=candidate;
     while remaining>0 and d>public.kmo_today() loop
       if public.kmo_queue_is_workday(d) then
         select greatest(0,cap-coalesce(sum(pa.units),0)) into load from public.production_allocations pa where pa.work_date=d and pa.order_id<>rec.id;
         chunk:=least(remaining,load);
         if chunk>0 then
           insert into public.production_allocations(order_id,work_date,units,source) values(rec.id,d,chunk,'shopee');
           remaining:=remaining-chunk; alloc:=alloc||jsonb_build_array(jsonb_build_array(d,chunk));
         end if;
       end if;
       d:=d-1;
     end loop;
   end if;
   if remaining>0 then
     delete from public.production_allocations where order_id=rec.id and work_date>public.kmo_today();
     remaining:=units; d:=public.kmo_today()+1;
     while remaining>0 loop
       if public.kmo_queue_is_workday(d) then
         select greatest(0,cap-coalesce(sum(pa.units),0)) into load from public.production_allocations pa where pa.work_date=d and pa.order_id<>rec.id;
         chunk:=least(remaining,load);
         if chunk>0 then insert into public.production_allocations(order_id,work_date,units,source) values(rec.id,d,chunk,'shopee'); remaining:=remaining-chunk; end if;
       end if;
       d:=d+1;
     end loop;
     if remaining>0 then raise exception 'Production queue cannot fit order %',rec.id; end if;
   end if;
   select min(work_date),max(work_date),count(*)::integer into first_day,last_day,prod_days from public.production_allocations where order_id=rec.id and work_date>public.kmo_today();
   ready:=case when last_day is null then null else public.kmo_queue_ready_date(last_day) end;
   select coalesce(jsonb_agg(jsonb_build_array(pa.work_date,pa.units) order by pa.work_date),'[]'::jsonb) into alloc from public.production_allocations pa where pa.order_id=rec.id and pa.work_date>public.kmo_today();
   update public.orders set unit=units,start_date=first_day,ready_date=ready,production_days=coalesce(prod_days,0)
    where id=rec.id and (unit is distinct from units or start_date is distinct from first_day or ready_date is distinct from ready or production_days is distinct from coalesce(prod_days,0));
   if rec.shopee_deadline is null then
     update public.kmo_queue_events set resolved_at=now() where order_id=rec.id and kind='shopee_late' and resolved_at is null;
     perform public.kmo_queue_emit(rec.id,'shopee_missing_deadline',jsonb_build_object('deadline',null));
   else
     update public.kmo_queue_events set resolved_at=now() where order_id=rec.id and kind='shopee_missing_deadline' and resolved_at is null;
     update public.kmo_queue_events set resolved_at=now() where order_id=rec.id and kind='shopee_late' and resolved_at is null
       and detail->>'deadline' is distinct from rec.shopee_deadline::text;
     if ready is not null and ready>rec.shopee_deadline then
       perform public.kmo_queue_emit(rec.id,'shopee_late',jsonb_build_object('deadline',rec.shopee_deadline));
     else
       update public.kmo_queue_events set resolved_at=now() where order_id=rec.id and kind='shopee_late' and resolved_at is null;
     end if;
   end if;
   if old_alloc is distinct from alloc then moved_count:=moved_count+1; end if;
 end loop;

 -- Customer orders retain valid positions; collisions move the entire block beyond its old end.
 for rec in select o.* from public.orders o where lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled','in_progress')
   and lower(coalesce(o.channel,''))<>'shopee' and lower(coalesce(o.priority,''))<>'shopee' and not o.ready_stock
   and not exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=o.id)
   order by o.created_at,o.id::text loop
   units:=(public.kmo_queue_units_from_items(rec.items)->>'units')::numeric;
   old_alloc:=coalesce((select jsonb_agg(jsonb_build_array(pa.work_date,pa.units) order by pa.work_date) from pg_temp.kmo_replan_original pa where pa.order_id=rec.id),'[]'::jsonb);
   select min(work_date),max(work_date) into first_day,last_day from pg_temp.kmo_replan_original where order_id=rec.id;
   candidate:=first_day; changed:=false;
   if candidate is not null then
     if exists(
       select 1 from pg_temp.kmo_replan_original orig
        where orig.order_id=rec.id
          and (orig.work_date<=public.kmo_today()
            or not public.kmo_queue_is_workday(orig.work_date)
            or greatest(0,cap-coalesce((select sum(pa.units) from public.production_allocations pa where pa.work_date=orig.work_date and pa.order_id<>rec.id),0))<orig.units)
     ) then candidate:=null; end if;
   end if;
   if candidate is not null then
     -- Replace the old allocation amounts only after confirming the entire block still fits.
     delete from public.production_allocations where order_id=rec.id and work_date>public.kmo_today();
     remaining:=units;
     for d in select distinct orig.work_date from pg_temp.kmo_replan_original orig where orig.order_id=rec.id order by orig.work_date loop
       select greatest(0,cap-coalesce(sum(pa.units),0)) into load from public.production_allocations pa where pa.work_date=d;
       chunk:=least(remaining,load);
       if chunk>0 then insert into public.production_allocations(order_id,work_date,units,source) values(rec.id,d,chunk,'customer'); remaining:=remaining-chunk; end if;
     end loop;
   else
     delete from public.production_allocations where order_id=rec.id and work_date>public.kmo_today();
     remaining:=units; d:=case when last_day is null then public.kmo_queue_workday_add(public.kmo_today(),1) else public.kmo_queue_workday_add(last_day,1) end;
     while remaining>0 loop
       if public.kmo_queue_is_workday(d) then
         select greatest(0,cap-coalesce(sum(pa.units),0)) into load from public.production_allocations pa where pa.work_date=d;
         chunk:=least(remaining,load);
         if chunk>0 then insert into public.production_allocations(order_id,work_date,units,source) values(rec.id,d,chunk,'customer'); remaining:=remaining-chunk; end if;
       end if;
       d:=d+1;
     end loop;
     if remaining>0 then raise exception 'Production queue cannot fit order %',rec.id; end if;
   end if;
   select min(work_date),max(work_date),count(*)::integer into first_day,last_day,prod_days from public.production_allocations where order_id=rec.id and work_date>public.kmo_today();
   ready:=case when last_day is null then null else public.kmo_queue_ready_date(last_day) end;
   select coalesce(jsonb_agg(jsonb_build_array(pa.work_date,pa.units) order by pa.work_date),'[]'::jsonb) into alloc from public.production_allocations pa where pa.order_id=rec.id and pa.work_date>public.kmo_today();
   old_start:=rec.start_date; old_due:=rec.due_date;
   update public.orders set unit=units,start_date=first_day,ready_date=ready,due_date=ready,production_days=coalesce(prod_days,0)
    where id=rec.id and (unit is distinct from units or start_date is distinct from first_day or ready_date is distinct from ready or due_date is distinct from ready or production_days is distinct from coalesce(prod_days,0));
   if old_alloc is distinct from alloc then moved_count:=moved_count+1; end if;
   if old_due is not null and old_due is distinct from ready and ready is not null then perform public.kmo_queue_emit(rec.id,'due_shifted',jsonb_build_object('old_due_date',old_due,'new_due_date',ready)); end if;
 end loop;
 update public.orders o set ready_date=null
  where exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=o.id)
    and not o.ready_stock and o.ready_date is not null;
 -- Keep warning state until the changed condition is gone, or the order is frozen/closed.
 update public.kmo_queue_events e set resolved_at=now()
  where e.resolved_at is null and e.kind='due_shifted'
    and (not exists(select 1 from public.orders o where o.id=e.order_id and o.due_date=(e.detail->>'new_due_date')::date)
      or exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=e.order_id));
 update public.kmo_queue_events e set resolved_at=now()
  where e.resolved_at is null and e.kind='due_before_ready'
    and (not exists(select 1 from public.orders o where o.id=e.order_id and o.ready_date is not null and (e.detail->>'requested_due')::date<o.ready_date)
      or exists(select 1 from pg_temp.kmo_replan_keep k where k.order_id=e.order_id));

 -- Unknown and empty item labels are visible to staff.
 for rec in select o.id,o.items,o.ready_stock from public.orders o where lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled') loop
   warnings:=public.kmo_queue_units_from_items(rec.items)->'unknown_items';
   if jsonb_array_length(warnings)>0 then perform public.kmo_queue_emit(rec.id,'item_units_unset',jsonb_build_object('items',warnings));
   else update public.kmo_queue_events set resolved_at=now() where order_id=rec.id and kind='item_units_unset' and resolved_at is null; end if;
 end loop;
 -- Ready stock has no mechanic allocation and is available immediately.
 update public.orders set start_date=null,due_date=case when lower(coalesce(channel,''))='shopee' or lower(coalesce(priority,''))='shopee' then due_date else public.kmo_today() end,
   ready_date=public.kmo_today(),production_days=0,unit=(public.kmo_queue_units_from_items(items)->>'units')::numeric
  where ready_stock and lower(coalesce(status,'')) not in ('done','completed','cancelled','canceled')
    and (start_date is not null or ready_date is distinct from public.kmo_today() or production_days is distinct from 0 or unit is distinct from (public.kmo_queue_units_from_items(items)->>'units')::numeric);
 -- Flag reservations made impossible by a changed queue; never remove a booking automatically.
 for rec in select p.order_id,p.pickup_date,o.ready_date,o.ready_stock,o.status from public.kmo_queue_pickups p join public.orders o on o.id=p.order_id
   where lower(coalesce(o.status,'')) not in ('done','completed','cancelled','canceled') loop
   effective_ready:=rec.ready_date;
   if effective_ready is null then
     select max(work_date) into last_day from public.production_allocations where order_id=rec.order_id;
     effective_ready:=case when last_day is null then public.kmo_today() else public.kmo_queue_ready_date(last_day) end;
   end if;
   if (effective_ready is not null and effective_ready>rec.pickup_date)
      or (not rec.ready_stock and (select coalesce(sum(pa.units),0) from public.production_allocations pa where pa.work_date=rec.pickup_date)>=cap) then
     perform public.kmo_queue_emit(rec.order_id,'pickup_conflict',jsonb_build_object('pickup_date',rec.pickup_date,'ready_date',effective_ready));
   else update public.kmo_queue_events set resolved_at=now() where order_id=rec.order_id and kind='pickup_conflict' and resolved_at is null; end if;
 end loop;
 return jsonb_build_object('ok',true,'changed_count',moved_count);
end $$;

create or replace function public.kmo_queue_pickup_options(p_order uuid,p_from date default null,p_limit int default 10)
returns table(pickup_date date) language plpgsql stable security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; ready date; d date; n integer:=0; cap numeric; daily integer;
begin
 select * into o from public.orders where id=p_order;
 if not found or coalesce(o.delivery_type,'')<>'pickup' then return; end if;
 if o.ready_date is not null then ready:=o.ready_date;
 else select max(work_date) into d from public.production_allocations where order_id=p_order;
   ready:=case when d is null then public.kmo_today() else public.kmo_queue_ready_date(d) end;
 end if;
 ready:=greatest(ready,public.kmo_today());
 select (config_value#>>'{}')::numeric into cap from public.kmo_queue_config where config_key='capacity';
 select (config_value#>>'{}')::int into daily from public.kmo_queue_config where config_key='pickup_daily_limit';
 d:=greatest(coalesce(p_from,ready),ready);
 while n<greatest(coalesce(p_limit,10),0) loop
   if public.kmo_queue_is_workday(d)
      and (select count(*) from public.kmo_queue_pickups p where p.pickup_date=d and p.order_id<>p_order)<daily
      and (o.ready_stock or (select coalesce(sum(pa.units),0) from public.production_allocations pa where pa.work_date=d)<cap) then
     pickup_date:=d; return next; n:=n+1;
   end if;
   d:=d+1;
 end loop;
end $$;

create or replace function public.kmo_queue_book_pickup(p_order uuid,p_date date)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; ready date; last_work date; cap numeric; daily integer; begin
 perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
 select * into o from public.orders where id=p_order;
 if not found or coalesce(o.delivery_type,'')<>'pickup' or lower(coalesce(o.status,'')) in ('done','completed','cancelled','canceled') then raise exception 'Order is not available for pickup'; end if;
 if o.ready_date is not null then ready:=o.ready_date;
 else select max(work_date) into last_work from public.production_allocations where order_id=p_order;
   ready:=case when last_work is null then public.kmo_today() else public.kmo_queue_ready_date(last_work) end;
 end if;
 ready:=greatest(ready,public.kmo_today());
 select (config_value#>>'{}')::numeric into cap from public.kmo_queue_config where config_key='capacity';
 select (config_value#>>'{}')::int into daily from public.kmo_queue_config where config_key='pickup_daily_limit';
 if p_date is null or not public.kmo_queue_is_workday(p_date) or p_date<ready
   or (select count(*) from public.kmo_queue_pickups p where p.pickup_date=p_date and p.order_id<>p_order)>=daily
   or (not o.ready_stock and (select coalesce(sum(pa.units),0) from public.production_allocations pa where pa.work_date=p_date)>=cap)
 then raise exception 'Pickup date is unavailable'; end if;
 insert into public.kmo_queue_pickups(order_id,pickup_date) values(p_order,p_date)
 on conflict(order_id) do update set pickup_date=excluded.pickup_date;
 return jsonb_build_object('order_id',p_order,'pickup_date',p_date);
end $$;

create or replace function public.kmo_order_submit(p_payload jsonb,p_channel text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare is_shopee boolean:=lower(coalesce(p_channel,''))='shopee'; payload jsonb; oid uuid; o public.orders%rowtype; days date[]; warns jsonb;
begin
 perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
 perform set_config('kmo.actor',coalesce(nullif(p_payload->>'actor',''),current_user),true);
 perform set_config('kmo.source',case when is_shopee then 'shopee' else coalesce(nullif(p_payload->>'source',''),'form') end,true);
 payload:=p_payload||jsonb_build_object('status','pending','priority',case when is_shopee then 'shopee' else case when lower(coalesce(p_payload->>'priority',''))='shopee' then 'normal' else coalesce(nullif(p_payload->>'priority',''),'normal') end end,
   'channel',case when is_shopee then 'Shopee' else case when lower(coalesce(p_payload->>'channel',''))='shopee' then 'อื่นๆ' else coalesce(nullif(p_payload->>'channel',''),p_channel) end end,
   'ready_stock',coalesce((p_payload->>'ready_stock')::boolean,false));
 oid:=public.kmo_insert_order_from_payload(payload,is_shopee);
 update public.orders set ready_stock=coalesce((payload->>'ready_stock')::boolean,false),note=nullif(btrim(payload->>'note'),'') where id=oid;
 if not is_shopee and nullif(payload->>'requested_due','') is not null then update public.orders set due_date=(payload->>'requested_due')::date where id=oid; end if;
 perform public.kmo_order_replan();
 select * into o from public.orders where id=oid;
 if not is_shopee and nullif(payload->>'requested_due','') is not null and not o.ready_stock and o.ready_date is not null and (payload->>'requested_due')::date<o.ready_date then
   perform public.kmo_queue_emit(oid,'due_before_ready',jsonb_build_object('requested_due',(payload->>'requested_due')::date,'ready_date',o.ready_date));
 end if;
 select array_agg(work_date order by work_date) into days from public.production_allocations where order_id=oid and work_date>public.kmo_today();
 select coalesce(jsonb_agg(distinct e.kind),'[]'::jsonb) into warns from public.kmo_queue_events e where e.order_id=oid and e.resolved_at is null;
 return jsonb_build_object('id',o.id,'order_id',o.order_id,'work_days',coalesce(to_jsonb(days),'[]'::jsonb),'ready_date',o.ready_date,'due_date',o.due_date,'units',o.unit,'warnings',warns,
   'pickup_options',coalesce((select jsonb_agg(x.pickup_date order by x.pickup_date) from public.kmo_queue_pickup_options(oid,null,10) x),'[]'::jsonb));
end $$;

create or replace function public.kmo_shopee_set_deadline(p_order uuid,p_date date,p_actor text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
 o public.orders%rowtype; ready date; days date[]; warns jsonb; is_frozen boolean;
begin
 perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
 select * into o from public.orders where id=p_order for update;
 if not found then raise exception 'Order not found'; end if;
 if lower(coalesce(o.channel,''))<>'shopee' and lower(coalesce(o.priority,''))<>'shopee' then raise exception 'Order is not a Shopee order'; end if;
 if lower(coalesce(o.status,'')) in ('done','completed','cancelled','canceled') then raise exception 'Order is closed'; end if;
 if p_date is null then raise exception 'Shopee deadline is required'; end if;
 if p_date<public.kmo_today() then raise exception 'Shopee deadline cannot be in the past'; end if;

 perform set_config('kmo.actor',coalesce(nullif(btrim(p_actor),''),current_user),true);
 perform set_config('kmo.source','staff',true);
 update public.orders set shopee_deadline=p_date,due_date=p_date where id=p_order;
 perform public.kmo_order_replan();
 select * into o from public.orders where id=p_order;

 is_frozen:=lower(coalesce(o.status,''))='in_progress' or o.ready_stock or exists(
   select 1 from public.production_allocations where order_id=p_order and work_date<=public.kmo_today()
 );
 if is_frozen then
   ready:=case when o.ready_stock then public.kmo_today() else (
     select public.kmo_queue_ready_date(max(work_date)) from public.production_allocations where order_id=p_order
   ) end;
 else
   ready:=o.ready_date;
 end if;
 update public.kmo_queue_events set resolved_at=now()
   where order_id=p_order and kind='shopee_missing_deadline' and resolved_at is null;
 update public.kmo_queue_events set resolved_at=now()
   where order_id=p_order and kind='shopee_late' and resolved_at is null and detail->>'deadline' is distinct from p_date::text;
 if ready is not null and ready>p_date then
   perform public.kmo_queue_emit(p_order,'shopee_late',jsonb_build_object('deadline',p_date));
 else
   update public.kmo_queue_events set resolved_at=now()
     where order_id=p_order and kind='shopee_late' and resolved_at is null;
 end if;
 select array_agg(work_date order by work_date) into days from public.production_allocations where order_id=p_order and work_date>public.kmo_today();
 select coalesce(jsonb_agg(distinct kind),'[]'::jsonb) into warns from public.kmo_queue_events where order_id=p_order and resolved_at is null;
 return jsonb_build_object('id',o.id,'order_id',o.order_id,'shopee_deadline',o.shopee_deadline,'due_date',o.due_date,
   'start_date',o.start_date,'ready_date',ready,'work_days',coalesce(to_jsonb(days),'[]'::jsonb),'warnings',warns);
end $$;

create or replace function public.update_shopee_deadline(p_order_id uuid,p_deadline date)
returns jsonb language sql security definer set search_path=public,pg_temp as $$
 select public.kmo_shopee_set_deadline(p_order_id,p_deadline,null)
$$;

create or replace function public.create_customer_order(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r jsonb; begin
 perform set_config('kmo.source','form',true);
 r:=public.kmo_order_submit((p_payload-'actor'-'source'-'ready_stock')||jsonb_build_object('ready_stock',false),'customer');
 return jsonb_build_object('id',r->'id','order_id',r->'order_id','start_date',(select to_jsonb(start_date) from public.orders where id=(r->>'id')::uuid),'due_date',r->'due_date');
end $$;

create or replace function public.create_shopee_order(p_payload jsonb)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare r jsonb; o public.orders%rowtype; begin
 perform set_config('kmo.source','shopee',true);
 r:=public.kmo_order_submit((p_payload-'actor'-'source'-'ready_stock')||jsonb_build_object('ready_stock',false),'Shopee'); select * into o from public.orders where id=(r->>'id')::uuid;
 return jsonb_build_object('id',o.id,'order_id',o.order_id,'start_date',o.start_date,'due_date',o.due_date,'shopee_deadline',o.shopee_deadline);
end $$;

create or replace function public.kmo_order_mark_ready_stock(p_order uuid,p_actor text default null)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; begin
 perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
 select * into o from public.orders where id=p_order for update;
 if not found then raise exception 'Order not found'; end if;
 if o.ready_stock then return jsonb_build_object('id',o.id,'ready_stock',true,'ready_date',o.ready_date); end if;
 if lower(coalesce(o.status,''))='in_progress' or exists(select 1 from public.production_allocations where order_id=p_order and work_date<=public.kmo_today()) then raise exception 'Order has already started production'; end if;
 perform set_config('kmo.actor',coalesce(nullif(p_actor,''),current_user),true); perform set_config('kmo.source','staff',true);
 delete from public.production_allocations where order_id=p_order and work_date>public.kmo_today();
 update public.orders set ready_stock=true,start_date=null,ready_date=public.kmo_today(),production_days=0,
   due_date=case when lower(coalesce(channel,''))='shopee' or lower(coalesce(priority,''))='shopee' then due_date else public.kmo_today() end where id=p_order;
 perform public.kmo_order_replan();
 return jsonb_build_object('id',p_order,'ready_stock',true,'ready_date',public.kmo_today());
end $$;

create or replace function public.kmo_day_has_capacity(p_day date,p_units numeric)
returns boolean language sql stable security definer set search_path=public,pg_temp as $$
 select coalesce((select sum(pa.units) from public.production_allocations pa where pa.work_date=p_day),0)+p_units<=
   (select (config_value#>>'{}')::numeric from public.kmo_queue_config where config_key='capacity')
$$;

create or replace function public.get_schedule_health()
returns jsonb language sql security definer set search_path=public,pg_temp as $$
 select coalesce(jsonb_agg(jsonb_build_object('work_date',work_date,'total_units',total_units,'shopee_units',shopee_units,'customer_units',customer_units,
   'over_units',greatest(0,total_units-cap),'reason',case when shopee_units>cap then 'shopee_over_capacity' else 'over_capacity' end) order by work_date),'[]'::jsonb)
 from (select pa.work_date,sum(pa.units)::numeric(6,2) total_units,
   sum(pa.units) filter(where pa.source='shopee')::numeric(6,2) shopee_units,
   sum(pa.units) filter(where pa.source='customer')::numeric(6,2) customer_units,
   (select (config_value#>>'{}')::numeric from public.kmo_queue_config where config_key='capacity') cap
  from public.production_allocations pa group by pa.work_date having sum(pa.units)>(select (config_value#>>'{}')::numeric from public.kmo_queue_config where config_key='capacity')) x
$$;

create or replace function public.get_upcoming_queue_density(from_date date,days integer default 7)
returns table(work_date date,units numeric,is_over_capacity boolean) language sql stable security definer set search_path=public,pg_temp as $$
 select d::date,coalesce(sum(pa.units),0)::numeric(6,2),coalesce(sum(pa.units),0)>(select (config_value#>>'{}')::numeric from public.kmo_queue_config where config_key='capacity')
 from generate_series(from_date,from_date+(days-1),interval '1 day') d left join public.production_allocations pa on pa.work_date=d::date group by d order by d
$$;

create or replace function public.rebuild_production_schedule()
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$ begin return public.kmo_order_replan(); end $$;

create or replace function public.update_order_status(p_order_id uuid,p_status text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare o public.orders%rowtype; begin
 perform pg_advisory_xact_lock(hashtext('kmo_production_schedule'));
 update public.orders set status=p_status where id=p_order_id returning * into o;
 if not found then raise exception 'Order not found'; end if;
 perform public.kmo_order_replan(); select * into o from public.orders where id=p_order_id;
 return jsonb_build_object('id',o.id,'order_id',o.order_id,'status',o.status,'start_date',o.start_date,'due_date',o.due_date);
end $$;

revoke all on function public.kmo_queue_is_workday(date),public.kmo_queue_workday_add(date,integer),public.kmo_queue_ready_date(date),public.kmo_queue_units_from_items(text[]),public.kmo_queue_emit(uuid,text,jsonb),public.kmo_order_audit_trigger(),public.kmo_order_replan(),public.kmo_queue_pickup_options(uuid,date,integer),public.kmo_queue_book_pickup(uuid,date),public.kmo_order_submit(jsonb,text),public.kmo_order_mark_ready_stock(uuid,text) from public,anon,authenticated;
grant execute on function public.kmo_queue_is_workday(date),public.kmo_queue_workday_add(date,integer),public.kmo_queue_ready_date(date),public.kmo_queue_units_from_items(text[]),public.kmo_queue_emit(uuid,text,jsonb),public.kmo_order_audit_trigger(),public.kmo_order_replan(),public.kmo_queue_pickup_options(uuid,date,integer),public.kmo_queue_book_pickup(uuid,date),public.kmo_order_submit(jsonb,text),public.kmo_order_mark_ready_stock(uuid,text) to service_role;
grant execute on function public.create_customer_order(jsonb),public.create_shopee_order(jsonb) to anon,authenticated,service_role;
revoke all on function public.kmo_shopee_set_deadline(uuid,date,text),public.update_shopee_deadline(uuid,date),public.rebuild_production_schedule(),public.update_order_status(uuid,text),public.get_upcoming_queue_density(date,integer) from public,anon,authenticated;
grant execute on function public.kmo_shopee_set_deadline(uuid,date,text),public.update_shopee_deadline(uuid,date),public.rebuild_production_schedule(),public.update_order_status(uuid,text),public.get_upcoming_queue_density(date,integer) to service_role;
grant execute on function public.get_schedule_health() to public,anon,authenticated,service_role;
