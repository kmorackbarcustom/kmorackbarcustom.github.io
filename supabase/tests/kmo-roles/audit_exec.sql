WITH allowed(signature) AS (
  VALUES
    ('create_shopee_order(p_payload jsonb, p_actor text)'),
    ('create_customer_order(p_payload jsonb, p_actor text)'),
    ('update_order_status(p_order_id uuid, p_status text, p_actor text)'),
    ('update_shopee_deadline(p_order_id uuid, p_deadline date, p_actor text)'),
    ('get_schedule_health()'),
    ('get_upcoming_queue_density(from_date date, days integer)')
), executable AS (
  SELECT p.oid, n.nspname || '.' || p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature,
         r.role_name
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace
  CROSS JOIN (VALUES ('kmo_summary_ro'::text),('kmo_assistant'::text)) r(role_name)
  WHERE n.nspname IN ('public','kmo_ai')
    AND has_function_privilege(r.role_name,p.oid,'EXECUTE')
), extras AS (
  SELECT signature,role_name FROM executable
  WHERE role_name='kmo_summary_ro'
     OR (role_name='kmo_assistant' AND signature NOT IN (SELECT 'kmo_ai.'||signature FROM allowed))
)
SELECT 'RESULT' AS row_type,
       CASE WHEN EXISTS(SELECT 1 FROM extras)
         THEN 'RED: EXTRA EXECUTE PRIVILEGE: ' || (SELECT string_agg(role_name||'='||signature, ', ' ORDER BY signature) FROM extras)
         ELSE 'GREEN: NO EXTRA EXECUTE PRIVILEGE' END AS detail
UNION ALL
SELECT 'FUNCTION', role_name||'='||signature FROM executable
ORDER BY row_type, detail;
