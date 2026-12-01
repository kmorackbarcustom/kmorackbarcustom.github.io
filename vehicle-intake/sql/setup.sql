-- Setup for vehicle_intake_forms table
CREATE TABLE IF NOT EXISTS vehicle_intake_forms (
  id UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  
  -- ข้อมูลลูกค้า
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  intake_date DATE NOT NULL DEFAULT CURRENT_DATE,
  
  -- ข้อมูลรถ
  vehicle_brand TEXT NOT NULL,
  vehicle_model TEXT NOT NULL,
  vehicle_color TEXT,
  license_plate TEXT NOT NULL,
  mileage INTEGER,
  vin_number TEXT,
  
  -- สภาพรถ
  damage_notes TEXT,
  customer_complaint TEXT,
  accessories TEXT,
  note TEXT,
  
  -- รูปภาพ (JSON array of URLs)
  image_urls JSONB DEFAULT '[]'::jsonb,
  
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index สำหรับค้นหา
CREATE INDEX IF NOT EXISTS idx_license_plate ON vehicle_intake_forms(license_plate);
CREATE INDEX IF NOT EXISTS idx_customer_phone ON vehicle_intake_forms(customer_phone);
CREATE INDEX IF NOT EXISTS idx_intake_date ON vehicle_intake_forms(intake_date);

-- Staff access is handled by internal-proxy. Remove anon/public table access below.
ALTER TABLE vehicle_intake_forms ENABLE ROW LEVEL SECURITY;

-- Storage Bucket: vehicle-intake-images
INSERT INTO storage.buckets (id, name, public)
VALUES ('vehicle-intake-images', 'vehicle-intake-images', false)
ON CONFLICT (id) DO UPDATE SET public = false;

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

-- Remove policies by role and target, not by a fixed policy name.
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
