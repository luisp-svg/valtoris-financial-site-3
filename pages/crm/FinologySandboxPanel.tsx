import { useState } from 'react'
import type { SandboxResult } from '../../server/finology/sandbox'

const cases = {
  pslf_midway: 'Halfway through PSLF',
  joint_return_two_incomes: 'Joint return with two incomes',
  mixed_parent_plus: 'Mixed portfolio with Parent PLUS',
  missing_dates: 'Direct Unsubsidized with missing loan dates',
}

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const planNames: Record<string, string> = {
  'REPAYMENT ASSISTANCE': 'Repayment Assistance (RAP)',
  'INCOME BASED': 'Income-Based Repayment (IBR)',
  'INCOME BASED (OLD)': 'Income-Based Repayment (older terms)',
  'INCOME CONTINGENT': 'Income-Contingent Repayment',
  'PAY AS YOU EARN': 'Pay As You Earn',
  STANDARD: 'Standard',
  GRADUATED: 'Graduated',
}
const filingStatuses: Record<string, string> = {
  Single: 'Single', HeadOfHousehold: 'Head of household', MarriedFilingJointly: 'Married filing jointly',
}
const name = (plan: string) => planNames[plan] ?? plan

export default function FinologySandboxPanel() {
  const [fixture, setFixture] = useState('pslf_midway')
  const [result, setResult] = useState<SandboxResult | null>(null)
  const [error, setError] = useState('')
  const [running, setRunning] = useState(false)

  async function run() {
    setRunning(true)
    setResult(null)
    setError('')
    try {
      const response = await fetch(`/api/crm/session?workflow=finology-sandbox&fixture=${encodeURIComponent(fixture)}`, {
        method: 'POST', headers: { 'X-TAC-Finology': '1' },
      })
      const data = await response.json()
      if (!response.ok) {
        setError(data.error ?? 'The sandbox test could not finish.')
        return
      }
      setResult(data)
    } catch {
      setError('Could not reach the TAC sandbox server.')
    } finally {
      setRunning(false)
    }
  }

  return (
    <section aria-labelledby="finology-sandbox-title">
      <h2 id="finology-sandbox-title">Run a fictional sandbox case</h2>
      <label htmlFor="finology-fixture">Fictional case</label>
      <select id="finology-fixture" value={fixture} disabled={running} onChange={event => {
        setFixture(event.target.value)
        setResult(null)
        setError('')
      }}>
        {Object.entries(cases).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
      <button type="button" disabled={running} onClick={run}>{running ? 'Running…' : 'Run sandbox case'}</button>
      {error && <p role="alert">{error}</p>}
      {result && (
        <div aria-live="polite">
          <h3>Scenario assumptions</h3>
          <p>
            {filingStatuses[result.assumptions.filingStatus] ?? result.assumptions.filingStatus} · {result.assumptions.state}
            {' · '}{money.format(result.assumptions.adjustedGrossIncome)} borrower AGI
            {result.assumptions.spouseAdjustedGrossIncome != null &&
              <> · {money.format(result.assumptions.spouseAdjustedGrossIncome)} spouse AGI</>}
            {' · '}{result.assumptions.dependents} dependents
            {result.assumptions.workingTowardsPslf && ' · Pursuing PSLF'}
          </p>
          <h3>Plans reported for each loan</h3>
          <ul>
            {result.loans.map((loan, index) => (
              <li key={index}>
                {loan.loanType} · {money.format(loan.principalBalance)} principal
                <ul>
                  {loan.eligiblePlanTypes.map(plan => (
                    <li key={plan}>{name(plan)}{result.reviewRequired.includes(plan) && ' · Advisor review required'}</li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
          {result.reviewRequired.length > 0 && <p>Confirm origination dates and borrowing history for plans marked for review. Finology assumes loans were made before July 1, 2026.</p>}
          {result.comparison ? (
            <>
              <div className="finology-preview-table">
                <table>
                  <caption>Repayment estimates for the entire loan portfolio</caption>
                  <thead><tr>
                    <th scope="col">Plan</th><th scope="col">First monthly payment</th><th scope="col">Months to finish</th>
                    <th scope="col">Total paid</th><th scope="col">Amount forgiven</th><th scope="col">Estimated forgiveness tax</th>
                  </tr></thead>
                  <tbody>{result.comparison.projections.map(plan => (
                    <tr key={plan.planType}>
                      <th scope="row">{name(plan.planType)}</th><td>{money.format(plan.year1MonthlyPayment)}</td>
                      <td>{plan.monthsToFinish ?? 'Unavailable'}</td><td>{money.format(plan.totalOutOfPocket)}</td>
                      <td>{money.format(plan.amountForgiven)}</td><td>{money.format(plan.forgivenessTaxesOwed)}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <p>Finology projections exclude autopay interest reductions.</p>
              <p>Rule version <code>{result.comparison.provenance.ruleVersion}</code> · <a href={result.comparison.provenance.verifyUrl}>Verify Finology result</a></p>
            </>
          ) : <p>Fewer than two supported plans can be compared across every loan in this case.</p>}
        </div>
      )}
    </section>
  )
}
