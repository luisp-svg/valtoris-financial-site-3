import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { crmHouseholdPath, crmOpportunityPath, crmProductionPath } from '../../constants/routes'
import { readAllPages } from '../../lib/readAllPages'
import { createSupabaseBrowserClient } from '../../lib/supabase/client'
import { legLabel, paymentTotals, type PaymentEvent, type PaymentLeg } from '../commissions/paymentLegs'
import { formatDateLabel } from '../dashboard/dates'
import InsuranceQuotesWidget from '../households/ClientWorkspace/widgets/InsuranceQuotesWidget'
import { fetchOpenTasksForHousehold } from '../households/householdsApi'
import { fetchHouseholdNotes } from '../households/notesApi'
import { formatCommissionEventTypeLabel } from '../production/compensationLabels'
import { fetchLiveExpectedCompensations } from '../production/compensationApi'
import { fetchHouseholdProductionApplications } from '../production/productionApi'
import { fetchMasterEstimates, fetchMasterQuotes, parsePipelineDollars, type MasterQuote } from './masterPipelineApi'
import { pipelineMoney } from './masterPipelineModel'
import { fetchPipelineOpportunities, formatOpportunityStatusLabel } from './opportunitiesApi'
import type { OpportunityListItem } from './types'

async function fetchHouseholdCommissions(householdId: string) {
  const db = createSupabaseBrowserClient()
  const [applications, service] = await Promise.all([
    fetchHouseholdProductionApplications(db, householdId, { all: true }),
    readAllPages((start, end) => db.from('service_production_allocations')
      .select('id,record_id,expected_cents,advisor_profiles(display_name),service_production_records!inner(household_id,deleted_at,product_name)')
      .is('effective_to', null).eq('service_production_records.household_id', householdId)
      .is('service_production_records.deleted_at', null).order('id').range(start, end)),
  ])
  const expected = await fetchLiveExpectedCompensations(db, applications.map(application => application.id))
  return { applications, expected, service }
}

async function loadPanel(householdId: string) {
  const db = createSupabaseBrowserClient()
  const [opportunities, quotes, estimates, notes, tasks, commissions] = await Promise.allSettled([
    fetchPipelineOpportunities(db, householdId),
    fetchMasterQuotes(db, householdId),
    fetchMasterEstimates(db, householdId),
    fetchHouseholdNotes(db, householdId, { all: true }),
    fetchOpenTasksForHousehold(db, householdId, { all: true }),
    fetchHouseholdCommissions(householdId),
  ])
  return { opportunities, quotes, estimates, notes, tasks, commissions }
}

function Result<T>({ result, children }: { result: PromiseSettledResult<T>; children: (value: T) => ReactNode }) {
  return result.status === 'fulfilled' ? children(result.value) : <p role="alert">Unable to load this section.</p>
}

