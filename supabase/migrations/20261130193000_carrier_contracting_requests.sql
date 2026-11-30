BEGIN;
CREATE TABLE public.carrier_contracting_requests (
  carrier_id uuid NOT NULL REFERENCES public.carriers(id),
  advisor_id uuid NOT NULL REFERENCES public.advisor_profiles(id),
  requested_on date NOT NULL CHECK (isfinite(requested_on)),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (advisor_id, carrier_id, requested_on)
);
ALTER TABLE public.carrier_contracting_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.carrier_contracting_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.carrier_contracting_requests TO authenticated;
GRANT INSERT (carrier_id, advisor_id, requested_on) ON public.carrier_contracting_requests TO authenticated;
CREATE POLICY contracting_read ON public.carrier_contracting_requests FOR SELECT TO authenticated
USING (public.crm_is_owner() OR (public.crm_is_advisor() AND advisor_id = public.crm_advisor_id()));
CREATE POLICY contracting_record ON public.carrier_contracting_requests FOR INSERT TO authenticated
WITH CHECK (requested_on <= (now() AT TIME ZONE 'America/Chicago')::date AND
  (public.crm_is_owner() OR (public.crm_is_advisor() AND advisor_id = public.crm_advisor_id())));
COMMIT;
