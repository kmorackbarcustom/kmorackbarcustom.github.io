-- KMO assistant: one write role without DELETE, and read views over all of public.
-- Orders/bookings are written only through shop functions. Other shop tables: INSERT/UPDATE.
-- Existing grants of PUBLIC and other roles are not touched.
BEGIN;

DO $role$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kmo_assistant_w') THEN
    CREATE ROLE kmo_assistant_w NOLOGIN;
  END IF;
END
$role$;
GRANT USAGE ON SCHEMA public TO kmo_assistant_w;

CREATE OR REPLACE FUNCTION public.kmo_booking_update(p_job_id text, p_changes jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  b public.bookings%ROWTYPE;
  changed public.bookings%ROWTYPE;
  k text;
  sets text[] := ARRAY[]::text[];
  r public.bookings%ROWTYPE;
  appt date;
  pickup date;
  d date;
  workdays integer;
  note_text text;
BEGIN
  IF p_job_id IS NULL OR btrim(p_job_id) = '' OR jsonb_typeof(p_changes) <> 'object' OR p_changes = '{}'::jsonb THEN
    RAISE EXCEPTION 'KMO_BAD_REQUEST';
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_changes) x
    WHERE x NOT IN ('customer_name','phone','line_uid','brand','model','product','color','price','deposit',
      'appointment_date','pickup_date','queue_status','production_status','note_append','assigned_mechanic_username',
      'source','estimated_total')) THEN RAISE EXCEPTION 'KMO_FIELD_NOT_ALLOWED'; END IF;
  IF p_changes ? 'note_append' AND jsonb_typeof(p_changes->'note_append') <> 'string' THEN RAISE EXCEPTION 'KMO_BAD_NOTE'; END IF;
  IF p_changes ? 'queue_status' AND p_changes->>'queue_status' NOT IN ('รอตรวจสอบ','ยืนยัน','ยืนยันแล้ว','มาแล้ว','เสร็จสิ้น','ยกเลิก') THEN RAISE EXCEPTION 'KMO_BAD_QUEUE_STATUS'; END IF;
  IF p_changes ? 'production_status' AND p_changes->>'production_status' NOT IN ('รอเริ่มงาน','กำลังทำ','เสร็จ','ส่งมอบแล้ว','ยังไม่มา','ยกเลิก') THEN RAISE EXCEPTION 'KMO_BAD_PRODUCTION_STATUS'; END IF;

  SELECT * INTO b FROM public.bookings WHERE job_id=p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'KMO_BOOKING_NOT_FOUND'; END IF;
  appt := coalesce(nullif(p_changes->>'appointment_date','')::date,b.appointment_date);
  pickup := coalesce(nullif(p_changes->>'pickup_date','')::date,b.pickup_date);
  IF NOT isfinite(appt) OR NOT isfinite(pickup) THEN RAISE EXCEPTION 'KMO_BAD_REQUEST'; END IF;
  IF p_changes ? 'appointment_date' OR p_changes ? 'pickup_date' OR p_changes ? 'queue_status' OR p_changes ? 'production_status' THEN
    -- Match create_booking's per-date advisory key while protecting both old and new days.
    FOR d IN SELECT DISTINCT x FROM unnest(ARRAY[b.appointment_date,appt]) x WHERE x IS NOT NULL ORDER BY x LOOP
      PERFORM pg_advisory_xact_lock(hashtext('kmo:booking:' || to_char(d,'YYYY-MM-DD')));
    END LOOP;
  END IF;
  IF p_changes ? 'appointment_date' OR p_changes ? 'pickup_date' THEN
    IF appt IS NULL OR appt < public.kmo_today() THEN RAISE EXCEPTION 'KMO_APPOINT_PAST'; END IF;
    IF extract(dow FROM appt)::integer = ANY(public.kmo_closed_weekdays()) THEN RAISE EXCEPTION 'KMO_APPOINT_CLOSED_WEEKDAY'; END IF;
    IF EXISTS (SELECT 1 FROM public.holidays WHERE date=appt) THEN RAISE EXCEPTION 'KMO_APPOINT_HOLIDAY'; END IF;
    IF pickup IS NULL OR pickup < appt THEN RAISE EXCEPTION 'KMO_PICKUP_BEFORE_APPOINT'; END IF;
    IF pickup-appt > 180 THEN RAISE EXCEPTION 'KMO_BAD_REQUEST'; END IF;
    SELECT count(*)::integer INTO workdays FROM (
      SELECT 1 FROM generate_series(appt,pickup,interval '1 day') d(day)
      WHERE extract(dow FROM d.day)::integer <> ALL(public.kmo_closed_weekdays())
        AND NOT EXISTS (SELECT 1 FROM public.holidays h WHERE h.date=d.day::date)
      LIMIT public.kmo_min_booking_workdays()
    ) q;
    IF workdays < public.kmo_min_booking_workdays() THEN RAISE EXCEPTION 'KMO_MIN_WORKDAYS'; END IF;
  END IF;
  IF public.booking_uses_slot(coalesce(p_changes->>'queue_status',b.queue_status),coalesce(p_changes->>'production_status',b.production_status))
    AND ((p_changes ? 'appointment_date' AND appt IS DISTINCT FROM b.appointment_date)
      OR (NOT public.booking_uses_slot(b.queue_status,b.production_status) AND (p_changes ? 'queue_status' OR p_changes ? 'production_status')))
    AND (SELECT count(*) FROM public.bookings x WHERE x.appointment_date=appt AND x.id<>b.id
      AND public.booking_uses_slot(x.queue_status,x.production_status)) >= public.kmo_booking_daily_cap() THEN
    RAISE EXCEPTION 'KMO_DAY_FULL';
  END IF;

  r := jsonb_populate_record(b, p_changes - 'note_append');
  FOREACH k IN ARRAY ARRAY['customer_name','phone','line_uid','brand','model','product','color','price','deposit',
      'appointment_date','pickup_date','queue_status','production_status','assigned_mechanic_username','source','estimated_total'] LOOP
    IF p_changes ? k THEN sets := array_append(sets,format('%I = ($1).%I',k,k)); END IF;
  END LOOP;
  IF p_changes ? 'note_append' THEN
    note_text := nullif(btrim(p_changes->>'note_append'),'');
    IF note_text IS NOT NULL THEN sets := array_append(sets,format('note = CASE WHEN note IS NULL OR note = %L THEN $2 ELSE note || chr(10) || $2 END','')); END IF;
  END IF;
  IF cardinality(sets)=0 THEN RAISE EXCEPTION 'KMO_NO_CHANGES'; END IF;
  PERFORM set_config('kmo.actor','assistant-owner',true);
  EXECUTE 'UPDATE public.bookings SET '||array_to_string(sets,', ')||' WHERE id=$1.id RETURNING *'
    INTO changed USING r, note_text;
  RETURN jsonb_build_object('job_id',changed.job_id,'id',changed.id,'queue_status',changed.queue_status,
    'production_status',changed.production_status,'appointment_date',changed.appointment_date,'pickup_date',changed.pickup_date);
