-- Staff access is handled by internal-proxy. Remove every public/anon policy
-- from intake forms and bucket-specific policies from vehicle intake images.
ALTER TABLE public.vehicle_intake_forms ENABLE ROW LEVEL SECURITY;
ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  p record;
  policy_roles text[];
  policy_expression text;
BEGIN
  FOR p IN
    SELECT schemaname, tablename, policyname, roles
    FROM pg_policies
    WHERE (schemaname = 'public' AND tablename = 'vehicle_intake_forms')
       OR (schemaname = 'storage' AND tablename = 'objects')
  LOOP
    policy_roles := p.roles::text[];

    IF p.schemaname = 'public' THEN
      IF 'anon' = ANY(policy_roles) OR 'public' = ANY(policy_roles) THEN
        IF 'authenticated' = ANY(policy_roles) OR 'service_role' = ANY(policy_roles) THEN
          RAISE NOTICE 'Dropping mixed-role vehicle intake policy %.%: % (roles=%)',
            p.schemaname, p.tablename, p.policyname, policy_roles;
        END IF;
        EXECUTE format('DROP POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
      END IF;
    ELSE
      SELECT concat_ws(' ', qual, with_check)
      INTO policy_expression
      FROM pg_policies
      WHERE schemaname = p.schemaname AND tablename = p.tablename AND policyname = p.policyname;

      IF ('anon' = ANY(policy_roles) OR 'public' = ANY(policy_roles)) THEN
        IF position('vehicle-intake-images' IN coalesce(policy_expression, '')) > 0 THEN
          IF 'authenticated' = ANY(policy_roles) OR 'service_role' = ANY(policy_roles) THEN
            RAISE NOTICE 'Dropping mixed-role vehicle storage policy %.%: % (roles=%)',
              p.schemaname, p.tablename, p.policyname, policy_roles;
          END IF;
          EXECUTE format('DROP POLICY %I ON %I.%I', p.policyname, p.schemaname, p.tablename);
        ELSE
          RAISE NOTICE 'Leaving generic/unrelated anon/public storage policy %.%: % (roles=%)',
            p.schemaname, p.tablename, p.policyname, policy_roles;
        END IF;
      END IF;
    END IF;
  END LOOP;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'vehicle_intake_forms'
      AND ('anon' = ANY(roles::text[]) OR 'public' = ANY(roles::text[]))
  ) THEN
    RAISE EXCEPTION 'vehicle_intake_forms still has anon/public policies after lockdown';
  END IF;

  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND ('anon' = ANY(roles::text[]) OR 'public' = ANY(roles::text[]))
      AND position('vehicle-intake-images' IN concat_ws(' ', qual, with_check)) > 0
  ) THEN
    RAISE EXCEPTION 'vehicle-intake-images still has anon/public storage policies after lockdown';
  END IF;
END
$$;

UPDATE storage.buckets
SET public = false
WHERE id = 'vehicle-intake-images';
