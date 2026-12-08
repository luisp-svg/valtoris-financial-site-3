import { useState } from 'react'
import FinologySandboxPanel from './FinologySandboxPanel'
import results from './finologyPreviewResults.json'
import './finologyPreview.css'

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const planNames: Record<string, string> = {
  'REPAYMENT ASSISTANCE': 'Repayment Assistance (RAP)',
  'INCOME BASED': 'Income-Based Repayment (IBR)',
  STANDARD: 'Standard',
}

export default function FinologyPreviewPage() {
  const [selected, setSelected] = useState(results[0].id)
  const result = results.find(item => item.id === selected) ?? results[0]

  return (
    <main className="finology-preview">
      <header>
        <p className="finology-preview-context">Valtoris TAC · Development preview</p>
        <h1>Student loan plan comparison</h1>
        <p>Saved Finology sandbox results for fictional borrowers.</p>
      </header>

      <FinologySandboxPanel />

      <h2>Saved reference comparisons</h2>
      <label htmlFor="finology-scenario">Borrower scenario</label>
      <select id="finology-scenario" value={selected} onChange={event => setSelected(event.target.value)}>
        {results.map(item => <option value={item.id} key={item.id}>{item.title}</option>)}
      </select>
      <div aria-live="polite">
        <p>
          {dollars.format(result.balance)} in federal loans · {dollars.format(result.agi)} borrower AGI
          {result.spouseAgi !== null && <> · {dollars.format(result.spouseAgi)} spouse AGI</>}
        </p>
        <div className="finology-preview-table">
          <table>
            <caption>Repayment estimates by plan</caption>
            <thead>
              <tr>
                <th scope="col">Plan</th>
                <th scope="col">First monthly payment</th>
                <th scope="col">Months to finish</th>
                <th scope="col">Total paid</th>
                <th scope="col">Amount forgiven</th>
                <th scope="col">Estimated forgiveness tax</th>
              </tr>
            </thead>
            <tbody>
              {result.plans.map(plan => (
                <tr key={plan.planType}>
                  <th scope="row">
                    {planNames[plan.planType] ?? plan.planType}
                    {plan.planType === result.lowestCostLabel && <small>Lowest estimated cost including tax</small>}
                  </th>
                  <td>{dollars.format(plan.year1MonthlyPayment)}</td>
                  <td>
                    {plan.monthsToFinish}
                    <small>{plan.amountForgiven > 0 ? 'Forgiveness' : 'Payoff'}</small>
                  </td>
                  <td>{dollars.format(plan.totalOutOfPocket)}</td>
                  <td>{dollars.format(plan.amountForgiven)}</td>
                  <td>{dollars.format(plan.forgivenessTaxesOwed)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p>Rule version <code>{result.ruleVersion}</code> · <a href={result.verifyUrl}>Verify Finology result</a></p>
      </div>

      <section aria-labelledby="finology-review">
        <h2 id="finology-review">Advisor checks</h2>
        <p>Confirm loan dates and borrower history before relying on eligibility. For a PSLF case, confirm the qualifying payment count.</p>
        <details>
          <summary>Finology calculation limitations</summary>
          {result.knownOmissions.map(omission => <p key={omission}>{omission}</p>)}
        </details>
      </section>
    </main>
  )
}
