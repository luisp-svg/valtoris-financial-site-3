import { DndContext, DragOverlay, MouseSensor, TouchSensor, pointerWithin, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import HorizontalScroll from '../components/ui/HorizontalScroll'
import { createSupabaseBrowserClient } from '../../lib/supabase/client'
import { fetchMasterCatalog, fetchMasterRevenue } from './masterPipelineApi'
import MasterPipelineDialog from './MasterPipelineDialog'
import {
  createMasterStageCatalog, groupMasterClients, MASTER_COLUMNS, masterCellId, masterRevenueTotals, pipelineMoney,
  type MasterClient, type MasterColumn, type PipelineRevenue,
} from './masterPipelineModel'
import { stageRequiresLifecycleConfirmation } from './opportunityValidation'
import type { OpportunityListItem, OpportunityStageOption } from './types'
import './masterPipeline.css'

const ClientPanel = lazy(() => import('./MasterPipelineClientPanel'))
type Catalog = Awaited<ReturnType<typeof fetchMasterCatalog>>
type MoveChoice = { item: OpportunityListItem; stages: OpportunityStageOption[] }
type PendingMove = { group: MasterClient; choices: MoveChoice[] }

function ClientName({ group, columns, disabled, onOpen, onMove }: {
  group: MasterClient
  columns: typeof MASTER_COLUMNS[number][]
  disabled: boolean
  onOpen: () => void
  onMove: (column: MasterColumn) => void
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging } = useDraggable({
    id: group.id, data: { group }, disabled: disabled || columns.length === 0,
  })

  return <li ref={setNodeRef} className={isDragging ? 'master-client is-dragging' : 'master-client'}>
    <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} role="button"
      tabIndex={0} aria-disabled={undefined} className={columns.length ? 'master-name is-draggable' : 'master-name'} onClick={onOpen}>
      {group.label}{group.items.length > 1 ? <span className="master-count" aria-label={`${group.items.length} opportunities`}>{group.items.length}</span> : null}
    </button>
    {columns.length ? <select aria-label={`Move ${group.label} from ${MASTER_COLUMNS.find(([id]) => id === group.column)?.[1]}`}
      className="master-move-select" value="" disabled={disabled} onChange={event => onMove(event.target.value as MasterColumn)}>
      <option value="" disabled>Move…</option>
      {columns.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
    </select> : null}
  </li>
}

function ExactStageTarget({ stage, verticalId, column, available }: {
  stage: OpportunityStageOption
  verticalId: string
  column: MasterColumn
  available: boolean
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `stage:${verticalId}:${stage.id}`,
    data: { verticalId, column, stageId: stage.id },
    disabled: !available,
  })
  return <span ref={setNodeRef} className="master-stage-target" data-available={available} data-over={isOver}>
    {stage.name}
  </span>
}

function StageCell({ verticalId, column, available, stageNames, exactStages, eligibleStageIds, children }: {
  verticalId: string
  column: MasterColumn
  available: boolean
  stageNames: string[]
  exactStages: OpportunityStageOption[]
  eligibleStageIds: Set<string>
  children: ReactNode
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: masterCellId(verticalId, column), data: { verticalId, column }, disabled: !available,
  })
  return <td ref={setNodeRef} className={isOver ? 'master-cell is-over' : 'master-cell'}>
    {exactStages.length > 1 ? <div className="master-stage-names master-stage-targets">
      {exactStages.map(stage => <ExactStageTarget key={stage.id} stage={stage} verticalId={verticalId}
        column={column} available={eligibleStageIds.has(stage.id)} />)}
    </div> : stageNames.length ? <div className="master-stage-names">{stageNames.join(' · ')}</div> : null}
    <ul className="master-cell-list">{children}</ul>
  </td>
}

