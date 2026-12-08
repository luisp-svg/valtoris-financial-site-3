import type { IncomingMessage, ServerResponse } from 'node:http'
import { createSupabaseServerClient } from '../../lib/supabase/server.js'
import { isCrmSupportedRole } from '../../crm/types.js'
import { createSandboxRunner, devSupabaseUrl, isFixtureId, SandboxError } from './sandbox.js'

type Config = { url: string; anonKey: string; key: string }

export function createSandboxHandler(config: Config, enabled: boolean) {
  const url = config.url.replace(/\/$/, '')
  const run = url === devSupabaseUrl && config.anonKey && /^fk_test_[A-Za-z0-9_-]+$/.test(config.key)
    ? createSandboxRunner(config.key)
    : null

  return async (req: IncomingMessage, res: ServerResponse) => {
    const target = new URL(req.url ?? '/', 'http://localhost')

    if (!enabled) {
      res.writeHead(404, { 'Cache-Control': 'no-store' }).end()
      return
    }

    function send(status: number, value: object) {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
      res.end(JSON.stringify(value))
    }

    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST')
      return send(405, { error: 'Use POST to run a fictional case.' })
    }
    const fetchSite = req.headers['sec-fetch-site']
    if (req.headers['x-tac-finology'] !== '1' || (fetchSite && fetchSite !== 'same-origin') ||
        req.headers['transfer-encoding'] || (req.headers['content-length'] && req.headers['content-length'] !== '0')) {
      return send(400, { error: 'Use the TAC preview and select a fictional case.' })
    }
    const fixture = target.searchParams.get('fixture')
    if (!isFixtureId(fixture)) return send(400, { error: 'Choose a known fictional case.' })
    if (!run) return send(503, { error: 'Configure the TAC development project and Finology sandbox key first.' })

    try {
      const supabase = createSupabaseServerClient(req, res, { url, anonKey: config.anonKey })
      const { data: { user }, error: authError } = await supabase.auth.getUser()
      if (authError || !user) return send(401, { error: 'Sign in to TAC to run a sandbox case.' })
      const { data, error } = await supabase.rpc('crm_current_profile')
      const profile = Array.isArray(data) ? data[0] : data
      if (error) return send(503, { error: 'TAC could not verify your CRM profile.' })
      if (profile?.id !== user.id || profile.is_active !== true || !isCrmSupportedRole(profile.role)) {
        return send(403, { error: 'An active TAC advisor or owner profile is required.' })
      }
      return send(200, await run(fixture))
    } catch (error) {
      if (error instanceof SandboxError) return send(error.status, { error: error.message })
      return send(502, { error: 'The sandbox request could not finish. Try again later.' })
    }
  }
}
