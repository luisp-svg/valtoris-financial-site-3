import type { SupabaseClient } from '@supabase/supabase-js'
import { fetchOpportunityPipelineOptions, fetchOpportunityServiceVerticalOptions, fetchOpportunityStageOptionsForPipelines } from './opportunitiesApi'
import type { PipelineRevenue } from './masterPipelineModel'

export async function fetchMasterCatalog(client: SupabaseClient, visiblePipelineIds: readonly string[]) {
  const [verticals, pipelines] = await Promise.all([
    fetchOpportunityServiceVerticalOptions(client),
    fetchOpportunityPipelineOptions(client),
  ])
  const stages = await fetchOpportunityStageOptionsForPipelines(client, [...visiblePipelineIds, ...pipelines.map(pipeline => pipeline.id)])
  return { verticals, pipelines, stages }
}

export async function fetchMasterRevenue(client: SupabaseClient) {
  const amounts = new Map<string, PipelineRevenue>()
  let cursor: string | undefined
  for (;;) {
    let query = client.from('master_pipeline_revenue')
      .select('id,estimated_revenue_cents,pending_revenue_cents').order('id').limit(200)
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error) throw error
    if (!data?.length) return amounts
    for (const row of data) {
      amounts.set(row.id, { estimate: row.estimated_revenue_cents, pending: row.pending_revenue_cents })
      cursor = row.id
    }
  }
}

export type MasterQuote = {
  id: string
  opportunity_id: string
  label: string
  revenue_cents: number
  selected_for_pending_revenue: boolean
}

export async function fetchMasterQuotes(client: SupabaseClient, householdId: string) {
  const quotes: MasterQuote[] = []
  let cursor: string | undefined
  for (;;) {
    let query = client.from('opportunity_quotes')
      .select('id,opportunity_id,label,revenue_cents,selected_for_pending_revenue,opportunities!inner(household_id)')
      .eq('opportunities.household_id', householdId).order('id').limit(200)
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error) throw error
    if (!data?.length) return quotes
    quotes.push(...data)
    cursor = data[data.length - 1].id
  }
}

export async function fetchMasterEstimates(client: SupabaseClient, householdId: string) {
  const estimates = new Map<string, number>()
  let cursor: string | undefined
  for (;;) {
    let query = client.from('opportunities').select('id,estimated_revenue_cents')
      .eq('household_id', householdId).is('deleted_at', null).not('estimated_revenue_cents', 'is', null)
      .order('id').limit(200)
    if (cursor) query = query.gt('id', cursor)
    const { data, error } = await query
    if (error) throw error
    if (!data?.length) return estimates
    for (const row of data) {
      estimates.set(row.id, row.estimated_revenue_cents)
      cursor = row.id
    }
  }
}

export function parsePipelineDollars(value: string) {
  const trimmed = value.trim()
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(trimmed)) throw new Error('Enter a dollar amount with up to two decimal places.')
  const [dollars, cents = ''] = trimmed.split('.')
  return Number(dollars) * 100 + Number(cents.padEnd(2, '0'))
}
