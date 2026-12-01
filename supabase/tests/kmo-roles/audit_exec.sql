WITH allowed(signature) AS (
  VALUES
    ('create_shopee_order(jsonb,text)'),
    ('create_customer_order(jsonb,text)'),
    ('update_order_status(uuid,text,text)'),
    ('update_shopee_deadline(uuid,date,text)'),
    ('get_schedule_health()'),
    ('get_upcoming_queue_density(date,integer)'),
    ('kmo_queue_propose(jsonb,text,date,date,uuid,text)'),
    ('kmo_queue_place(uuid,jsonb,date,text,text,jsonb,text)')
), executable AS (
  SELECT p.oid,p.oid::regprocedure::text AS signature,r.role_name
  FROM pg_catalog.pg_proc p
  JOIN pg_catalog.pg_namespace n ON n.oid=p.pronamespace
  CROSS JOIN (VALUES ('kmo_summary_ro'::text),('kmo_assistant'::text)) r(role_name)
  WHERE n.nspname='kmo_ai'
    AND has_function_privilege(r.role_name,p.oid,'EXECUTE')
), extras AS (
  SELECT signature,role_name FROM executable
  WHERE role_name='kmo_summary_ro'
     OR (role_name='kmo_assistant' AND signature NOT IN (SELECT 'kmo_ai.'||signature FROM allowed))
), settings AS (
  SELECT r.rolname,rs.setconfig
  FROM pg_catalog.pg_roles r
  LEFT JOIN pg_catalog.pg_db_role_setting s ON s.setrole=r.oid AND s.setdatabase=0
  LEFT JOIN LATERAL (SELECT s.setconfig) rs ON true
  WHERE r.rolname IN ('kmo_summary_ro','kmo_assistant')
)
SELECT 'RESULT' AS row_type,
       CASE WHEN EXISTS(SELECT 1 FROM extras)
         THEN 'RED: EXTRA EXECUTE PRIVILEGE: '||(SELECT string_agg(role_name||'='||signature,', ' ORDER BY signature) FROM extras)
         ELSE 'GREEN: NO EXTRA EXECUTE PRIVILEGE' END AS detail
UNION ALL
SELECT 'FUNCTION',role_name||'='||signature FROM executable
UNION ALL
SELECT 'SETTING',rolname||'='||coalesce(array_to_string(setconfig,','),'NULL') FROM settings
ORDER BY row_type,detail;
