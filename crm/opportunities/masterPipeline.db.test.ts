import { readFileSync, readdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { PGlite } from '@electric-sql/pglite'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { citext } = require('@electric-sql/pglite/contrib/citext')
const { pgcrypto } = require('@electric-sql/pglite/contrib/pgcrypto')

const migrations = new URL('../../supabase/migrations/', import.meta.url)
const db = new PGlite({ extensions: { citext, pgcrypto } })
const users = { owner: randomUUID(), advisor: randomUUID(), other: randomUUID(), inactive: randomUUID() }
const household = randomUUID()
const vertical = '11111111-1111-1111-1111-111111111102'
const pipeline = '22222222-2222-2222-2222-222222222212'
const identified = '33333333-3333-3333-3333-333333333201'
const quoteRequested = '33333333-3333-3333-3333-333333333203'
const bound = '33333333-3333-3333-3333-333333333205'
const timestamp = '2026-12-01T12:00:00Z'

async function asUser(role: keyof typeof users | 'anon') {
  await db.exec('RESET ROLE')
  await db.query("SELECT set_config('request.jwt.claim.sub', $1, false)", [role === 'anon' ? '' : users[role]])
  await db.exec(role === 'anon' ? 'SET ROLE anon' : 'SET ROLE authenticated')
}

async function seedOpportunities(count: number) {
  await db.exec('RESET ROLE')
  const ids = Array.from({ length: count }, (_, index) => `00000000-0000-4000-8000-00000000000${index + 1}`)
  for (const id of ids) {
    await db.query(`INSERT INTO opportunities(id, household_id, service_vertical_id, pipeline_id, stage_id, title, updated_at)
      VALUES ($1,$2,$3,$4,$5,'Synthetic coverage',$6)`, [id, household, vertical, pipeline, identified, timestamp])
  }
  return ids
}

function move(ids: string[], dest: string, staleId?: string) {
  return db.query('SELECT move_master_pipeline_opportunities($1,$2,$3)', [household, vertical, JSON.stringify(
    ids.map(id => ({ id, from_stage: identified, to_stage: dest, expected_updated_at: id === staleId ? '2025-01-01Z' : timestamp })),
  )])
}

beforeAll(async () => {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA extensions; CREATE SCHEMA auth; CREATE SCHEMA storage;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS $$SELECT current_user::text$$;
    CREATE TABLE auth.users (id uuid PRIMARY KEY,email text,raw_user_meta_data jsonb DEFAULT '{}');
    CREATE TABLE storage.buckets(id text PRIMARY KEY,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text,name text,owner uuid);
    GRANT USAGE ON SCHEMA public,auth TO authenticated,anon,service_role;
  `)
  const prerequisite = '20261023044613_student_loan_upload_review.sql'
  const hardening = '20261028150954_crm_privilege_hardening.sql'
  const master = '20261214220551_master_pipeline.sql'
  // The later routing and booking releases depend on provisioned advisor data
  // and draft booking tables. Apply the CRM schema plus its privilege hardening.
  const files = readdirSync(migrations).filter(file =>
    /^\d.*\.sql$/.test(file) && (file <= prerequisite || file === hardening || file === master),
  ).sort()
  for (const file of files) {
    try {
      await db.exec(readFileSync(new URL(file, migrations), 'utf8'))
    } catch (error) {
      throw new Error(`Could not apply ${file}: ${String(error)}`)
    }
  }
  for (const [name, id] of Object.entries(users)) {
    await db.query('INSERT INTO auth.users (id,email) VALUES ($1,$2)', [id, `${name}@master-pipeline.example.invalid`])
  }
  await db.query("UPDATE profiles SET role='owner' WHERE id=$1", [users.owner])
  await db.query('UPDATE profiles SET is_active=false WHERE id=$1', [users.inactive])
  const advisorId = randomUUID()
  await db.query(`INSERT INTO advisor_profiles (id,user_id,display_name,slug)
    VALUES ($1,$2,'Synthetic advisor','master-pipeline-qa')`, [advisorId, users.advisor])
  await db.query(`INSERT INTO households (id,display_name,assigned_advisor_id,relationship_pipeline_id,relationship_stage_id)
    VALUES ($1,'Synthetic household',$2,'22222222-2222-2222-2222-222222222201','33333333-3333-3333-3333-333333333001')`, [household, advisorId])
}, 60_000)

afterAll(async () => { await db.close() })

describe('master pipeline on synthetic PostgreSQL data', () => {
  it('rejects stale or unauthorized batches, then writes one audit and activity per selected opportunity', async () => {
    const ids = await seedOpportunities(3)
    const targetIds = ids.slice(0, 2)
    await asUser('other')
    await expect(move(targetIds, quoteRequested)).rejects.toThrow(/unavailable/i)
    await asUser('inactive')
    await expect(move(targetIds, quoteRequested)).rejects.toThrow(/unavailable/i)
    await asUser('advisor')
    await expect(move(targetIds, quoteRequested, ids[1])).rejects.toThrow(/changed/i)
    await expect(move(targetIds, '33333333-3333-3333-3333-333333333101')).rejects.toThrow(/stage not on/i)
    expect((await db.query('SELECT DISTINCT stage_id FROM opportunities')).rows).toEqual([{ stage_id: identified }])
    await asUser('owner')
    expect((await db.query("SELECT id FROM audit_logs WHERE action='stage.changed'")).rows).toHaveLength(0)
    await asUser('advisor')
    await move(targetIds, bound)
    expect((await db.query<{ id: string }>("SELECT id FROM opportunities WHERE status='won' AND closed_at IS NOT NULL ORDER BY id")).rows.map(row => row.id)).toEqual(targetIds)
    expect((await db.query("SELECT id FROM opportunities WHERE status='open'")).rows).toEqual([{ id: ids[2] }])
    expect((await db.query("SELECT id FROM activities WHERE activity_type='stage_changed'")).rows).toHaveLength(2)
    await asUser('owner')
    expect((await db.query("SELECT id FROM audit_logs WHERE action='stage.changed'")).rows).toHaveLength(2)
  })

  it('counts one selected quote, preserves alternatives, and scopes its revenue view to authorized users', async () => {
    await db.exec('RESET ROLE')
    const id = randomUUID()
    await db.query(`INSERT INTO opportunities(id, household_id, service_vertical_id, pipeline_id, stage_id, title, estimated_revenue_cents)
      VALUES ($1,$2,$3,$4,$5,'Synthetic auto',15000)`, [id, household, vertical, pipeline, identified])
    await asUser('advisor')
    const first = (await db.query<{ id: string }>("INSERT INTO opportunity_quotes(opportunity_id,label,revenue_cents) VALUES ($1,'Option A',10000) RETURNING id", [id])).rows[0].id
    const second = (await db.query<{ id: string }>("INSERT INTO opportunity_quotes(opportunity_id,label,revenue_cents) VALUES ($1,'Option B',12000) RETURNING id", [id])).rows[0].id
    await db.query('SELECT select_opportunity_pending_quote($1,$2)', [id, first])
    await expect(db.query('UPDATE opportunity_quotes SET selected_for_pending_revenue=true WHERE id=$1', [second])).rejects.toThrow(/opportunity_quotes_one_pending_idx/)
    await db.query('SELECT select_opportunity_pending_quote($1,$2)', [id, second])
    expect((await db.query('SELECT pending_revenue_cents FROM master_pipeline_revenue WHERE id=$1', [id])).rows).toEqual([{ pending_revenue_cents: 12000 }])
    expect((await db.query('SELECT id FROM opportunity_quotes WHERE opportunity_id=$1', [id])).rows).toHaveLength(2)
    await expect(db.query('SELECT select_opportunity_pending_quote($1,$2)', [id, randomUUID()])).rejects.toThrow(/does not belong/i)
    expect((await db.query('SELECT pending_revenue_cents FROM master_pipeline_revenue WHERE id=$1', [id])).rows).toEqual([{ pending_revenue_cents: 12000 }])
    await db.query('SELECT select_opportunity_pending_quote($1,NULL)', [id])
    expect((await db.query('SELECT pending_revenue_cents FROM master_pipeline_revenue WHERE id=$1', [id])).rows).toEqual([{ pending_revenue_cents: null }])
    await db.query('SELECT select_opportunity_pending_quote($1,$2)', [id, second])
    await asUser('other')
    expect((await db.query('SELECT * FROM master_pipeline_revenue')).rows).toHaveLength(0)
    expect((await db.query('SELECT id FROM opportunity_quotes')).rows).toHaveLength(0)
    await expect(db.query('SELECT select_opportunity_pending_quote($1,$2)', [id, first])).rejects.toThrow(/unavailable/i)
    await asUser('anon')
    await expect(db.query('SELECT * FROM master_pipeline_revenue')).rejects.toThrow(/permission denied/i)
    await asUser('owner')
    await db.query('SELECT move_opportunity_stage($1,$2)', [id, bound])
    expect((await db.query('SELECT * FROM master_pipeline_revenue WHERE id=$1', [id])).rows).toHaveLength(0)
  })
})
