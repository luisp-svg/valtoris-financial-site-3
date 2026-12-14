BEGIN;

ALTER TABLE public.opportunities
  ADD COLUMN estimated_revenue_cents bigint
  CHECK (estimated_revenue_cents BETWEEN 0 AND 999999999999);

CREATE TABLE public.opportunity_quotes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  opportunity_id uuid NOT NULL REFERENCES public.opportunities(id) ON DELETE RESTRICT,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 160),
  revenue_cents bigint NOT NULL CHECK (revenue_cents BETWEEN 0 AND 999999999999),
  selected_for_pending_revenue boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX opportunity_quotes_opportunity_idx ON public.opportunity_quotes(opportunity_id, id);
CREATE UNIQUE INDEX opportunity_quotes_one_pending_idx ON public.opportunity_quotes(opportunity_id)
  WHERE selected_for_pending_revenue;

ALTER TABLE public.opportunity_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.opportunity_quotes FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.opportunity_quotes TO authenticated;
GRANT INSERT (opportunity_id, label, revenue_cents),
      UPDATE (selected_for_pending_revenue) ON public.opportunity_quotes TO authenticated;

CREATE POLICY opportunity_quotes_read ON public.opportunity_quotes FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id AND o.deleted_at IS NULL));
CREATE POLICY opportunity_quotes_add ON public.opportunity_quotes FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id AND o.deleted_at IS NULL AND o.status IN ('open', 'on_hold')));
CREATE POLICY opportunity_quotes_select_pending ON public.opportunity_quotes FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id AND o.deleted_at IS NULL AND o.status IN ('open', 'on_hold')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.opportunities o WHERE o.id = opportunity_id AND o.deleted_at IS NULL AND o.status IN ('open', 'on_hold')));

CREATE VIEW public.master_pipeline_revenue WITH (security_invoker = true) AS
SELECT o.id, o.estimated_revenue_cents, q.revenue_cents AS pending_revenue_cents
FROM public.opportunities o
LEFT JOIN public.opportunity_quotes q ON q.opportunity_id = o.id AND q.selected_for_pending_revenue
WHERE o.deleted_at IS NULL AND o.status IN ('open', 'on_hold')
  AND (o.estimated_revenue_cents IS NOT NULL OR q.id IS NOT NULL);

REVOKE ALL ON public.master_pipeline_revenue FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.master_pipeline_revenue TO authenticated;

CREATE FUNCTION public.select_opportunity_pending_quote(p_opportunity_id uuid, p_quote_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
BEGIN
  PERFORM 1 FROM public.opportunities
  WHERE id = p_opportunity_id AND deleted_at IS NULL AND status IN ('open', 'on_hold')
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Opportunity unavailable' USING ERRCODE = '42501'; END IF;

  IF p_quote_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.opportunity_quotes WHERE id = p_quote_id AND opportunity_id = p_opportunity_id
  ) THEN
    RAISE EXCEPTION 'Quote does not belong to this opportunity' USING ERRCODE = '22023';
  END IF;

  UPDATE public.opportunity_quotes SET selected_for_pending_revenue = false
  WHERE opportunity_id = p_opportunity_id AND selected_for_pending_revenue AND id IS DISTINCT FROM p_quote_id;

  IF p_quote_id IS NOT NULL THEN
    UPDATE public.opportunity_quotes SET selected_for_pending_revenue = true
    WHERE id = p_quote_id AND opportunity_id = p_opportunity_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'Quote unavailable' USING ERRCODE = '42501'; END IF;
  END IF;
END;
$$;

CREATE FUNCTION public.move_master_pipeline_opportunities(p_household_id uuid, p_vertical_id uuid, p_moves jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  move record;
  current_opportunity public.opportunities%ROWTYPE;
BEGIN
  IF p_household_id IS NULL OR p_vertical_id IS NULL OR jsonb_typeof(p_moves) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'Invalid move selection' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_moves) = 0 THEN
    RAISE EXCEPTION 'Select at least one opportunity' USING ERRCODE = '22023';
  END IF;
  IF (SELECT count(DISTINCT entry->>'id') FROM jsonb_array_elements(p_moves) entry) <> jsonb_array_length(p_moves) THEN
    RAISE EXCEPTION 'Invalid or duplicate opportunity selection' USING ERRCODE = '22023';
  END IF;

  -- Acquire locks in a stable order. Any failed check also rolls back the existing
  -- RPC's stage, activity and audit writes for earlier entries in the batch.
  FOR move IN
    SELECT * FROM jsonb_to_recordset(p_moves)
      AS entry(id uuid, from_stage uuid, to_stage uuid, expected_updated_at timestamptz)
    ORDER BY id
  LOOP
    SELECT * INTO current_opportunity FROM public.opportunities
    WHERE id = move.id AND household_id = p_household_id
      AND service_vertical_id = p_vertical_id AND deleted_at IS NULL
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Opportunity unavailable' USING ERRCODE = '42501'; END IF;
    IF current_opportunity.stage_id IS DISTINCT FROM move.from_stage
      OR current_opportunity.updated_at IS DISTINCT FROM move.expected_updated_at THEN
      RAISE EXCEPTION 'Opportunity changed. Refresh the pipeline.' USING ERRCODE = '40001';
    END IF;
    IF move.to_stage IS NULL OR move.to_stage = move.from_stage THEN
      RAISE EXCEPTION 'Select a different destination stage' USING ERRCODE = '22023';
    END IF;
    PERFORM public.move_opportunity_stage(move.id, move.to_stage);
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.select_opportunity_pending_quote(uuid, uuid),
  public.move_master_pipeline_opportunities(uuid, uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.select_opportunity_pending_quote(uuid, uuid),
  public.move_master_pipeline_opportunities(uuid, uuid, jsonb) TO authenticated;

COMMIT;
