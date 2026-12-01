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
  v_status text := 'succeeded';
  v_sqlstate text;
  v_reason text;
BEGIN
  IF nullif(btrim(coalesce(p_actor,'')),'') IS NULL THEN
    v_actor := 'kmo_assistant:actor_missing';
    v_status := 'denied';
    v_reason := 'KMO_AI_ACTOR_REQUIRED';
    v_result := jsonb_build_object('ok',false,'error_code',v_reason);
  ELSIF length(p_actor)>200 THEN
    v_actor := 'kmo_assistant:actor_invalid';
    v_status := 'denied';
    v_reason := 'KMO_AI_ACTOR_INVALID';
    v_result := jsonb_build_object('ok',false,'error_code',v_reason);
  ELSE
    BEGIN
      v_result:=public.kmo_queue_propose(p_items,p_channel,p_due,p_from,p_exclude_order);
      IF v_result->>'ok'='false' THEN v_status := 'denied'; END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      v_status := 'error';
      v_result := jsonb_build_object('ok',false,'error_code','KMO_QUEUE_OPERATION_FAILED','sqlstate',v_sqlstate);
    END;
  END IF;

  PERFORM kmo_ai.write_audit('kmo_queue_propose','production_queue',coalesce(p_exclude_order::text,'proposal'),NULL,v_result,v_actor,
    jsonb_build_object('status',v_status,'reason',v_reason,'channel',p_channel,'due',p_due,'from',p_from,'exclude_order',p_exclude_order));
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
  v_status text := 'succeeded';
  v_sqlstate text;
  v_reason text;
BEGIN
  SELECT to_jsonb(o) INTO v_before FROM public.orders o WHERE o.id=p_order_id;

  IF nullif(btrim(coalesce(p_actor,'')),'') IS NULL THEN
    v_actor := 'kmo_assistant:actor_missing';
    v_status := 'denied';
    v_reason := 'KMO_AI_ACTOR_REQUIRED';
    v_result := jsonb_build_object('ok',false,'error_code',v_reason);
  ELSIF length(p_actor)>200 THEN
    v_actor := 'kmo_assistant:actor_invalid';
    v_status := 'denied';
    v_reason := 'KMO_AI_ACTOR_INVALID';
    v_result := jsonb_build_object('ok',false,'error_code',v_reason);
  ELSE
    BEGIN
      v_result:=public.kmo_queue_place(p_order_id,p_items,p_day,p_confirmed_by,p_confirmation_note,p_moves);
      IF v_result->>'ok'='false' THEN v_status := 'denied'; END IF;
    EXCEPTION WHEN OTHERS THEN
      GET STACKED DIAGNOSTICS v_sqlstate = RETURNED_SQLSTATE;
      v_status := 'error';
      v_result := jsonb_build_object('ok',false,'error_code','KMO_QUEUE_OPERATION_FAILED','sqlstate',v_sqlstate);
    END;
  END IF;

  PERFORM kmo_ai.write_audit('kmo_queue_place','production_queue',coalesce(p_order_id::text,'unknown-order'),v_before,v_result,v_actor,
    jsonb_build_object('status',v_status,'reason',v_reason,'work_date',p_day,'confirmed_by',p_confirmed_by,'confirmation_note',p_confirmation_note));
  RETURN v_result;
END
$fn$;
ALTER FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) FROM PUBLIC,anon,authenticated,service_role,kmo_summary_ro;
GRANT EXECUTE ON FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) TO kmo_assistant;
