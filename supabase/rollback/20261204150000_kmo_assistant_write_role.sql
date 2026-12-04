BEGIN;
DO $drop$
DECLARE r record;
BEGIN
  FOR r IN SELECT viewname FROM pg_views WHERE schemaname='assistant' LOOP
    EXECUTE format('DROP VIEW assistant.%I', r.viewname);
  END LOOP;
END
$drop$;
-- Views as they were in production on 2026-12-04.

CREATE VIEW assistant.bookings WITH (security_barrier=true) AS
 SELECT id,
    job_id,
        CASE
            WHEN (source IS NULL) THEN NULL::text
            ELSE regexp_replace(source, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS source,
        CASE
            WHEN (customer_name IS NULL) THEN NULL::text
            ELSE regexp_replace(customer_name, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS customer_name,
        CASE
            WHEN (line_uid IS NULL) THEN NULL::text
            ELSE md5(line_uid)
        END AS customer_key,
        CASE
            WHEN (brand IS NULL) THEN NULL::text
            ELSE regexp_replace(brand, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS brand,
        CASE
            WHEN (model IS NULL) THEN NULL::text
            ELSE regexp_replace(model, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS model,
        CASE
            WHEN (product IS NULL) THEN NULL::text
            ELSE regexp_replace(product, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS product,
        CASE
            WHEN (color IS NULL) THEN NULL::text
            ELSE regexp_replace(color, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS color,
    appointment_date,
    pickup_date,
        CASE
            WHEN (queue_status IS NULL) THEN NULL::text
            ELSE regexp_replace(queue_status, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS queue_status,
        CASE
            WHEN (production_status IS NULL) THEN NULL::text
            ELSE regexp_replace(production_status, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS production_status,
        CASE
            WHEN (note IS NULL) THEN NULL::text
            ELSE regexp_replace(note, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS note,
    created_at,
    customer_id,
    updated_at,
        CASE
            WHEN (assigned_mechanic_username IS NULL) THEN NULL::text
            ELSE regexp_replace(assigned_mechanic_username, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS assigned_mechanic_username,
        CASE
            WHEN (source_page IS NULL) THEN NULL::text
            ELSE regexp_replace(source_page, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS source_page
   FROM bookings;
REVOKE ALL ON assistant.bookings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.bookings TO kmo_assistant_q;

CREATE VIEW assistant.customers WITH (security_barrier=true) AS
 SELECT id,
        CASE
            WHEN (name IS NULL) THEN NULL::text
            ELSE regexp_replace(name, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS name,
        CASE
            WHEN (platform IS NULL) THEN NULL::text
            ELSE regexp_replace(platform, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS platform,
        CASE
            WHEN (line_uid IS NULL) THEN NULL::text
            ELSE md5(line_uid)
        END AS customer_key,
        CASE
            WHEN (notes IS NULL) THEN NULL::text
            ELSE regexp_replace(notes, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS notes,
    created_at,
    updated_at,
        CASE
            WHEN (line_display_name IS NULL) THEN NULL::text
            ELSE regexp_replace(line_display_name, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS line_display_name
   FROM customers;
REVOKE ALL ON assistant.customers FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.customers TO kmo_assistant_q;

CREATE VIEW assistant.holidays WITH (security_barrier=true) AS
 SELECT id,
    date,
        CASE
            WHEN (reason IS NULL) THEN NULL::text
            ELSE regexp_replace(reason, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS reason,
    created_at
   FROM holidays;
REVOKE ALL ON assistant.holidays FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.holidays TO kmo_assistant_q;

CREATE VIEW assistant.kmo_queue_config WITH (security_barrier=true) AS
 SELECT
        CASE
            WHEN (config_key IS NULL) THEN NULL::text
            ELSE regexp_replace(config_key, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS config_key,
        CASE
            WHEN (config_value IS NULL) THEN NULL::text
            ELSE regexp_replace((config_value)::text, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS config_value
   FROM kmo_queue_config;
REVOKE ALL ON assistant.kmo_queue_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.kmo_queue_config TO kmo_assistant_q;

CREATE VIEW assistant.kmo_queue_events WITH (security_barrier=true) AS
 SELECT id,
    order_id,
        CASE
            WHEN (kind IS NULL) THEN NULL::text
            ELSE regexp_replace(kind, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS kind,
    created_at,
    resolved_at
   FROM kmo_queue_events;
REVOKE ALL ON assistant.kmo_queue_events FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.kmo_queue_events TO kmo_assistant_q;

CREATE VIEW assistant.kmo_queue_pickups WITH (security_barrier=true) AS
 SELECT id,
    order_id,
    pickup_date,
    created_at
   FROM kmo_queue_pickups;
REVOKE ALL ON assistant.kmo_queue_pickups FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.kmo_queue_pickups TO kmo_assistant_q;

CREATE VIEW assistant.orders WITH (security_barrier=true) AS
 SELECT id,
    created_at,
    updated_at,
        CASE
            WHEN (customer_name IS NULL) THEN NULL::text
            ELSE regexp_replace(customer_name, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS customer_name,
    unit,
    production_days,
    start_date,
    due_date,
        CASE
            WHEN (status IS NULL) THEN NULL::text
            ELSE regexp_replace(status, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS status,
        CASE
            WHEN (line_user_id IS NULL) THEN NULL::text
            ELSE md5(line_user_id)
        END AS customer_key,
        CASE
            WHEN (priority IS NULL) THEN NULL::text
            ELSE regexp_replace(priority, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS priority,
    remaining_unit,
    order_id,
        CASE
            WHEN (channel IS NULL) THEN NULL::text
            ELSE regexp_replace(channel, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS channel,
        CASE
            WHEN (brand IS NULL) THEN NULL::text
            ELSE regexp_replace(brand, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS brand,
        CASE
            WHEN (model IS NULL) THEN NULL::text
            ELSE regexp_replace(model, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS model,
        CASE
            WHEN (items IS NULL) THEN NULL::text[]
            ELSE ARRAY( SELECT
                    CASE
                        WHEN (_kmo_el._kmo_el IS NULL) THEN NULL::text
                        ELSE regexp_replace(_kmo_el._kmo_el, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
                    END AS regexp_replace
               FROM unnest(orders.items) _kmo_el(_kmo_el))
        END AS items,
    shopee_order_id,
    shopee_deadline,
        CASE
            WHEN (color IS NULL) THEN NULL::text
            ELSE regexp_replace(color, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS color,
        CASE
            WHEN (delivery_type IS NULL) THEN NULL::text
            ELSE regexp_replace(delivery_type, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS delivery_type,
        CASE
            WHEN (assigned_mechanic_username IS NULL) THEN NULL::text
            ELSE regexp_replace(assigned_mechanic_username, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS assigned_mechanic_username,
        CASE
            WHEN (note IS NULL) THEN NULL::text
            ELSE regexp_replace(note, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS note,
        CASE
            WHEN (source_page IS NULL) THEN NULL::text
            ELSE regexp_replace(source_page, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS source_page,
    ready_date,
    ready_stock
   FROM orders;
REVOKE ALL ON assistant.orders FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.orders TO kmo_assistant_q;

CREATE VIEW assistant.production_allocations WITH (security_barrier=true) AS
 SELECT id,
    order_id,
    work_date,
    units,
        CASE
            WHEN (source IS NULL) THEN NULL::text
            ELSE regexp_replace(source, '(^|[^0-9๐-๙])(?:\+?[6๖][6๖][ \t\u00A0\r\n.-]*(?:\([0๐]\)[ \t\u00A0\r\n.-]*|[0๐][ \t\u00A0\r\n.-]*)?[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7,8}(?![0-9๐-๙])|\([0๐][ \t\u00A0\r\n.-]*[1-9๑-๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙])?\)[ \t\u00A0\r\n.-]*(?:[0-9๐-๙][ \t\u00A0\r\n.-]*){6,7}[0-9๐-๙](?![0-9๐-๙])|(?![0-3๐-๓][0-9๐-๙][-.][0-1๐-๑][0-9๐-๙][-.](?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}(?![0-9๐-๙]))(?![0-3๐-๓][0-9๐-๙][ \t\u00A0\r\n]+(?:19|20|25|๑๙|๒๐|๒๕)[0-9๐-๙]{2}[-.][0-1๐-๑][0-9๐-๙][-.][0-3๐-๓][0-9๐-๙](?![0-9๐-๙]))(?:[0๐][ \t\u00A0\r\n.-]*[689๖๘๙](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){8}|[0๐][ \t\u00A0\r\n.-]*[23457๒๓๔๕๗](?:[ \t\u00A0\r\n.-]*[0-9๐-๙]){7})(?![0-9๐-๙]))'::text, '\1[เบอร์]'::text, 'g'::text)
        END AS source,
    created_at
   FROM production_allocations;
REVOKE ALL ON assistant.production_allocations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON assistant.production_allocations TO kmo_assistant_q;

DROP POLICY IF EXISTS kmo_assistant_w_select ON public.products;
DROP POLICY IF EXISTS kmo_assistant_w_insert ON public.products;
DROP POLICY IF EXISTS kmo_assistant_w_update ON public.products;
DROP POLICY IF EXISTS kmo_assistant_w_select ON public.shop_faqs;
DROP POLICY IF EXISTS kmo_assistant_w_insert ON public.shop_faqs;
DROP POLICY IF EXISTS kmo_assistant_w_update ON public.shop_faqs;
DROP POLICY IF EXISTS kmo_assistant_w_select ON public.holidays;
DROP POLICY IF EXISTS kmo_assistant_w_insert ON public.holidays;
DROP POLICY IF EXISTS kmo_assistant_w_update ON public.holidays;
DROP POLICY IF EXISTS kmo_assistant_w_select ON public.customers;
DROP POLICY IF EXISTS kmo_assistant_w_insert ON public.customers;
DROP POLICY IF EXISTS kmo_assistant_w_update ON public.customers;
DROP POLICY IF EXISTS kmo_assistant_w_select ON public.vehicle_intake_forms;
DROP POLICY IF EXISTS kmo_assistant_w_insert ON public.vehicle_intake_forms;
DROP POLICY IF EXISTS kmo_assistant_w_update ON public.vehicle_intake_forms;
DROP POLICY IF EXISTS kmo_assistant_w_select ON public.kmo_queue_config;
DROP POLICY IF EXISTS kmo_assistant_w_insert ON public.kmo_queue_config;
DROP POLICY IF EXISTS kmo_assistant_w_update ON public.kmo_queue_config;
REVOKE ALL ON public.products, public.shop_faqs, public.holidays, public.customers, public.vehicle_intake_forms, public.kmo_queue_config FROM kmo_assistant_w;
REVOKE ALL ON SEQUENCE public.holidays_id_seq FROM kmo_assistant_w;
REVOKE EXECUTE ON FUNCTION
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
FROM kmo_assistant_w;
DROP FUNCTION IF EXISTS public.kmo_booking_update(text,jsonb), public.kmo_order_update(text,jsonb), public.kmo_order_create(jsonb,text);
REVOKE USAGE ON SCHEMA public FROM kmo_assistant_w;
DROP ROLE IF EXISTS kmo_assistant_w;
COMMIT;
