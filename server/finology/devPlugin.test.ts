import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ViteDevServer } from 'vite'
import { createSandboxHandler } from './handler'
import { finologyDevPlugin } from './devPlugin'
import { devSupabaseUrl } from './sandbox'

const { getUser, rpc, fetchFinology } = vi.hoisted(() => ({
  getUser: vi.fn(), rpc: vi.fn(), fetchFinology: vi.fn(),
}))
vi.mock('../../lib/supabase/server.js', () => ({
  createSupabaseServerClient: () => ({ auth: { getUser }, rpc }),
}))

type Request = { url: string; method: string; headers: Record<string, string> }
type Response = { writeHead: (status: number) => void; end: (body: string) => void }

function setup(url = devSupabaseUrl) {
  let handle!: (req: Request, res: Response, next: () => void) => Promise<void>
  const plugin = finologyDevPlugin({ url, anonKey: 'public-test-key', key: 'fk_test_fixture' })
  const server = { middlewares: { use: (handler: typeof handle) => { handle = handler } } }
  const hook = plugin.configureServer
  if (typeof hook !== 'function') throw new Error('Expected development middleware')
  hook(server as unknown as ViteDevServer)
  return async (fixture = 'mixed_parent_plus', headers: Record<string, string> = {}) => {
    let status: number | undefined
    let data: unknown
    await handle({
      method: 'POST', url: '/api/crm/session?workflow=finology-sandbox&fixture=' + fixture,
      headers: { 'x-tac-finology': '1', ...headers },
    }, {
      writeHead: value => { status = value }, end: value => { data = JSON.parse(value) },
    }, () => { throw new Error('Expected sandbox route') })
    return { status, data }
  }
}

describe('TAC Finology development endpoint', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubGlobal('fetch', fetchFinology)
    getUser.mockResolvedValue({ data: { user: { id: 'advisor-1' } } })
    rpc.mockResolvedValue({ data: { id: 'advisor-1', is_active: true, role: 'advisor' } })
  })

  it('returns 404 without calling auth or Finology when the deployment gate is disabled', async () => {
    const handler = createSandboxHandler({ url: devSupabaseUrl, anonKey: 'public-test-key', key: 'fk_test_fixture' }, false)
    const req = { method: 'POST', url: '/api/crm/session?workflow=finology-sandbox&fixture=mixed_parent_plus' }
    const end = vi.fn()
    const res = { writeHead: vi.fn().mockReturnValue({ end }) }
    await handler(req as never, res as never)
    expect(res.writeHead).toHaveBeenCalledWith(404, { 'Cache-Control': 'no-store' })
    expect(end).toHaveBeenCalledOnce()
    expect(getUser).not.toHaveBeenCalled()
    expect(fetchFinology).not.toHaveBeenCalled()
  })

  it('rejects unknown fixtures, supplied bodies, cross-site requests, and the production project', async () => {
    const request = setup()
    expect((await request('__proto__')).status).toBe(400)
    expect((await request(undefined, { 'content-length': '10' })).status).toBe(400)
    expect((await request(undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(400)
    expect((await setup('https://phanoknohbidqtgrpwvk.supabase.co')()).status).toBe(503)
    expect(getUser).not.toHaveBeenCalled()
    expect(fetchFinology).not.toHaveBeenCalled()
  })

  it('rejects unsigned and inactive users before contacting Finology', async () => {
    const request = setup()
    getUser.mockResolvedValueOnce({ data: { user: null } })
    expect((await request()).status).toBe(401)
    rpc.mockResolvedValueOnce({ data: { id: 'advisor-1', is_active: false, role: 'advisor' } })
    expect((await request()).status).toBe(403)
    expect(fetchFinology).not.toHaveBeenCalled()
  })

  it('keeps every loan, excludes partial and history-dependent plans, and shares cached results', async () => {
    const direct = 'DIRECT STAFFORD UNSUBSIDIZED'
    const parent = 'DIRECT PARENT PLUS'
    fetchFinology.mockResolvedValueOnce(Response.json({ loans: [
      { loanType: direct, eligiblePlanTypes: ['STANDARD', 'GRADUATED', 'REPAYMENT ASSISTANCE', 'PAY AS YOU EARN'] },
      { loanType: parent, eligiblePlanTypes: ['STANDARD', 'GRADUATED'] },
    ] }))
    fetchFinology.mockResolvedValueOnce(Response.json({
      projections: ['STANDARD', 'GRADUATED'].map(planType => ({
        planType, year1MonthlyPayment: 300, monthsToFinish: 120, totalOutOfPocket: 40000,
        amountForgiven: 0, forgivenessTaxesOwed: 0,
      })),
      provenance: {
        ruleVersion: 'test-ledger', verifyUrl: 'https://api.finology.tech/v1/verify/ac4b2511-3185-4c4a-b955-a8c6c9892202',
      },
    }))
    const request = setup()
    const [first, second] = await Promise.all([request(), request()])
    expect(first).toEqual(second)
    expect(first).toMatchObject({ status: 200, data: { reviewRequired: ['PAY AS YOU EARN'] } })
    expect(JSON.stringify(first)).not.toContain('fk_test')
    expect(fetchFinology).toHaveBeenCalledTimes(2)
    const arms = JSON.parse(fetchFinology.mock.calls[1][1].body).arms
    expect(arms.map((arm: { scenario: { planType: string } }) => arm.scenario.planType)).toEqual(['STANDARD', 'GRADUATED'])
    expect(arms.every((arm: { loans: { loanType: string }[] }) => arm.loans.map(loan => loan.loanType).join() === [direct, parent].join())).toBe(true)
  })
})
