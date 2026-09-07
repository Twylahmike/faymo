CREATE POLICY "Staff manage client document files"
ON storage.objects FOR ALL TO authenticated
USING (bucket_id = 'client-documents' AND public.is_agency_staff())
WITH CHECK (bucket_id = 'client-documents' AND public.is_agency_staff());

CREATE POLICY "Clients read own document files"
ON storage.objects FOR SELECT TO authenticated
USING (
  bucket_id = 'client-documents'
  AND (storage.foldername(name))[1] = 'clients'
  AND public.is_client_owner(((storage.foldername(name))[2])::uuid)
);

CREATE POLICY "Clients upload own document files"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
  bucket_id = 'client-documents'
  AND (storage.foldername(name))[1] = 'clients'
  AND public.is_client_owner(((storage.foldername(name))[2])::uuid)
);