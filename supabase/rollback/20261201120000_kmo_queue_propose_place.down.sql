-- Run only when the queue RPC is retired and no placement audit is required.
drop function if exists public.kmo_queue_place(uuid,jsonb,date,text,text,jsonb);
drop function if exists public.kmo_queue_propose(jsonb,text,date,date,uuid);
drop function if exists public.kmo_queue_check_day(date,numeric,text,date,uuid);
drop function if exists public.kmo_queue_units(jsonb);
drop table if exists public.kmo_queue_placements;
drop table if exists public.kmo_queue_config;
drop table if exists public.kmo_queue_unit_table;
