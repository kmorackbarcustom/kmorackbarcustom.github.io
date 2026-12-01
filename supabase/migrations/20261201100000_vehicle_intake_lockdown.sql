-- Lock down vehicle intake data and images. Staff access remains through internal-proxy.
ALTER TABLE public.vehicle_intake_forms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon select intake forms" ON public.vehicle_intake_forms;
DROP POLICY IF EXISTS "Allow anon insert intake forms" ON public.vehicle_intake_forms;
DROP POLICY IF EXISTS "Allow anon delete intake forms" ON public.vehicle_intake_forms;

ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow anon read vehicle images" ON storage.objects;
DROP POLICY IF EXISTS "Allow anon upload vehicle images" ON storage.objects;
DROP POLICY IF EXISTS "Allow anon delete vehicle images" ON storage.objects;

UPDATE storage.buckets
SET public = false
WHERE id = 'vehicle-intake-images';
