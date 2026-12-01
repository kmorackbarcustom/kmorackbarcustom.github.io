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
DECLARE v_result jsonb;
BEGIN
  IF nullif(btrim(coalesce(p_actor,'')),'') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  IF length(p_actor)>200 THEN RAISE EXCEPTION 'KMO_AI_ACTOR_INVALID'; END IF;
  v_result:=public.kmo_queue_propose(p_items,p_channel,p_due,p_from,p_exclude_order);
  PERFORM kmo_ai.write_audit('kmo_queue_propose','production_queue',coalesce(p_exclude_order::text,'proposal'),NULL,v_result,p_actor,
    jsonb_build_object('channel',p_channel,'due',p_due,'from',p_from,'exclude_order',p_exclude_order));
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
DECLARE v_result jsonb;
BEGIN
  IF nullif(btrim(coalesce(p_actor,'')),'') IS NULL THEN RAISE EXCEPTION 'KMO_AI_ACTOR_REQUIRED'; END IF;
  IF length(p_actor)>200 THEN RAISE EXCEPTION 'KMO_AI_ACTOR_INVALID'; END IF;
  v_result:=public.kmo_queue_place(p_order_id,p_items,p_day,p_confirmed_by,p_confirmation_note,p_moves);
  PERFORM kmo_ai.write_audit('kmo_queue_place','production_queue',p_order_id::text,NULL,v_result,p_actor,
    jsonb_build_object('work_date',p_day,'confirmed_by',p_confirmed_by,'confirmation_note',p_confirmation_note));
  RETURN v_result;
END
$fn$;
ALTER FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) OWNER TO postgres;
REVOKE ALL ON FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) FROM PUBLIC,anon,authenticated,service_role,kmo_summary_ro;
GRANT EXECUTE ON FUNCTION kmo_ai.kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text) TO kmo_assistant;
