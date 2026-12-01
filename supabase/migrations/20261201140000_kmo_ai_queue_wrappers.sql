-- KMO assistant queue entry points. public remains inaccessible to the role.
CREATE OR REPLACE FUNCTION kmo_ai.kmo_queue_propose(
  p_items jsonb,
  p_channel text,
  p_due date,
  p_from date DEFAULT NULL,
  p_exclude_order uuid DEFAULT NULL,
  p_actor text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp
AS $fn$
DECLARE
  v_result jsonb;
  v_actor text := p_actor;
  v_outcome text := 'ok';
  v_sqlstate text;
  v_code text := 'OK';
BEGIN
  IF nullif(btrim(coalesce(p_actor,'')),'') IS NULL THEN
    v_actor := 'kmo_assistant:actor_missing';
    v_outcome := 'rejected';
    v_code := 'KMO_AI_ACTOR_REQUIRED';
    v_result := jsonb_build_object('ok',false,'code',v_code,'message','ต้องระบุผู้ดำเนินการ','data',NULL);
  ELSIF length(p_actor)>200 THEN
    v_actor := 'kmo_assistant:actor_invalid';
    v_outcome := 'rejected';
    v_code := 'KMO_AI_ACTOR_INVALID';
    v_result := jsonb_build_object('ok',false,'code',v_code,'message','ข้อมูลผู้ดำเนินการไม่ถูกต้อง','data',NULL);
  ELSE
    BEGIN
      v_result:=public.kmo_queue_propose(p_items,p_channel,p_due,p_from,p_exclude_order);
      v_result := jsonb_build_object('ok',true,'code','OK','message','ดำเนินการสำเร็จ','data',v_result);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      IF v_sqlstate IN ('40001','40P01','57014') OR left(v_sqlstate,2) IN ('53','57','58') THEN
        RAISE;
      END IF;
      v_outcome := 'error';
      v_code := v_sqlstate;
      v_result := jsonb_build_object('ok',false,'code',v_code,'message','ไม่สามารถดำเนินการคิวได้','data',NULL);
    END;
  END IF;

  PERFORM kmo_ai.write_audit('kmo_queue_propose','production_queue',coalesce(p_exclude_order::text,'proposal'),NULL,v_result,v_actor,
    jsonb_build_object('outcome',v_outcome,'code',v_code,'channel',p_channel,'due',p_due,'from',p_from,'exclude_order',p_exclude_order));
  RETURN v_result;
END
$fn$;
ALTER FUNCTION kmo_ai.kmo_queue_propose(jsonb,text,date,date,uuid,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION kmo_ai.kmo_queue_propose(jsonb,text,date,date,uuid,text) FROM PUBLIC,anon,authenticated,service_role,kmo_summary_ro;
GRANT EXECUTE ON FUNCTION kmo_ai.kmo_queue_propose(jsonb,text,date,date,uuid,text) TO kmo_assistant;

CREATE OR REPLACE FUNCTION kmo_ai.kmo_queue_place(
  p_order_id uuid,
  p_items jsonb,
  p_day date,
  p_confirmed_by text,
  p_confirmation_note text,
  p_moves jsonb DEFAULT '[]'::jsonb,
  p_actor text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path=pg_catalog,public,pg_temp
AS $fn$
DECLARE
  v_result jsonb;
  v_before jsonb;
  v_actor text := p_actor;
  v_outcome text := 'ok';
  v_sqlstate text;
  v_code text := 'OK';
BEGIN
  SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id;

  IF nullif(btrim(coalesce(p_actor,'')),'') IS NULL THEN
    v_actor := 'kmo_assistant:actor_missing';
    v_outcome := 'rejected';
    v_code := 'KMO_AI_ACTOR_REQUIRED';
    v_result := jsonb_build_object('ok',false,'code',v_code,'message','ต้องระบุผู้ดำเนินการ','data',NULL);
  ELSIF length(p_actor)>200 THEN
    v_actor := 'kmo_assistant:actor_invalid';
    v_outcome := 'rejected';
    v_code := 'KMO_AI_ACTOR_INVALID';
    v_result := jsonb_build_object('ok',false,'code',v_code,'message','ข้อมูลผู้ดำเนินการไม่ถูกต้อง','data',NULL);
  ELSE
    BEGIN
      v_result:=public.kmo_queue_place(p_order_id,p_items,p_day,p_confirmed_by,p_confirmation_note,p_moves);
      v_result := jsonb_build_object('ok',true,'code','OK','message','ดำเนินการสำเร็จ','data',v_result);
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      IF v_sqlstate IN ('40001','40P01','57014') OR left(v_sqlstate,2) IN ('53','57','58') THEN
        RAISE;
      END IF;
      v_outcome := 'error';
      v_code := v_sqlstate;
      v_result := jsonb_build_object('ok',false,'code',v_code,'message','ไม่สามารถดำเนินการคิวได้','data',NULL);
    END;
  END IF;

  PERFORM kmo_ai.write_audit('kmo_queue_place','production_queue',coalesce(p_order_id::text,'unknown-order'),v_before,v_result,v_actor,
    jsonb_build_object('outcome',v_outcome,'code',v_code,'work_date',p_day,'confirmed_by',p_confirmed_by,'confirmation_note',p_confirmation_note));
  RETURN v_result;
END
$fn$;
ALTER FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) FROM PUBLIC,anon,authenticated,service_role,kmo_summary_ro;
GRANT EXECUTE ON FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) TO kmo_assistant;
