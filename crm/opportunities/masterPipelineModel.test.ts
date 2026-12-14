import { describe, expect, it } from 'vitest'
import { createMasterStageCatalog, groupMasterClients, masterCellId, masterRevenueTotals } from './masterPipelineModel'
import type { OpportunityListItem, OpportunityStageOption } from './types'

function stage(id: string, pipeline_id: string, code: string, flags: Partial<OpportunityStageOption> = {}): OpportunityStageOption {
  return { id, pipeline_id, code, name: code, sort_order: 1, is_won: false, is_lost: false, is_terminal: false, ...flags }
}

function deal(id: string, stageData: OpportunityStageOption, vertical: string, status: OpportunityListItem['status'] = 'open'): OpportunityListItem {
  return {
    id, title: id, household_id: 'client', household: { id: 'client', display_name: 'Synthetic household' },
    stage_id: stageData.id, pipeline_id: stageData.pipeline_id, service_vertical_id: vertical, status,
  } as OpportunityListItem
}

describe('master pipeline layout and totals', () => {
  it('groups the same client within one cell and keeps their other vertical entry', () => {
    const life = stage('1', 'life', 'opportunity_identified')
    const pc = stage('2', 'pc', 'opportunity_identified')
    const items = [deal('a', life, 'life'), deal('b', life, 'life'), deal('c', pc, 'pc')]
    const cells = groupMasterClients(items, createMasterStageCatalog([life, pc]))
    expect(cells.get(masterCellId('life', 'identified'))?.get('client')?.items.map(item => item.id)).toEqual(['a', 'b'])
    expect(cells.get(masterCellId('pc', 'identified'))?.get('client')?.items.map(item => item.id)).toEqual(['c'])
  })

  it('preserves the Student Loans variant and exposes each valid actual destination only on its own pipeline', () => {
    const identified = stage('1', 'loans', 'identified')
    const consultation = stage('2', 'loans', 'consultation')
    const onboarding = stage('3', 'loans', 'presented')
    const fulfillment = stage('4', 'loans', 'student_loan_fulfillment')
    const processing = stage('5', 'loans', 'student_loan_processing')
    const complete = stage('6', 'loans', 'sold', { is_won: true })
    const other = stage('7', 'credit', 'consultation')
    const catalog = createMasterStageCatalog([identified, consultation, onboarding, fulfillment, processing, complete, other])
    expect(catalog.columnFor(identified)).toBe('discovery')
    expect(catalog.columnFor(onboarding)).toBe('started')
    expect(catalog.columnFor(complete)).toBe('won')
    expect(catalog.destinations(deal('a', consultation, 'loans'), 'discovery')).toEqual([])
    expect(catalog.destinations(deal('a', identified, 'loans'), 'processing')).toEqual([fulfillment, processing])
  })

  it('limits an exact-stage drop to opportunities that can move to that stage', () => {
    const needed = stage('1', 'pc', 'information_needed')
    const requested = stage('2', 'pc', 'quote_requested')
    const other = stage('3', 'life', 'fact_finder')
    const catalog = createMasterStageCatalog([needed, requested, other])
    expect(catalog.columnFor(needed)).toBe(catalog.columnFor(requested))
    expect(catalog.destinations(deal('a', needed, 'pc'), 'discovery', requested.id)).toEqual([requested])
    expect(catalog.destinations(deal('b', requested, 'pc'), 'discovery', requested.id)).toEqual([])
    expect(catalog.destinations(deal('c', other, 'pc'), 'discovery', requested.id)).toEqual([])
  })

  it('sums visible active deals, keeps zero values and excludes closed opportunities', () => {
    const pc = stage('1', 'pc', 'opportunity_identified')
    const items = [deal('a', pc, 'pc'), deal('b', pc, 'pc', 'on_hold'), deal('c', pc, 'pc', 'won'), deal('d', pc, 'pc')]
    const totals = masterRevenueTotals(items, new Map([
      ['a', { estimate: 0, pending: null }],
      ['b', { estimate: null, pending: 400 }],
      ['c', { estimate: 6500, pending: 8000 }],
    ]))
    expect(totals.get('pc')).toEqual({ estimate: 0, pending: 400 })
  })
})
