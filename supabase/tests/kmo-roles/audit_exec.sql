WITH allowed(signature) AS (
  VALUES
    ('create_shopee_order(p_payload jsonb, p_actor text)'),
    ('create_customer_order(p_payload jsonb, p_actor text)'),
    ('update_order_status(p_order_id uuid, p_status text, p_actor text)'),
    ('update_shopee_deadline(p_order_id uuid, p_deadline date, p_actor text)'),
    ('get_schedule_health()'),
    ('get_upcoming_queue_density(from_date date, days integer)')
), executable AS (
  SELECT p.oid, p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature
  FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
  WHERE n.nspname='kmo_ai' AND has_function_privilege('kmo_assistant',p.oid,'EXECUTE')
), extras AS (
  SELECT signature FROM executable WHERE signature NOT IN (SELECT signature FROM allowed)
)
SELECT 'RESULT' AS row_type,
       CASE WHEN EXISTS(SELECT 1 FROM extras)
         THEN 'RED: EXTRA EXECUTE PRIVILEGE: ' || (SELECT string_agg(signature, ', ' ORDER BY signature) FROM extras)
         ELSE 'GREEN: NO EXTRA EXECUTE PRIVILEGE' END AS detail
UNION ALL
SELECT 'FUNCTION', signature FROM executable
ORDER BY row_type, detail;
