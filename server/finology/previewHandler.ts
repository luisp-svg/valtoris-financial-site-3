import { createSandboxHandler } from './handler.js'

export const finologyPreviewHandler = createSandboxHandler({
  url: process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '',
  anonKey: process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '',
  key: process.env.FINOLOGY_SANDBOX_API_KEY || '',
}, process.env.VERCEL_ENV === 'preview' && process.env.TAC_FINOLOGY_PREVIEW === '1')