END
$function$;

CREATE OR REPLACE FUNCTION public.kmo_order_update(p_order_id text, p_changes jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
DECLARE
  oid uuid;
  o public.orders%ROWTYPE;
  r public.orders%ROWTYPE;
  k text;
  sets text[] := ARRAY[]::text[];
  result jsonb;
  new_status text;
BEGIN
  IF p_order_id IS NULL OR btrim(p_order_id)='' OR jsonb_typeof(p_changes)<>'object' OR p_changes='{}'::jsonb THEN RAISE EXCEPTION 'KMO_BAD_REQUEST'; END IF;
  IF EXISTS (SELECT 1 FROM jsonb_object_keys(p_changes) x WHERE x NOT IN
    ('customer_name','brand','model','color','items','note_append','channel','priority','status','shopee_order_id','ready_stock','delivery_type','delivery_address','assigned_mechanic_username'))
    THEN RAISE EXCEPTION 'KMO_FIELD_NOT_ALLOWED'; END IF;
  IF p_changes ? 'status' AND p_changes->>'status' NOT IN ('pending','in_progress','done','completed','cancelled','canceled') THEN RAISE EXCEPTION 'KMO_BAD_ORDER_STATUS'; END IF;
  IF p_changes ? 'note_append' AND jsonb_typeof(p_changes->'note_append')<>'string' THEN RAISE EXCEPTION 'KMO_BAD_NOTE'; END IF;
  SELECT id INTO oid FROM public.orders WHERE order_id=p_order_id OR id::text=p_order_id ORDER BY (order_id=p_order_id) DESC LIMIT 1 FOR UPDATE;
  IF oid IS NULL THEN RAISE EXCEPTION 'KMO_ORDER_NOT_FOUND'; END IF;
  SELECT * INTO o FROM public.orders WHERE id=oid;
  r := jsonb_populate_record(o,p_changes-'note_append'-'status');
  FOREACH k IN ARRAY ARRAY['customer_name','brand','model','color','items','channel','priority','shopee_order_id',
      'ready_stock','delivery_type','delivery_address','assigned_mechanic_username'] LOOP
    IF p_changes ? k THEN sets:=array_append(sets,format('%I = ($1).%I',k,k)); END IF;
  END LOOP;
  IF p_changes ? 'note_append' AND nullif(btrim(p_changes->>'note_append'),'') IS NOT NULL THEN
    sets:=array_append(sets,format('note = CASE WHEN note IS NULL OR note = %L THEN $2 ELSE note || chr(10) || $2 END',''));
  END IF;
  PERFORM set_config('kmo.actor','assistant-owner',true);
  IF cardinality(sets)>0 THEN
    EXECUTE 'UPDATE public.orders SET '||array_to_string(sets,', ')||' WHERE id=$1.id' USING r,p_changes->>'note_append';
  END IF;
  IF p_changes ? 'status' THEN
    new_status:=p_changes->>'status';
    result:=public.update_order_status(oid,new_status);
  ELSIF EXISTS (SELECT 1 FROM jsonb_object_keys(p_changes) x WHERE x IN ('items','channel','priority','ready_stock')) THEN
    result:=public.kmo_order_replan();
  ELSE
    result:=jsonb_build_object('ok',true);
  END IF;
  SELECT * INTO o FROM public.orders WHERE id=oid;
  RETURN jsonb_build_object('id',o.id,'order_id',o.order_id,'status',o.status,'start_date',o.start_date,
    'due_date',o.due_date,'ready_date',o.ready_date,'replan',result);
END
$function$;

CREATE OR REPLACE FUNCTION public.kmo_order_create(p_payload jsonb, p_channel text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $function$
BEGIN
  IF p_channel NOT IN ('Shopee','LINE','Facebook','หน้าร้าน','อื่นๆ') THEN RAISE EXCEPTION 'KMO_BAD_CHANNEL'; END IF;
  PERFORM set_config('kmo.actor','assistant-owner',true);
  PERFORM set_config('kmo.source','assistant',true);
  RETURN public.kmo_order_submit(coalesce(p_payload,'{}'::jsonb)||jsonb_build_object('actor','assistant-owner'),p_channel);
END
$function$;

REVOKE ALL ON FUNCTION public.kmo_booking_update(text,jsonb), public.kmo_order_update(text,jsonb), public.kmo_order_create(jsonb,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION
  public.create_booking(jsonb,uuid),
  public.kmo_booking_update(text,jsonb),
  public.kmo_order_create(jsonb,text),
  public.kmo_order_update(text,jsonb),
  public.update_order_status(uuid,text),
  public.kmo_shopee_set_deadline(uuid,date,text),
  public.kmo_queue_book_pickup(uuid,date),
  public.kmo_order_mark_ready_stock(uuid,text),
  public.update_shop_config_setting(text,text),
  public.get_booking_availability(date,date),
  public.get_schedule_health()
TO kmo_assistant_w;

GRANT SELECT, INSERT, UPDATE ON public.products, public.shop_faqs, public.holidays, public.customers, public.vehicle_intake_forms, public.kmo_queue_config TO kmo_assistant_w;
GRANT USAGE ON SEQUENCE public.holidays_id_seq TO kmo_assistant_w;


DO $policies$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['products','shop_faqs','holidays','customers','vehicle_intake_forms','kmo_queue_config'] LOOP
    EXECUTE format('CREATE POLICY kmo_assistant_w_select ON public.%I FOR SELECT TO kmo_assistant_w USING (true)', t);
    EXECUTE format('CREATE POLICY kmo_assistant_w_insert ON public.%I FOR INSERT TO kmo_assistant_w WITH CHECK (true)', t);
    EXECUTE format('CREATE POLICY kmo_assistant_w_update ON public.%I FOR UPDATE TO kmo_assistant_w USING (true) WITH CHECK (true)', t);
  END LOOP;
END
$policies$;

-- Read side: kmo_assistant_q sees every public table through assistant views (owner rights),
-- except the staff passcode material.
DO $views$
DECLARE r record;
BEGIN
  FOR r IN SELECT viewname FROM pg_views WHERE schemaname='assistant' LOOP
    EXECUTE format('DROP VIEW assistant.%I', r.viewname);
  END LOOP;
  FOR r IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p') AND c.relname <> 'line_staff_auth_attempts' ORDER BY 1 LOOP
    EXECUTE format('CREATE VIEW assistant.%I WITH (security_barrier=true) AS SELECT * FROM public.%I%s', r.relname, r.relname,
      CASE WHEN r.relname='system_settings' THEN ' WHERE key <> ''staff_passcode_verifier''' ELSE '' END);
    EXECUTE format('REVOKE ALL ON assistant.%I FROM PUBLIC, anon, authenticated', r.relname);
    EXECUTE format('GRANT SELECT ON assistant.%I TO kmo_assistant_q', r.relname);
  END LOOP;
END
$views$;

DO $assert$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')
      AND (has_table_privilege('kmo_assistant_w',c.oid,'DELETE') OR has_table_privilege('kmo_assistant_w',c.oid,'TRUNCATE')))
  THEN RAISE EXCEPTION 'kmo_assistant_w can delete'; END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='public' AND c.relkind IN ('r','p')
      AND c.relname <> ALL (ARRAY['products', 'shop_faqs', 'holidays', 'customers', 'vehicle_intake_forms', 'kmo_queue_config'])
      AND (has_table_privilege('kmo_assistant_w',c.oid,'INSERT') OR has_table_privilege('kmo_assistant_w',c.oid,'UPDATE')))
  THEN RAISE EXCEPTION 'kmo_assistant_w can write outside the allowed tables'; END IF;
  IF to_regclass('assistant.line_staff_auth_attempts') IS NOT NULL THEN RAISE EXCEPTION 'auth attempts exposed'; END IF;
  IF EXISTS (SELECT 1 FROM assistant.system_settings WHERE key='staff_passcode_verifier') THEN RAISE EXCEPTION 'passcode exposed'; END IF;
END
$assert$;

COMMIT;