function OpportunityRevenue({ item, estimate, quotes, onChanged }: {
  item: OpportunityListItem
  estimate: number | undefined
  quotes: MasterQuote[]
  onChanged: () => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [estimateDraft, setEstimateDraft] = useState(estimate == null ? '' : (estimate / 100).toFixed(2))
  const [option, setOption] = useState('')
  const [amount, setAmount] = useState('')
  const open = item.status === 'open' || item.status === 'on_hold'

  async function write(event: FormEvent<HTMLFormElement>, action: 'estimate' | 'add' | 'select') {
    event.preventDefault()
    if (busy) return
    setError('')
    let cents: number | null = null
    try {
      if (action === 'add') cents = parsePipelineDollars(amount)
      if (action === 'estimate' && estimateDraft.trim()) cents = parsePipelineDollars(estimateDraft)
    } catch (err) {
      setError((err as Error).message)
      return
    }
    setBusy(true)
    try {
      const db = createSupabaseBrowserClient()
      if (action === 'estimate') {
        const { data, error } = await db.from('opportunities').update({ estimated_revenue_cents: cents })
          .eq('id', item.id).eq('updated_at', item.updated_at).in('status', ['open', 'on_hold']).select('id').maybeSingle()
        if (error || !data) throw error ?? new Error('Opportunity changed')
      } else if (action === 'add') {
        const { error } = await db.from('opportunity_quotes')
          .insert({ opportunity_id: item.id, label: option.trim(), revenue_cents: cents })
        if (error) throw error
        setOption('')
        setAmount('')
      } else {
        const form = new FormData(event.currentTarget)
        const { error } = await db.rpc('select_opportunity_pending_quote', {
          p_opportunity_id: item.id, p_quote_id: form.get('pendingQuote') || null,
        })
        if (error) throw error
      }
      onChanged()
    } catch {
      setError('Unable to save. Refresh the client details and try again.')
    } finally {
      setBusy(false)
    }
  }

  const selected = quotes.find(quote => quote.selected_for_pending_revenue)
  return <details className="master-client-section">
    <summary>Revenue and quote options</summary>
    <p>Potential revenue {pipelineMoney(estimate)}</p>
    {quotes.length ? <ul>{quotes.map(quote => <li key={quote.id}>
      {quote.label} · {pipelineMoney(quote.revenue_cents)}{quote.selected_for_pending_revenue && open ? ' · Counted as pending' : ''}
    </li>)}</ul> : <p>No priced quote options.</p>}
    {open ? <>
      <form onSubmit={event => void write(event, 'estimate')}>
        <label>Estimated revenue (USD)<input inputMode="decimal" value={estimateDraft} onChange={event => setEstimateDraft(event.target.value)} /></label>
        <button type="submit" disabled={busy} className="crm-secondary-btn">Save estimate</button>
      </form>
      <form onSubmit={event => void write(event, 'add')}>
        <label>Quote option name<input required maxLength={160} value={option} onChange={event => setOption(event.target.value)} /></label>
        <label>Quoted revenue (USD)<input required inputMode="decimal" value={amount} onChange={event => setAmount(event.target.value)} /></label>
        <button type="submit" disabled={busy || !option.trim()} className="crm-secondary-btn">Add quote option</button>
      </form>
      {quotes.length ? <form onSubmit={event => void write(event, 'select')}>
        <label>Quote counted as pending
          <select name="pendingQuote" key={selected?.id ?? 'none'} defaultValue={selected?.id ?? ''}>
            <option value="">None</option>
            {quotes.map(quote => <option key={quote.id} value={quote.id}>{quote.label}</option>)}
          </select>
        </label>
        <button type="submit" disabled={busy} className="crm-secondary-btn">Save pending quote</button>
      </form> : null}
    </> : null}
    {error ? <p role="alert">{error}</p> : null}
  </details>
}

type CommissionSource = 'application_id' | 'service_record_id'
type CommissionPayment = Pick<PaymentEvent, 'id' | 'payment_leg' | 'event_type' | 'amount_cents' | 'reversed_event_id'>

function CommissionPayments({ source, id }: { source: CommissionSource; id: string }) {
  const [result, setResult] = useState<CommissionPayment[] | 'error'>()
  useEffect(() => {
    let cancelled = false
    const db = createSupabaseBrowserClient()
    void readAllPages<CommissionPayment>((start, end) => db.from('policy_writing_commission_events')
      .select('id,payment_leg,event_type,amount_cents,reversed_event_id')
      .eq(source, id).order('id').range(start, end)).then(
      events => { if (!cancelled) setResult(events) },
      () => { if (!cancelled) setResult('error') },
    )
    return () => { cancelled = true }
  }, [source, id])
  if (!result) return <p role="status">Loading commission payments…</p>
  if (result === 'error') return <p role="alert">Unable to load commission payments.</p>
  const totals = paymentTotals(result)
  const legs: Array<[PaymentLeg, number]> = [['carrier_to_imo', totals.released], ['imo_to_agent', totals.paid]]
  return <dl>
    {legs.map(([leg, net]) => {
      const events = result.filter(event => event.payment_leg === leg)
      return <div key={leg}>
        <dt>{legLabel(leg)}</dt>
        <dd>{events.length ? <>
          <p>Net {pipelineMoney(net)}</p>
          <ul>{events.map(event => <li key={event.id}>{formatCommissionEventTypeLabel(event.event_type)} · {pipelineMoney(event.amount_cents)}</li>)}</ul>
        </> : 'No visible payments'}</dd>
      </div>
    })}
  </dl>
}

function CommissionPaymentDetails({ source, id }: { source: CommissionSource; id: string }) {
  const [open, setOpen] = useState(false)
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Commission payments</summary>
    {open ? <CommissionPayments source={source} id={id} /> : null}
  </details>
}

export default function MasterPipelineClientPanel({ householdId, onRevenueChanged }: {
  householdId: string
  onRevenueChanged: () => void
}) {
  const [revision, setRevision] = useState(0)
  const [panel, setPanel] = useState<Awaited<ReturnType<typeof loadPanel>>>()
  useEffect(() => {
    let cancelled = false
    void loadPanel(householdId).then(value => { if (!cancelled) setPanel(value) })
    return () => { cancelled = true }
  }, [householdId, revision])

  return <div className="master-drawer-body">
    <div className="master-drawer-actions">
      <Link to={crmHouseholdPath(householdId)}>Open household workspace</Link>
      <button type="button" className="crm-text-btn" onClick={() => setRevision(value => value + 1)}>Refresh details</button>
    </div>
    {!panel ? <p role="status">Loading client details…</p> : <>
      <section>
        <h3>Opportunities</h3>
        <Result result={panel.opportunities}>{items => items.length ? <ul className="master-detail-list">{items.map(item => <li key={item.id}>
          <Link to={crmOpportunityPath(item.id)}>{item.title}</Link>
          <p>{[item.service_vertical?.name, item.presented_product, item.stage?.name, formatOpportunityStatusLabel(item.status)].filter(Boolean).join(' · ')}</p>
          {item.next_action || item.next_action_due_at ? <p>{item.next_action ?? 'Follow-up'}{item.next_action_due_at ? ` · ${formatDateLabel(item.next_action_due_at)}` : ''}</p> : null}
          {panel.quotes.status === 'fulfilled' && panel.estimates.status === 'fulfilled' ?
            <OpportunityRevenue key={`${item.id}:${panel.estimates.value.get(item.id)}`} item={item}
              estimate={panel.estimates.value.get(item.id)} quotes={panel.quotes.value.filter(quote => quote.opportunity_id === item.id)}
              onChanged={() => { setRevision(value => value + 1); onRevenueChanged() }} />
            : <p role="alert">Revenue and priced quote options are unavailable.</p>}
        </li>)}</ul> : <p>No visible opportunities.</p>}</Result>
      </section>
      <InsuranceQuotesWidget householdId={householdId} />
      <section>
        <h3>Commissions</h3>
        <Result result={panel.commissions}>{({ applications, expected, service }) => <>
          {!applications.length && !service.length ? <p>No visible production commissions.</p> : null}
          {applications.map(application => <div key={application.id} className="master-client-section">
            <Link to={crmProductionPath(application.id)}>{application.product?.name ?? 'Policy application'}</Link>
            {(expected.get(application.id) ?? []).map(row => <p key={row.id}>
              {row.advisor_display_name ?? 'Writing advisor'} · Expected {pipelineMoney(row.expected_compensation_cents)}
            </p>)}
            <CommissionPaymentDetails source="application_id" id={application.id} />
          </div>)}
          {[...new Set(service.map(row => row.record_id))].map(recordId => {
            const allocations = service.filter(row => row.record_id === recordId)
            const detail = allocations[0].service_production_records
            const record = Array.isArray(detail) ? detail[0] : detail
            return <div key={recordId} className="master-client-section">
              <p>{record?.product_name ?? 'Service case'}</p>
              {allocations.map(row => {
                const advisor = Array.isArray(row.advisor_profiles) ? row.advisor_profiles[0] : row.advisor_profiles
                return <p key={row.id}>{advisor?.display_name ?? 'Advisor'} · Expected {pipelineMoney(row.expected_cents)}</p>
              })}
              <CommissionPaymentDetails source="service_record_id" id={recordId} />
            </div>
          })}
        </>}</Result>
      </section>
      <section>
        <h3>Notes</h3>
        <Result result={panel.notes}>{notes => notes.length ? <ul className="master-detail-list">
          {notes.map(note => <li key={note.id}><strong>{note.author_display_name ?? 'CRM user'}</strong><p className="master-note">{note.body}</p></li>)}
        </ul> : <p>No notes.</p>}</Result>
        <Link to={`${crmHouseholdPath(householdId)}?tab=notes`}>Manage household notes</Link>
      </section>
      <section>
        <h3>Follow-ups</h3>
        <Result result={panel.tasks}>{tasks => tasks.length ? <ul>
          {tasks.map(task => <li key={task.id}>{task.title}{task.due_date ? ` · ${formatDateLabel(task.due_date)}` : ''}</li>)}
        </ul> : <p>No open follow-up tasks.</p>}</Result>
        <Link to={`${crmHouseholdPath(householdId)}?tab=tasks`}>Manage household tasks</Link>
      </section>
    </>}
  </div>
}
