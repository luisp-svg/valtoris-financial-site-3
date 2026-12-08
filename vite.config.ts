import { defineConfig, loadEnv, type PluginOption } from 'vite'
import react from '@vitejs/plugin-react'
import { funnelPrerender } from './scripts/funnelPrerender'
import { finologyDevPlugin } from './server/finology/devPlugin'

export default defineConfig(({ command, mode }) => {
  const plugins: PluginOption[] = [react(), funnelPrerender()]
  if (command === 'serve') {
    const env = loadEnv(mode, process.cwd(), ['FINOLOGY_', 'SUPABASE_', 'VITE_SUPABASE_'])
    plugins.push(finologyDevPlugin({
      url: env.SUPABASE_URL || env.VITE_SUPABASE_URL || '',
      anonKey: env.SUPABASE_ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '',
      key: env.FINOLOGY_SANDBOX_API_KEY || '',
    }))
  }
  const previewEnabled = process.env.VERCEL_ENV === 'preview' &&
    process.env.TAC_FINOLOGY_PREVIEW === '1' &&
    process.env.VITE_SUPABASE_URL === 'https://cxgiaevervjttbuiramd.supabase.co'
  return {
    plugins,
    define: { 'import.meta.env.VITE_TAC_FINOLOGY_PREVIEW': JSON.stringify(previewEnabled) },
    server: { port: 5173 },
  }
})
