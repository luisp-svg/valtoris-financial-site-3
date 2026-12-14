import { getOpportunityHouseholdLabel } from './opportunitiesApi'
import type { OpportunityListItem, OpportunityStageOption } from './types'

export const MASTER_COLUMNS = [
  ['identified', 'Identified'],
  ['discovery', 'Discovery'],
  ['presented', 'Presented'],
  ['started', 'Application / Onboarding'],
  ['processing', 'Processing / Fulfillment'],
  ['won', 'Won / Complete'],
  ['review', 'Review'],
  ['lost', 'Closed / Lost'],
  ['other', 'Other stages'],
] as const

export type MasterColumn = typeof MASTER_COLUMNS[number][0]

const stagesByColumn: Partial<Record<MasterColumn, string[]>> = {
  identified: ['identified', 'opportunity_identified'],
  discovery: ['fact_finder', 'information_needed', 'quote_requested', 'retirement_assessment', 'strategy_session', 'consultation_scheduled', 'consultation'],
  presented: ['recommendation_presented', 'quote_presented', 'recommendation_review', 'presented'],
  started: ['application_started', 'application_transfer', 'intake_started', 'documents_needed'],
  processing: ['submitted', 'underwriting', 'approved', 'processing', 'drafting', 'client_review', 'student_loan_fulfillment', 'student_loan_processing'],
  review: ['annual_review', 'renewal_review'],
}

export function masterColumnForStage(stage: OpportunityStageOption | undefined, studentLoanWorkflow: boolean): MasterColumn {
  if (!stage) return 'other'
  if (stage.is_lost) return 'lost'
  if (stage.is_won) return 'won'
  if (studentLoanWorkflow && stage.code === 'identified') return 'discovery'
  if (studentLoanWorkflow && stage.code === 'presented') return 'started'
  for (const [column, codes] of Object.entries(stagesByColumn)) {
    if (codes.includes(stage.code)) return column as MasterColumn
  }
  return 'other'
}

export function createMasterStageCatalog(stages: readonly OpportunityStageOption[]) {
  const loanPipelines = new Set(stages.filter(stage => stage.code === 'student_loan_processing').map(stage => stage.pipeline_id))
  const byId = new Map(stages.map(stage => [stage.id, stage]))
  const byPipeline = new Map<string, OpportunityStageOption[]>()
  const columnFor = (stage?: OpportunityStageOption) => masterColumnForStage(stage, !!stage && loanPipelines.has(stage.pipeline_id))
  for (const stage of stages) {
    const entries = byPipeline.get(stage.pipeline_id) ?? []
    entries.push(stage)
    byPipeline.set(stage.pipeline_id, entries)
  }
  return {
    columnForItem: (item: OpportunityListItem) => columnFor(byId.get(item.stage_id)),
    byPipeline,
    columnFor,
    destinations(item: OpportunityListItem, column: MasterColumn, exactStageId?: string) {
      return (byPipeline.get(item.pipeline_id) ?? []).filter(stage =>
        stage.id !== item.stage_id && columnFor(stage) === column &&
        (!exactStageId || stage.id === exactStageId) &&
        !(loanPipelines.has(stage.pipeline_id) && stage.code === 'identified'),
      )
    },
  }
}

export type MasterClient = {
  id: string
  householdId: string
  verticalId: string
  column: MasterColumn
  label: string
  items: OpportunityListItem[]
}

export function groupMasterClients(items: readonly OpportunityListItem[], catalog: ReturnType<typeof createMasterStageCatalog>) {
  const cells = new Map<string, Map<string, MasterClient>>()
  for (const item of items) {
    const column = catalog.columnForItem(item)
    const cellId = masterCellId(item.service_vertical_id, column)
    const cell = cells.get(cellId) ?? new Map<string, MasterClient>()
    cells.set(cellId, cell)
    const group = cell.get(item.household_id) ?? {
      id: `${cellId}:${item.household_id}`, householdId: item.household_id,
      verticalId: item.service_vertical_id, column,
      label: getOpportunityHouseholdLabel(item), items: [],
    }
    group.items.push(item)
    cell.set(item.household_id, group)
  }
  return cells
}

export function masterCellId(verticalId: string, column: MasterColumn) {
  return `${verticalId}:${column}`
}

export type PipelineRevenue = { estimate: number | null; pending: number | null }

export function masterRevenueTotals(items: readonly OpportunityListItem[], amounts: ReadonlyMap<string, PipelineRevenue>) {
  const totals = new Map<string, PipelineRevenue>()
  for (const item of items) {
    if (item.status !== 'open' && item.status !== 'on_hold') continue
    const value = amounts.get(item.id)
    if (!value) continue
    const total = totals.get(item.service_vertical_id) ?? { estimate: null, pending: null }
    if (value.estimate !== null) total.estimate = (total.estimate ?? 0) + value.estimate
    if (value.pending !== null) total.pending = (total.pending ?? 0) + value.pending
    totals.set(item.service_vertical_id, total)
  }
  return totals
}

const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
export function pipelineMoney(cents: number | null | undefined) {
  return cents == null ? '—' : usd.format(cents / 100)
}
