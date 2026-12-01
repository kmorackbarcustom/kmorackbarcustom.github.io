DO $owned_roles$
DECLARE r record; actor_name text := session_user;
BEGIN
  FOR r IN SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('kmo_assistant','kmo_summary_ro') LOOP
    EXECUTE format('GRANT %I TO %I',r.rolname,actor_name);
    EXECUTE format('REASSIGN OWNED BY %I TO postgres',r.rolname);
    EXECUTE format('DROP OWNED BY %I',r.rolname);
    EXECUTE format('REVOKE %I FROM %I',r.rolname,actor_name);
  END LOOP;
END $owned_roles$;

DO $restore_public$
DECLARE r record; a record; grantee_name text; grantor_name text;
BEGIN
  IF to_regnamespace('kmo_ai') IS NOT NULL AND to_regclass('kmo_ai.public_acl_snapshot') IS NOT NULL THEN
    FOR r IN SELECT rolname FROM pg_catalog.pg_roles
      WHERE rolname <> (SELECT owner_name FROM kmo_ai.public_acl_snapshot WHERE snapshot_id=true)
    LOOP
      EXECUTE format('REVOKE ALL ON SCHEMA public FROM %I',r.rolname);
    END LOOP;
    REVOKE ALL ON SCHEMA public FROM PUBLIC;
    FOR a IN
      SELECT e.grantee,e.grantor,e.privilege_type,e.is_grantable,x.ord
      FROM kmo_ai.public_acl_snapshot s
      CROSS JOIN LATERAL unnest(coalesce(s.acl,acldefault('n',s.owner_name::regrole))) WITH ORDINALITY x(item,ord)
      CROSS JOIN LATERAL aclexplode(ARRAY[x.item]) e
      WHERE s.snapshot_id=true AND e.grantee <> s.owner_name::regrole::oid
      ORDER BY x.ord,e.privilege_type
    LOOP
      grantee_name:=CASE WHEN a.grantee=0 THEN 'PUBLIC' ELSE (SELECT rolname FROM pg_catalog.pg_roles WHERE oid=a.grantee) END;
      grantor_name:=(SELECT rolname FROM pg_catalog.pg_roles WHERE oid=a.grantor);
      IF grantee_name IS NOT NULL AND grantor_name IS NOT NULL THEN
        EXECUTE format('GRANT %s ON SCHEMA public TO %s%s GRANTED BY %I',a.privilege_type,
          CASE WHEN grantee_name='PUBLIC' THEN 'PUBLIC' ELSE quote_ident(grantee_name) END,
          CASE WHEN a.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END,grantor_name);
      END IF;
    END LOOP;
  END IF;
END $restore_public$;

DROP SCHEMA IF EXISTS kmo_ai CASCADE;
DROP ROLE IF EXISTS kmo_assistant;
DROP ROLE IF EXISTS kmo_summary_ro;
