import '../../crm/relaunch/relaunch.css'
import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { ROUTES } from '../../constants/routes'
import { useCrmAuth } from '../../crm/auth/CrmAuthContext'
import { crmNoteAuthorUserId } from '../../crm/households/noteAuthor'
import OperationalNotesDialog from '../../crm/households/OperationalNotesDialog'
import { localDateString } from '../../crm/dashboard/dates'
import { isLoadedWritingAdvisorCase } from '../../crm/production/caseWorkspace'
import { isLegitimateSubmittedApplication } from '../../crm/production/productionMetrics'
import { calendarDateOnly } from '../../crm/production/dashboardPeriod'
import ProductionBoard from '../../crm/production/ProductionBoard'
import ProductionDashboard from '../../crm/production/ProductionDashboard'
import ProductionQueueCards from '../../crm/production/ProductionQueueCards'
import ProductionQueueTable from '../../crm/production/ProductionQueueTable'
import ProductionViewToggle from '../../crm/production/ProductionViewToggle'
import StageTransitionConfirmDialog from '../../crm/production/StageTransitionConfirmDialog'
import { fetchCurrentAdvisorProfileId, transitionPolicyApplicationStage } from '../../crm/production/applicationApi'
import { buildAdvisorCompensationDashboard } from '../../crm/production/advisorCompensationView'
import { getProductionBoardLayout } from '../../crm/production/boardView'
import {
  beginBoardMove,
  buildBoardTransitionRpcArgs,
  defaultBoardStageTransitionReason,
  interpretBoardMoveResult,
} from '../../crm/production/boardMovement'
import {
  DEFAULT_COMPENSATION_DASHBOARD_PERIOD,
  DEFAULT_PRODUCTION_DASHBOARD_PERIOD,
  type DashboardReportingPeriod,
} from '../../crm/production/dashboardPeriod'
import { buildProductionDashboard, type PaidCommissionListEvent } from '../../crm/production/dashboardView'
import {
  CASE_VIEWS_LOADED_RECORDS_NOTE,
  DEFAULT_PRODUCTION_QUEUE_VIEW,
  getProductionListPresentation,
  getProductionListViewState,
  type ProductionQueueViewMode,
} from '../../crm/production/listLoadState'
import {
  fetchLiveExpectedCompensations,
  fetchPaidCommissionEvents,
  formatCompensationDevError,
} from '../../crm/production/compensationApi'
import {
  EXPECTED_LIST_LOAD_ERROR,
  PAID_LIST_LOAD_ERROR,
} from '../../crm/production/compensationErrors'
import {
  fetchProductionAdvisorOptions,
  fetchProductionApplications,
  fetchProductionCarrierOptions,
  formatProductionSupabaseError,
} from '../../crm/production/productionApi'
import {
  fetchOverdueRequirementCountsByApplicationIds,
} from '../../crm/production/requirementApi'
import { applyOverdueRequirementCounts } from '../../crm/production/requirementView'
import type { CompensationViewer } from '../../crm/production/types'
import {
  applyProductionQueueView,
  defaultProductionQueueFilters,
  writtenStateFilterOptions,
} from '../../crm/production/queueView'
import {
  applyCaseWorkspaceView,
  CASE_WORKSPACE_VIEWS,
  caseListHeading,
  caseWorkspaceEmptyTitle,
  caseWorkspaceFilteredEmptyCopy,
  caseWorkspaceViewerFromRole,
  DEFAULT_CASE_WORKSPACE_VIEW,
  type CaseWorkspaceView,
} from '../../crm/production/caseWorkspace'
import CaseWorkspaceViewBar from '../../crm/production/CaseWorkspaceViewBar'
import {
  PRODUCTION_PRODUCT_LINES,
  PRODUCTION_STAGES,
  PRODUCTION_STALE_DAYS_IN_STAGE,
  type ProductionAdvisorOption,
  type ProductionApplicationListItem,
  type ProductionCarrierOption,
  type ProductionProductLine,
  type ProductionQueueFilters,
  type ProductionStage,
} from '../../crm/production/types'
import { formatProductionProductLineLabel, formatProductionStageLabel } from '../../crm/production/labels'
import {
  POLICY_LIFECYCLE_FILTERS,
  policyLifecycleFilterLabel,
  type PolicyLifecycleFilter,
} from '../../crm/production/policyLifecycle'
import { type StageTransitionAction } from '../../crm/production/stageTransitionView'
import { createSupabaseBrowserClient } from '../../lib/supabase/client'

