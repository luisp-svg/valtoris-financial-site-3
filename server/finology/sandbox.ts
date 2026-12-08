import { fixtures } from './fixtures.js'

export type FixtureId = keyof typeof fixtures

export function isFixtureId(value: string | null): value is FixtureId {
  return value !== null && Object.prototype.hasOwnProperty.call(fixtures, value)
}

export const devSupabaseUrl = 'https://cxgiaevervjttbuiramd.supabase.co'

const historyDependent = new Set(['INCOME BASED', 'INCOME BASED (OLD)', 'PAY AS YOU EARN', 'INCOME CONTINGENT'])
const comparisonPlans = ['STANDARD', 'REPAYMENT ASSISTANCE', 'GRADUATED'] as const

type VendorLoan = { loanType: string; eligiblePlanTypes: string[] }
type EligibleLoan = VendorLoan & { principalBalance: number }
export type SandboxResult = {
  assumptions: { adjustedGrossIncome: number; filingStatus: string; dependents: number; state: string; workingTowardsPslf: boolean; spouseAdjustedGrossIncome?: number | null }
  loans: EligibleLoan[]
  reviewRequired: string[]
  comparison: {
    projections: {
      planType: string; year1MonthlyPayment: number; monthsToFinish: number | null
      totalOutOfPocket: number; amountForgiven: number; forgivenessTaxesOwed: number
    }[]
    provenance: { ruleVersion: string; verifyUrl: string }
  } | null
}

export class SandboxError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

export function createSandboxRunner(key: string, request: typeof fetch = fetch) {
  if (!/^fk_test_[A-Za-z0-9_-]+$/.test(key)) throw new Error('A Finology sandbox key is required.')
  const pending = new Map<FixtureId, Promise<SandboxResult>>()

  async function post(route: 'plan-eligibility' | 'comparison', body: object) {
    const response = await request(`https://api.finology.tech/v1/${route}`, {
      method: 'POST',
      headers: { 'X-Api-Key': key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    if (response.status === 429) throw new SandboxError(429, 'Finology sandbox usage limit reached. Try again later.')
    if (!response.ok) throw new SandboxError(502, 'Finology could not run this fictional case.')
    return response.json()
  }

  async function compare(id: FixtureId): Promise<SandboxResult> {
    const { loans, household } = fixtures[id]
    const eligibility = await post('plan-eligibility', { loans })
    if (!Array.isArray(eligibility?.loans) || eligibility.loans.length !== loans.length) {
      throw new Error('Unexpected eligibility response')
    }
    const eligible: EligibleLoan[] = eligibility.loans.map((loan: VendorLoan, index: number) => {
      if (loan?.loanType !== loans[index].loanType || !Array.isArray(loan.eligiblePlanTypes) ||
          !loan.eligiblePlanTypes.every(plan => typeof plan === 'string')) {
        throw new Error('Unexpected eligibility response')
      }
      return { loanType: loan.loanType, principalBalance: loans[index].principalBalance, eligiblePlanTypes: loan.eligiblePlanTypes }
    })
    const reviewRequired = [...new Set(eligible.flatMap(loan => loan.eligiblePlanTypes.filter(plan => historyDependent.has(plan))))]
    const available = comparisonPlans.filter(plan => eligible.every(loan => loan.eligiblePlanTypes.includes(plan)))
    if (available.length < 2) return { assumptions: household, loans: eligible, reviewRequired, comparison: null }

    const result = await post('comparison', {
      arms: available.map(planType => ({ loans, scenario: { ...household, planType, label: planType } })),
    })
    const { ruleVersion, verifyUrl } = result?.provenance ?? {}
    if (typeof ruleVersion !== 'string' || typeof verifyUrl !== 'string' ||
        !/^https:\/\/api\.finology\.tech\/v1\/verify\/[a-f0-9-]{36}$/i.test(verifyUrl) ||
        !Array.isArray(result.projections) || result.projections.length !== available.length) {
      throw new Error('Unexpected comparison response')
    }
    const projections = available.map(planType => {
      const plan = result.projections.find((row: { planType: string }) => row.planType === planType)
      const numeric = ['year1MonthlyPayment', 'totalOutOfPocket', 'amountForgiven', 'forgivenessTaxesOwed'] as const
      if (!plan || !numeric.every(field => Number.isFinite(plan[field])) ||
          (plan.monthsToFinish !== null && !Number.isFinite(plan.monthsToFinish))) {
        throw new Error('Unexpected projection response')
      }
      const { year1MonthlyPayment, monthsToFinish, totalOutOfPocket, amountForgiven, forgivenessTaxesOwed } = plan
      return { planType, year1MonthlyPayment, monthsToFinish, totalOutOfPocket, amountForgiven, forgivenessTaxesOwed }
    })
    return { assumptions: household, loans: eligible, reviewRequired, comparison: { projections, provenance: { ruleVersion, verifyUrl } } }
  }

  return (id: FixtureId) => {
    const cached = pending.get(id)
    if (cached) return cached
    const work = compare(id).catch(error => {
      pending.delete(id)
      throw error
    })
    pending.set(id, work)
    return work
  }
}
