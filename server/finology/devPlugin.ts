import type { Plugin } from 'vite'
import { createSandboxHandler } from './handler'

export function finologyDevPlugin(config: Parameters<typeof createSandboxHandler>[0]): Plugin {
  return {
    name: 'tac-finology-sandbox',
    apply: 'serve',
    configureServer(server) {
      const handle = createSandboxHandler(config, true)
      server.middlewares.use((req, res, next) => {
        const target = new URL(req.url ?? '/', 'http://localhost')
        if ((target.pathname !== '/api/crm/session' || target.searchParams.get('workflow') !== 'finology-sandbox')) return next()
        return handle(req, res)
      })
    },
  }
}