function useViewportWidth(): number {
  const [width, setWidth] = useState(() =>
    typeof window === 'undefined' ? 1200 : window.innerWidth,
  )
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return width
}

export default function CrmProductionPage() {
  const { role, profile, user } = useCrmAuth()
  const isOwner = role === 'owner'
  const viewer: CompensationViewer = role === 'owner' ? 'owner' : 'advisor'
  const caseViewer = caseWorkspaceViewerFromRole(role)
  const viewportWidth = useViewportWidth()
  const tablePresentation = getProductionListPresentation(viewportWidth)
  const boardLayout = getProductionBoardLayout(viewportWidth)

  const [items, setItems] = useState<ProductionApplicationListItem[]>([])
  const [carriers, setCarriers] = useState<ProductionCarrierOption[]>([])
  const [advisors, setAdvisors] = useState<ProductionAdvisorOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [expectedError, setExpectedError] = useState<string | null>(null)
  const [paidError, setPaidError] = useState<string | null>(null)
  const [paidEvents, setPaidEvents] = useState<PaidCommissionListEvent[]>([])
  const [filters, setFilters] = useState<ProductionQueueFilters>(() =>
    defaultProductionQueueFilters(),
  )
  const [productionPeriod, setProductionPeriod] = useState<DashboardReportingPeriod>(
    DEFAULT_PRODUCTION_DASHBOARD_PERIOD,
  )
  const [compensationPeriod, setCompensationPeriod] = useState<DashboardReportingPeriod>(
    DEFAULT_COMPENSATION_DASHBOARD_PERIOD,
  )
  const [viewMode, setViewMode] = useState<ProductionQueueViewMode>(DEFAULT_PRODUCTION_QUEUE_VIEW)
  const [caseView, setCaseView] = useState<CaseWorkspaceView>(DEFAULT_CASE_WORKSPACE_VIEW)
  const [writingAdvisorId, setWritingAdvisorId] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [pagination, setPagination] = useState({ key: '', page: 1 })
  const [notesTarget, setNotesTarget] = useState<{
    householdId: string
    householdName: string
  } | null>(null)
  const [pendingMove, setPendingMove] = useState<{
    item: ProductionApplicationListItem
    action: StageTransitionAction
  } | null>(null)
  const [movementBusy, setMovementBusy] = useState(false)
  const [movementError, setMovementError] = useState<string | null>(null)
  const [boardFocusStage, setBoardFocusStage] = useState<ProductionStage | null>(null)

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      setLoading(true)
      setError(null)
      setExpectedError(null)
      setPaidError(null)
      try {
        const supabase = createSupabaseBrowserClient()
        const [rows, carrierRows, currentWritingAdvisorId] = await Promise.all([
          fetchProductionApplications(supabase, { includeDeleted: false }),
          fetchProductionCarrierOptions(supabase),
          fetchCurrentAdvisorProfileId(supabase, profile?.id ?? user?.id),
        ])
        let expectedByApp = new Map<string, typeof rows[number]['expected_compensations']>()
        let expectedLoadError: string | null = null
        let paidRows: PaidCommissionListEvent[] = []
        let paidLoadError: string | null = null
        const applicationIds = rows.map((row) => row.id)
        const [expectedResult, paidResult, urgencyResult] = await Promise.allSettled([
          fetchLiveExpectedCompensations(supabase, applicationIds),
          fetchPaidCommissionEvents(supabase, applicationIds),
          fetchOverdueRequirementCountsByApplicationIds(supabase, applicationIds),
        ])
        if (expectedResult.status === 'fulfilled') {
          expectedByApp = expectedResult.value
        } else {
          expectedLoadError = EXPECTED_LIST_LOAD_ERROR
          if (import.meta.env.DEV) {
            console.error(
              '[crm/production/expected]',
              formatCompensationDevError('production-expected-list', expectedResult.reason),
            )
          }
        }
        if (paidResult.status === 'fulfilled') {
          paidRows = paidResult.value
        } else {
          paidLoadError = PAID_LIST_LOAD_ERROR
          if (import.meta.env.DEV) {
            console.error(
              '[crm/production/paid]',
              formatCompensationDevError('production-paid-list', paidResult.reason),
            )
          }
        }
        const overdueCounts =
          urgencyResult.status === 'fulfilled' ? urgencyResult.value : new Map<string, number>()
        if (urgencyResult.status === 'rejected' && import.meta.env.DEV) {
          console.error('[crm/production/requirements]', urgencyResult.reason)
        }
        if (!cancelled) {
          setItems(
            applyOverdueRequirementCounts(
              rows.map((row) => ({
                ...row,
                expected_compensations: expectedByApp.get(row.id) ?? [],
              })),
              overdueCounts,
            ),
          )
          setPaidEvents(paidRows)
          setCarriers(carrierRows)
          setWritingAdvisorId(currentWritingAdvisorId)
          setExpectedError(expectedLoadError)
          setPaidError(paidLoadError)
        }
      } catch (err) {
        if (!cancelled) {
          setItems([])
          setPaidEvents([])
          setWritingAdvisorId(null)
          setError('Unable to load production applications. Please try again.')
          if (import.meta.env.DEV) {
            console.error(
              '[crm/production]',
              formatProductionSupabaseError('production-list', err),
            )
          }
        }
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [reloadKey, profile?.id, user?.id])

  useEffect(() => {
    if (!isOwner) {
      setAdvisors([])
      return
    }
    let cancelled = false
    ;(async () => {
      try {
        const supabase = createSupabaseBrowserClient()
        const rows = await fetchProductionAdvisorOptions(supabase)
        if (!cancelled) setAdvisors(rows)
      } catch {
        if (!cancelled) setAdvisors([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [isOwner])

  const filteredItems = useMemo(
    () => applyProductionQueueView(items, filters),
    [items, filters],
  )
  const today = localDateString()
  const [carrierAdvisor, setCarrierAdvisor] = useState('all')
  const [requestVersion, setRequestVersion] = useState(0)
  const [requestMessage, setRequestMessage] = useState('')
  const [savingRequest, setSavingRequest] = useState(false)
  const [requestHistory, setRequestHistory] = useState<{
    scope: string
    latest: Map<string, string> | null
  } | null>(null)
  const requestAdvisor = isOwner ? carrierAdvisor : writingAdvisorId
  const requestScope = JSON.stringify([profile?.id, requestAdvisor, requestVersion])
  useEffect(() => {
    if (!requestAdvisor) return
    let cancelled = false
    async function loadRequests() {
      try {
        const latest = new Map<string, string>()
        for (let offset = 0; !cancelled; offset += 500) {
          let query = createSupabaseBrowserClient().from('carrier_contracting_requests')
            .select('carrier_id,requested_on,advisor_id').order('requested_on', { ascending: false })
            .order('carrier_id').order('advisor_id').range(offset, offset + 499)
          if (requestAdvisor !== 'all') query = query.eq('advisor_id', requestAdvisor)
          const { data, error } = await query
          if (error) throw error
          for (const row of data ?? []) {
            if (!latest.has(row.carrier_id)) latest.set(row.carrier_id, row.requested_on)
          }
          if ((data?.length ?? 0) < 500) break
        }
        if (!cancelled) setRequestHistory({ scope: requestScope, latest })
      } catch {
        if (!cancelled) setRequestHistory({ scope: requestScope, latest: null })
      }
    }
    void loadRequests()
    return () => { cancelled = true }
  }, [requestAdvisor, requestScope])

  const carrierActivity = useMemo(() => {
    const empty = (name: string) => ({ name, count: 0, latest: '', issued: 0, lastIssue: '' })
    const rows = new Map(carriers.map(carrier => [carrier.id, empty(carrier.name)]))
    for (const item of items) {
      if (item.deleted_at || (requestAdvisor !== 'all' && !isLoadedWritingAdvisorCase(item, requestAdvisor))) continue
      const row = rows.get(item.carrier_id) ?? empty(item.carrier?.name ?? 'Archived carrier')
      const date = calendarDateOnly(item.submission_date)
      if (isLegitimateSubmittedApplication(item) && date && date <= today) {
        row.count += 1
        if (date > row.latest) row.latest = date
      }
      const issueDate = calendarDateOnly(item.issue_date)
      if (issueDate && issueDate <= today) {
        row.issued += 1
        if (issueDate > row.lastIssue) row.lastIssue = issueDate
      }
      rows.set(item.carrier_id, row)
    }
    if (requestHistory?.scope === requestScope) {
      for (const id of requestHistory.latest?.keys() ?? []) {
        if (!rows.has(id)) rows.set(id, empty('Archived carrier'))
      }
    }
    return Array.from(rows, ([id, row]) => ({ id, ...row })).sort((a, b) => a.latest.localeCompare(b.latest) || a.name.localeCompare(b.name))
  }, [carriers, items, requestAdvisor, requestHistory, requestScope, today])

  const now = useMemo(() => {
    const parsed = new Date(`${today}T12:00:00`)
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed
  }, [today])
  const caseViewOptions = useMemo(
    () => ({ writingAdvisorId }),
    [writingAdvisorId],
  )
  const caseItems = useMemo(
    () => applyCaseWorkspaceView(filteredItems, caseView, now, caseViewOptions),
    [filteredItems, caseView, now, caseViewOptions],
  )
  const caseViewCounts = useMemo(() => {
    const counts = {} as Record<CaseWorkspaceView, number>
    for (const view of CASE_WORKSPACE_VIEWS) {
      counts[view] = applyCaseWorkspaceView(filteredItems, view, now, caseViewOptions).length
    }
    return counts
  }, [filteredItems, now, caseViewOptions])

  const dashboard = useMemo(
    () => buildProductionDashboard(filteredItems, { period: productionPeriod, today }),
    [filteredItems, productionPeriod, today],
  )
  const compensation = useMemo(
    () =>
      buildAdvisorCompensationDashboard({
        items: filteredItems,
        events: paidEvents,
        period: compensationPeriod,
        today,
      }),
    [filteredItems, paidEvents, compensationPeriod, today],
  )
  const writtenStates = useMemo(() => writtenStateFilterOptions(items), [items])
  const pageKey = JSON.stringify({filters, caseView})
  const pageCount = Math.max(1, Math.ceil(caseItems.length / 50))
  const currentPage = Math.min(pagination.key === pageKey ? pagination.page : 1, pageCount)
  const pagedCaseItems = caseItems.slice((currentPage - 1) * 50, currentPage * 50)

  const viewState = getProductionListViewState({
    loading,
    error,
    totalCount: items.length,
    filteredCount: caseItems.length,
  })

  const hasActiveFilters =
    filters.search.trim() !== '' ||
    filters.stages !== 'all' ||
    filters.productLine !== 'all' ||
    filters.carrierId !== 'all' ||
    filters.writingAdvisorId !== 'all' ||
    filters.writtenState !== 'all' ||
    filters.submissionDateFrom.trim() !== '' ||
    filters.submissionDateTo.trim() !== '' ||
    filters.followUpOverdueOnly ||
    filters.staleOnly ||
    filters.policyLifecycle !== 'all'

  function resetFilters() {
    setFilters(defaultProductionQueueFilters())
  }

  function updateFilter<K extends keyof ProductionQueueFilters>(
    key: K,
    value: ProductionQueueFilters[K],
  ) {
    setFilters((prev) => ({ ...prev, [key]: value }))
  }

  async function runBoardTransition(
    item: ProductionApplicationListItem,
    action: StageTransitionAction,
    input: { reason: string; policyNumber: string },
  ) {
    if (movementBusy) return
    setMovementBusy(true)
    setMovementError(null)
    const supabase = createSupabaseBrowserClient()
    const result = await transitionPolicyApplicationStage(
      supabase,
      buildBoardTransitionRpcArgs(item, action, input),
    )
    const outcome = interpretBoardMoveResult(result.ok, result.ok ? null : result.message, action.toStage)
    if (outcome.kind !== 'success') {
      setMovementError(outcome.message)
      setMovementBusy(false)
      if (outcome.kind === 'stale') {
        setPendingMove(null)
        setReloadKey((n) => n + 1)
      }
      return
    }
    setPendingMove(null)
    setMovementBusy(false)
    setBoardFocusStage(action.toStage)
    setReloadKey((n) => n + 1)
  }

  function requestBoardMove(item: ProductionApplicationListItem, toStage: ProductionStage) {
    if (movementBusy) return
    const plan = beginBoardMove(item, toStage, role)
    if (plan.kind === 'ignore') return
    setMovementError(null)
    if (plan.kind === 'confirm') {
      setPendingMove({ item, action: plan.action })
      return
    }
    void runBoardTransition(item, plan.action, {
      reason: defaultBoardStageTransitionReason(plan.action.toStage),
      policyNumber: item.policy_number ?? '',
    })
  }

  return (
    <div className="crm-page crm-opportunities-page crm-production-page">
      <header className="crm-page-header crm-opportunities-header">
        <div>
          <p className="crm-page-eyebrow">Production · Case workspace</p>
          <h1 className="crm-page-title">Life & Annuity Case Management</h1>
          <p className="crm-page-subtitle">
            Production is the Case workspace. Open Cases, My Cases, and All Cases filter the
            currently loaded production records. Production Performance still measures Applied
            (submitted production), written, and placed.
          </p>
        </div>
        <div className="crm-production-header-actions">
          <Link to="/crm/policies" className="crm-secondary-btn">Policy book</Link>
          <Link to="/crm/production/services" className="crm-secondary-btn">Service production</Link>
          <a href="#carrier-activity" className="crm-secondary-btn">Carrier activity</a>
          <Link to={ROUTES.crmProductionNew} className="crm-primary-btn">
            New application
          </Link>
          {isOwner ? (
            <Link to={ROUTES.crmProductionCatalog} className="crm-secondary-btn">
              Manage carriers & products
            </Link>
          ) : null}
        </div>
      </header>

      {error ? (
        <div className="crm-banner crm-banner-error" role="alert">
          {error}{' '}
          <button type="button" className="crm-text-btn" onClick={() => setReloadKey((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : null}

      {expectedError ? (
        <div className="crm-banner crm-banner-warning" role="status">
          {expectedError}{' '}
          <button type="button" className="crm-text-btn" onClick={() => setReloadKey((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : null}

      {paidError ? (
        <div className="crm-banner crm-banner-warning" role="status">
          {paidError}{' '}
          <button type="button" className="crm-text-btn" onClick={() => setReloadKey((n) => n + 1)}>
            Retry
          </button>
        </div>
      ) : null}

      {movementError && !pendingMove ? (
        <div className="crm-banner crm-banner-error" role="alert">
          {movementError}
        </div>
      ) : null}



      <section id="carrier-activity" className="crm-panel" aria-labelledby="carrier-activity-title">
        <h2 id="carrier-activity-title">Carrier milestones</h2>
        <p>Contracting request dates are recorded per advisor. Submission and issue totals use dated Life and Annuity cases loaded through {today}.</p>
        {isOwner ? <label className="crm-field">Writing advisor
          <select value={carrierAdvisor} onChange={event => setCarrierAdvisor(event.target.value)}>
            <option value="all">Agency total</option>
            {advisors.map(advisor => <option key={advisor.id} value={advisor.id}>{advisor.display_name}</option>)}
          </select>
        </label> : <p>My writing activity</p>}
        {requestAdvisor && requestAdvisor !== 'all' && !error && <form onSubmit={async event => {
          event.preventDefault()
          if (savingRequest) return
          const values = new FormData(event.currentTarget)
          setSavingRequest(true)
          try {
            const { error } = await createSupabaseBrowserClient().from('carrier_contracting_requests')
              .insert({ advisor_id: requestAdvisor, carrier_id: values.get('carrier'), requested_on: values.get('requested') })
            if (error && error.code !== '23505') throw error
            setRequestMessage(error ? 'Request already recorded.' : 'Contracting request saved.')
            setRequestVersion(version => version + 1)
          } catch { setRequestMessage('Could not save the request. Check your connection and try again.') }
          finally { setSavingRequest(false) }
        }}>
          <label>Carrier <select required name="carrier">{carriers.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></label>
          <label> Contracting request date <input required type="date" name="requested" max={today} defaultValue={today} /></label>
          <button disabled={savingRequest || !carriers.length} type="submit">Record request</button>
          <span role="status">{requestMessage}</span>
        </form>}
        {loading ? <p>Loading carrier activity…</p> : error ? <p>Carrier activity unavailable.</p> :
          !isOwner && !writingAdvisorId ? <p>Writing advisor profile unavailable.</p> :
          !carrierActivity.length ? <p>No carriers are available.</p> :
          <div style={{ overflowX: 'auto' }}><table>
            <thead><tr><th>Carrier</th><th>Last contracting request</th><th>Submissions</th><th>Last submission</th><th>Days since submission</th><th>Policies issued</th><th>Last issue date</th></tr></thead>
            <tbody>{carrierActivity.map(row => <tr key={row.id}>
              <th scope="row">{row.name}</th><td>{requestHistory?.scope !== requestScope ? 'Loading…' : requestHistory.latest === null ? 'Unavailable' : requestHistory.latest.get(row.id) ?? 'None recorded'}</td><td>{row.count}</td><td>{row.latest || 'None recorded'}</td>
              <td>{row.latest ? (Date.parse(today) - Date.parse(row.latest)) / 86400000 : '—'}</td><td>{row.issued}</td><td>{row.lastIssue || 'None recorded'}</td>
            </tr>)}</tbody>
          </table></div>}
      </section>

      <ProductionDashboard
        model={dashboard}
        compensation={compensation}
        productionPeriod={productionPeriod}
        compensationPeriod={compensationPeriod}
        onProductionPeriodChange={setProductionPeriod}
        onCompensationPeriodChange={setCompensationPeriod}
        loading={loading}
      />

      <section
        className="crm-panel crm-opportunities-filters-grid"
        aria-label="Production filters"
      >
        <label className="crm-field">
          <span>Search</span>
          <input
            value={filters.search}
            onChange={(e) => updateFilter('search', e.target.value)}
            placeholder="Household, app #, policy #, carrier, product"
            disabled={loading}
          />
        </label>

        <label className="crm-field">
          <span>Stage</span>
          <select
            value={filters.stages === 'all' ? 'all' : filters.stages[0] ?? 'all'}
            onChange={(e) => {
              const value = e.target.value
              updateFilter(
                'stages',
                value === 'all' ? 'all' : [value as ProductionStage],
              )
            }}
            disabled={loading}
          >
            <option value="all">All stages</option>
            {PRODUCTION_STAGES.map((stage) => (
              <option key={stage} value={stage}>
                {formatProductionStageLabel(stage)}
              </option>
            ))}
          </select>
        </label>

        <label className="crm-field">
          <span>Product line</span>
          <select
            value={filters.productLine}
            onChange={(e) =>
              updateFilter(
                'productLine',
                e.target.value === 'all'
                  ? 'all'
                  : (e.target.value as ProductionProductLine),
              )
            }
            disabled={loading}
          >
            <option value="all">All lines</option>
            {PRODUCTION_PRODUCT_LINES.map((line) => (
              <option key={line} value={line}>
                {formatProductionProductLineLabel(line)}
              </option>
            ))}
          </select>
        </label>

        <label className="crm-field">
          <span>Carrier</span>
          <select
            value={filters.carrierId}
            onChange={(e) => updateFilter('carrierId', e.target.value)}
            disabled={loading}
          >
            <option value="all">All carriers</option>
            {carriers.map((carrier) => (
              <option key={carrier.id} value={carrier.id}>
                {carrier.name}
              </option>
            ))}
          </select>
        </label>

        {isOwner ? (
          <label className="crm-field">
            <span>Writing advisor</span>
            <select
              value={filters.writingAdvisorId}
              onChange={(e) => updateFilter('writingAdvisorId', e.target.value)}
              disabled={loading}
            >
              <option value="all">All advisors</option>
              {advisors.map((advisor) => (
                <option key={advisor.id} value={advisor.id}>
                  {advisor.display_name}
                </option>
              ))}
            </select>
          </label>
        ) : null}

        <label className="crm-field">
          <span>Written state</span>
          <select
            value={filters.writtenState}
            onChange={(e) => updateFilter('writtenState', e.target.value)}
            disabled={loading}
          >
            <option value="all">All states</option>
            {writtenStates.map((state) => (
              <option key={state} value={state}>
                {state}
              </option>
            ))}
          </select>
        </label>

        <label className="crm-field">
          <span>Submitted from</span>
          <input
            type="date"
            value={filters.submissionDateFrom}
            onChange={(e) => updateFilter('submissionDateFrom', e.target.value)}
            disabled={loading}
          />
        </label>

        <label className="crm-field">
          <span>Submitted to</span>
          <input
            type="date"
            value={filters.submissionDateTo}
            onChange={(e) => updateFilter('submissionDateTo', e.target.value)}
            disabled={loading}
          />
        </label>

        <label className="crm-field">
          <span>Policy status</span>
          <select
            value={filters.policyLifecycle}
            onChange={(e) =>
              updateFilter('policyLifecycle', e.target.value as PolicyLifecycleFilter)
            }
            disabled={loading}
          >
            {POLICY_LIFECYCLE_FILTERS.map((value) => (
              <option key={value} value={value}>
                {policyLifecycleFilterLabel(value)}
              </option>
            ))}
          </select>
        </label>

        <label className="crm-field crm-production-check-field">
          <span>Follow-up overdue</span>
          <input
            type="checkbox"
            checked={filters.followUpOverdueOnly}
            onChange={(e) => updateFilter('followUpOverdueOnly', e.target.checked)}
            disabled={loading}
          />
        </label>

        <label className="crm-field crm-production-check-field">
          <span>{PRODUCTION_STALE_DAYS_IN_STAGE}+ days in stage</span>
          <input
            type="checkbox"
            checked={filters.staleOnly}
            onChange={(e) => updateFilter('staleOnly', e.target.checked)}
            disabled={loading}
          />
        </label>

        {hasActiveFilters ? (
          <div className="crm-opportunities-filters-actions">
            <button type="button" className="crm-text-btn" onClick={resetFilters}>
              Clear filters
            </button>
          </div>
        ) : null}
      </section>

      <section className="crm-panel" aria-label="Case views">
        <h2 className="crm-production-case-views-heading">Case views</h2>
        <p className="crm-production-kpi-caption">
          Operational working set over the current queue. Production Performance above is not
          changed by this control. My Cases uses existing writing allocations for this login.
          Requirements live on each Case. Application-scoped tasks and documents remain
          household-level.
        </p>
        <p className="crm-muted">{CASE_VIEWS_LOADED_RECORDS_NOTE}</p>
        <CaseWorkspaceViewBar
          value={caseView}
          onChange={setCaseView}
          counts={caseViewCounts}
          viewer={caseViewer}
          disabled={loading}
        />
      </section>

      <section className="crm-panel" aria-labelledby="crm-production-list-heading">
        <div className="crm-panel-head crm-production-view-head">
          <h2 id="crm-production-list-heading">
            {caseListHeading(caseView, caseViewer)} ({loading ? '…' : caseItems.length})
          </h2>
          <ProductionViewToggle value={viewMode} onChange={setViewMode} />
        </div>

        {viewState.kind === 'loading' ? (
          <p className="crm-muted">Loading production applications…</p>
        ) : null}

        {viewState.kind === 'empty' ? (
          <div className="crm-empty-state">
            <p className="crm-empty-state-title">No production applications yet</p>
            <p>
              When Life, IUL, or FIA cases are entered, they will appear here. Use New application
              to record a current case. Owners can set up carriers and products from Manage
              carriers & products.
            </p>
            <p className="crm-muted">
            </p>
          </div>
        ) : null}

        {viewState.kind === 'filtered_empty' ? (
          <div className="crm-empty-state">
            <p className="crm-empty-state-title">{caseWorkspaceEmptyTitle(caseView)}</p>
            <p>
              {caseWorkspaceFilteredEmptyCopy(caseView, caseViewer, {
                writingAdvisorId,
                search: filters.search,
                hasActiveFilters,
              })}
            </p>
            {hasActiveFilters ? (
              <button type="button" className="crm-text-btn" onClick={resetFilters}>
                Clear filters
              </button>
            ) : null}
          </div>
        ) : null}

        {viewState.kind === 'ready' && viewMode === 'board' ? (
          <ProductionBoard
            items={caseItems}
            layout={boardLayout}
            stageFilter={filters.stages}
            now={now}
            role={role}
            movementBusy={movementBusy}
            focusStage={boardFocusStage}
            onOpenNotes={setNotesTarget}
            onRequestMove={requestBoardMove}
          />
        ) : null}

        {viewState.kind === 'ready' && viewMode === 'table' && <nav aria-label="Production pages" className="crm-panel">
          <p role="status">Showing {(currentPage - 1) * 50 + 1}–{Math.min(currentPage * 50, caseItems.length)} of {caseItems.length} · Dashboard totals include all matching applications.</p>
          <button type="button" className="crm-secondary-btn" style={{minHeight:44}} disabled={currentPage===1} onClick={()=>setPagination({key:pageKey,page:currentPage-1})}>Previous</button>{' '}
          <button type="button" className="crm-secondary-btn" style={{minHeight:44}} disabled={currentPage===pageCount} onClick={()=>setPagination({key:pageKey,page:currentPage+1})}>Next</button>
        </nav>}
        {viewState.kind === 'ready' && viewMode === 'table' ? (
          tablePresentation === 'table' ? (
            <ProductionQueueTable
              items={pagedCaseItems}
              viewer={viewer}
              role={role}
              hideCompensation={caseView !== 'all_applications'}
              now={now}
            />
          ) : (
            <ProductionQueueCards
              items={pagedCaseItems}
              viewer={viewer}
              role={role}
              hideCompensation={caseView !== 'all_applications'}
              now={now}
            />
          )
        ) : null}
      </section>

      {pendingMove ? (
        <div className="crm-production-review-overlay">
          <StageTransitionConfirmDialog
            action={pendingMove.action}
            submitting={movementBusy}
            error={movementError}
            initialPolicyNumber={pendingMove.item.policy_number ?? ''}
            onCancel={() => {
              if (movementBusy) return
              setPendingMove(null)
              setMovementError(null)
            }}
            onConfirm={(input) => {
              void runBoardTransition(pendingMove.item, pendingMove.action, input)
            }}
          />
        </div>
      ) : null}

      {notesTarget ? (
        <OperationalNotesDialog
          householdId={notesTarget.householdId}
          householdName={notesTarget.householdName}
          authorUserId={crmNoteAuthorUserId(profile)}
          onClose={() => setNotesTarget(null)}
        />
      ) : null}
    </div>
  )
}