function SelectOpportunities({ pending, onClose, onSave }: {
  pending: PendingMove
  onClose: () => void
  onSave: (pending: PendingMove, selected: ReadonlyMap<string, string>) => Promise<void>
}) {
  const [selected, setSelected] = useState(() => new Map(pending.choices.length === 1
    ? [[pending.choices[0].item.id, pending.choices[0].stages[0].id]] : []))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const submitting = useRef(false)
  const lifecycle = pending.choices.some(({ item, stages }) => {
    const destination = stages.find(stage => stage.id === selected.get(item.id))
    return destination && (stageRequiresLifecycleConfirmation(destination) || item.status === 'won' || item.status === 'lost')
  })

  async function save() {
    if (submitting.current || !selected.size) return
    submitting.current = true
    setBusy(true)
    setError('')
    try {
      await onSave(pending, selected)
    } catch {
      setError('Unable to confirm the stage change. Close this dialog and refresh the pipeline before trying again.')
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return <MasterPipelineDialog title={`Move ${pending.group.label}`} onClose={() => { if (!busy) onClose() }}>
    <form onSubmit={event => { event.preventDefault(); void save() }}>
      <fieldset disabled={busy} className="master-move-options">
        <legend>Select opportunities and destinations</legend>
        {pending.choices.map(({ item, stages }) => {
          const stageId = selected.get(item.id)
          function choose(value?: string) {
            setSelected(previous => {
              const next = new Map(previous)
              if (value) next.set(item.id, value)
              else next.delete(item.id)
              return next
            })
          }
          return <div className="master-move-option" key={item.id}>
            <label><input type="checkbox" checked={!!stageId} onChange={event => choose(event.target.checked ? stages[0].id : undefined)} />
              {' '}{item.title}{item.presented_product ? ` · ${item.presented_product}` : ''} · {item.stage?.name ?? 'Stage unavailable'}
            </label>
            {stages.length > 1 && stageId ? <label>Destination <select value={stageId} onChange={event => choose(event.target.value)}>
              {stages.map(stage => <option key={stage.id} value={stage.id}>{stage.name}</option>)}
            </select></label> : <span>{stages[0].name}</span>}
          </div>
        })}
      </fieldset>
      {lifecycle ? <p>Confirm the selected stage changes. Closing or reopening updates the opportunity status and close date.</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      <button type="submit" className="crm-primary-btn" disabled={busy || selected.size === 0}>
        {busy ? 'Moving…' : lifecycle ? 'Confirm stage changes' : 'Move selected'}
      </button>
    </form>
  </MasterPipelineDialog>
}

export default function MasterPipelineBoard({ items, allItems, loading, onChanged }: {
  items: readonly OpportunityListItem[]
  allItems: readonly OpportunityListItem[]
  loading: boolean
  onChanged: () => void
}) {
  const [catalog, setCatalog] = useState<Catalog>()
  const [amounts, setAmounts] = useState<Map<string, PipelineRevenue>>()
  const [catalogError, setCatalogError] = useState(false)
  const [revenueError, setRevenueError] = useState(false)
  const [revision, setRevision] = useState(0)
  const [active, setActive] = useState<MasterClient>()
  const [client, setClient] = useState<MasterClient>()
  const [pending, setPending] = useState<PendingMove>()
  const [status, setStatus] = useState('')
  const pipelineIdsKey = [...new Set(allItems.map(item => item.pipeline_id))].sort().join(',')
  const sensors = useSensors(useSensor(MouseSensor, { activationConstraint: { distance: 7 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 6 } }))

  useEffect(() => {
    if (loading) return
    let cancelled = false
    const db = createSupabaseBrowserClient()
    setCatalogError(false)
    void fetchMasterCatalog(db, pipelineIdsKey ? pipelineIdsKey.split(',') : []).then(
      value => { if (!cancelled) setCatalog(value) },
      () => { if (!cancelled) setCatalogError(true) },
    )
    return () => { cancelled = true }
  }, [pipelineIdsKey, loading, revision])

  useEffect(() => {
    if (loading) return
    let cancelled = false
    setRevenueError(false)
    void fetchMasterRevenue(createSupabaseBrowserClient()).then(
      value => { if (!cancelled) setAmounts(value) },
      () => { if (!cancelled) setRevenueError(true) },
    )
    return () => { cancelled = true }
  }, [loading, revision])

  const stages = useMemo(() => createMasterStageCatalog(catalog?.stages ?? []), [catalog])
  const cells = useMemo(() => groupMasterClients(items, stages), [items, stages])
  const totals = useMemo(() => amounts ? masterRevenueTotals(items, amounts) : undefined, [items, amounts])
  const verticals = useMemo(() => {
    const rows = new Map((catalog?.verticals ?? []).map(vertical => [vertical.id, vertical.name]))
    for (const item of items) {
      if (!rows.has(item.service_vertical_id)) rows.set(item.service_vertical_id, item.service_vertical?.name ?? 'Unavailable service')
    }
    return [...rows]
  }, [catalog, items])

  function requestMove(group: MasterClient, column: MasterColumn, exactStageId?: string) {
    if (loading || pending) return
    const choices = group.items.map(item => ({ item, stages: stages.destinations(item, column, exactStageId) })).filter(choice => choice.stages.length)
    if (choices.length) setPending({ group, choices })
  }

  function endDrag(event: DragEndEvent) {
    setActive(undefined)
    const group = event.active.data.current?.group as MasterClient | undefined
    const target = event.over?.data.current
    if (group && target?.verticalId === group.verticalId && (target.stageId || target.column !== group.column)) {
      requestMove(group, target.column, target.stageId)
    }
  }

  async function saveMove(move: PendingMove, selected: ReadonlyMap<string, string>) {
    const { error } = await createSupabaseBrowserClient().rpc('move_master_pipeline_opportunities', {
      p_household_id: move.group.householdId,
      p_vertical_id: move.group.verticalId,
      p_moves: move.choices.flatMap(({ item }) => selected.has(item.id) ? [{
        id: item.id, from_stage: item.stage_id, to_stage: selected.get(item.id), expected_updated_at: item.updated_at,
      }] : []),
    })
    if (error) throw error
    setPending(undefined)
    setStatus(selected.size === 1 ? 'Opportunity moved.' : `${selected.size} opportunities moved.`)
    onChanged()
  }

  return <section className="master-pipeline" aria-label="Master pipeline" aria-busy={loading || (!catalog && !catalogError)}>
    {status ? <p role="status">{status}</p> : null}
    {catalogError || revenueError ? <p role="alert">{catalogError ? 'Unable to load the master pipeline catalog. ' : ''}{revenueError ? 'Unable to load revenue totals. ' : ''}
      <button type="button" className="crm-text-btn" onClick={() => setRevision(value => value + 1)}>Retry</button>
    </p> : null}
    {!catalog && !catalogError ? <p role="status">Loading master pipeline…</p> : null}
    {catalog ? <DndContext sensors={sensors} collisionDetection={pointerWithin} accessibility={{ screenReaderInstructions: { draggable:
      'Press Enter to open client details. Use the Move menu to change stages with a keyboard.',
    } }} onDragStart={event => setActive(event.active.data.current?.group)}
      onDragCancel={() => setActive(undefined)} onDragEnd={endDrag}>
      <HorizontalScroll className="master-scroll" label="Master sales stages" busy={loading}>
        <table className="master-table">
          <thead><tr><th scope="col">Business vertical</th>{MASTER_COLUMNS.map(([id, label]) => <th scope="col" key={id}>{label}</th>)}</tr></thead>
          <tbody>{verticals.map(([verticalId, name]) => {
            const pipelineIds = new Set(catalog.pipelines.filter(pipeline => pipeline.service_vertical_id === verticalId).map(pipeline => pipeline.id))
            for (const item of items) if (item.service_vertical_id === verticalId) pipelineIds.add(item.pipeline_id)
            const verticalStages = catalog.stages.filter(stage => pipelineIds.has(stage.pipeline_id))
            const revenue = totals?.get(verticalId)
            return <tr key={verticalId}>
              <th scope="row">
                {name}
                <dl className="master-revenue">
                  <dt>Potential revenue</dt><dd>{revenueError ? 'Unavailable' : pipelineMoney(revenue?.estimate)}</dd>
                  <dt>Quoted pending revenue</dt><dd>{revenueError ? 'Unavailable' : pipelineMoney(revenue?.pending)}</dd>
                </dl>
              </th>
              {MASTER_COLUMNS.map(([column, heading]) => {
                const clients = cells.get(masterCellId(verticalId, column))
                const available = !!active && active.verticalId === verticalId && active.column !== column &&
                  active.items.some(item => stages.destinations(item, column).length > 0)
                const exactStages = verticalStages.filter(stage => stages.columnFor(stage) === column)
                const eligibleStageIds = new Set<string>()
                if (active && active.verticalId === verticalId && active.column === column && !loading && !catalogError) {
                  for (const item of active.items) {
                    for (const stage of stages.destinations(item, column)) eligibleStageIds.add(stage.id)
                  }
                }
                const stageNames = [...new Set(exactStages.map(stage => stage.name))]
                  .filter(stageName => stageName !== heading)
                return <StageCell key={column} verticalId={verticalId} column={column} available={available && !loading}
                  stageNames={stageNames} exactStages={exactStages} eligibleStageIds={eligibleStageIds}>
                  {[...(clients?.values() ?? [])].sort((a, b) => a.label.localeCompare(b.label)).map(group =>
                    <ClientName key={group.id} group={group} disabled={loading || catalogError}
                      columns={MASTER_COLUMNS.filter(([id]) => group.items.some(item => stages.destinations(item, id).length > 0))}
                      onOpen={() => setClient(group)} onMove={column => requestMove(group, column)} />)}
                </StageCell>
              })}
            </tr>
          })}</tbody>
        </table>
      </HorizontalScroll>
      <DragOverlay>{active ? <div className="master-drag-preview">{active.label}</div> : null}</DragOverlay>
    </DndContext> : null}
    {pending ? <SelectOpportunities pending={pending} onClose={() => setPending(undefined)} onSave={saveMove} /> : null}
    {client ? <MasterPipelineDialog title={client.label} drawer onClose={() => setClient(undefined)}>
      <Suspense fallback={<p role="status">Loading client details…</p>}>
        <ClientPanel key={client.householdId} householdId={client.householdId} onRevenueChanged={() => {
          setRevision(value => value + 1)
          onChanged()
        }} />
      </Suspense>
    </MasterPipelineDialog> : null}
  </section>
}
