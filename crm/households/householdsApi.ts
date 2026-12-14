import type { PostgrestError, SupabaseClient } from '@supabase/supabase-js'
import { readAllPages } from '../../lib/readAllPages'
import { formatActivityTypeLabel as formatPlatformActivityTypeLabel } from '../../platform/activities'
import { countOpenPolicyCases } from '../production/caseWorkspace'
import { fetchHouseholdProductionApplications } from '../production/productionApi'
import { slimLiveCasesByOpportunityId } from '../opportunities/convertOpportunityView'
import { MANUAL_CONTACT_HOUSEHOLD_EXCLUSION } from '../contacts/exclusions'
import {
  fetchHouseholdActivityRecords,
  fetchHouseholdNotes,
} from './notesApi'
import { normalizeEmail, normalizePhone } from './normalizeContact'
import { buildHouseholdTimeline } from './timeline'
import { isActiveHouseholdPolicy } from './activePolicyStatus'
import type {
  AssessmentCaptureChannel,
  CreateHouseholdMemberInput,
  CrmHouseholdDetail,
  CrmHouseholdListItem,
  CrmHouseholdWorkspace,
  HouseholdActivityRecord,
  HouseholdActivitySummary,
  HouseholdAdvisorSummary,
  HouseholdAnnualReviewSummary,
  HouseholdAssessmentSummary,
  HouseholdDocumentSummary,
  HouseholdMemberSummary,
  HouseholdNote,
  HouseholdOpenOpportunitySummary,
  HouseholdOpenTaskSummary,
  HouseholdPolicySummary,
  HouseholdStageSummary,
  HouseholdTimelineItem,
  MemberRelationship,
  MemberRelationshipCreateOption,
  UpdateHouseholdMemberInput,
  WorkspaceAssessmentType,
  WorkspaceLoadResult,
} from './types'
import { PUBLIC_REPORT_CARD_ASSESSMENT_TYPES, isPublicReportCardAssessmentType } from '../../modules/reportCard/publicIngestCatalog'

/**
 * households has two FKs to advisor_profiles (assigned + original) — pin assigned_advisor_id.
 * pipeline_stages is pinned via relationship_stage_id for clarity.
 * Members are optional embeds; RLS may hide them for unassigned-pool rows.
 */
const MEMBER_EMBED_SELECT = `
    id,
    household_id,
    first_name,
    last_name,
    relationship,
    is_primary_contact,
    email,
    phone,
    date_of_birth,
    created_at,
    updated_at,
    deleted_at
`

const HOUSEHOLD_LIST_SELECT = `
  id,
  display_name,
  status,
  primary_email,
  primary_phone,
  assigned_advisor_id,
  relationship_stage_id,
  updated_at,
  assigned_advisor:advisor_profiles!assigned_advisor_id ( id, display_name ),
  relationship_stage:pipeline_stages!relationship_stage_id ( id, name, code ),
  members:household_members!household_id (
    ${MEMBER_EMBED_SELECT}
  )
`

const HOUSEHOLD_DETAIL_SELECT = `
  id,
  display_name,
  status,
  primary_email,
  primary_phone,
  address_line1,
  address_line2,
  city,
  state,
  postal_code,
  assigned_advisor_id,
  relationship_stage_id,
  created_at,
  updated_at,
  assigned_advisor:advisor_profiles!assigned_advisor_id ( id, display_name ),
  relationship_stage:pipeline_stages!relationship_stage_id ( id, name, code ),
  members:household_members!household_id (
    ${MEMBER_EMBED_SELECT}
  )
`

/**
 * Intentional bounds for one-shot workspace preview collections.
 * Timeline notes/activities use `TIMELINE_FETCH_LIMIT` (50) in notesApi.
 */
export const WORKSPACE_PREVIEW_LIMITS = {
  openTasks: 8,
  openOpportunities: 8,
  recentActivities: 12,
  recentDocuments: 8,
  activePolicies: 50,
} as const

/**
 * Split complete scoring collections into preview-limited UI lists while
 * preserving full arrays for Financial Progress engine input.
 * Single fetch → no duplicate queries; UI limits stay unchanged.
 */
export function partitionWorkspaceScoringCollections(args: {
  openTasks: HouseholdOpenTaskSummary[]
  activePolicies: HouseholdPolicySummary[]
}): {
  openTasks: HouseholdOpenTaskSummary[]
  activePolicies: HouseholdPolicySummary[]
  financialProgressOpenTasks: HouseholdOpenTaskSummary[]
  financialProgressPolicies: HouseholdPolicySummary[]
} {
  return {
    openTasks: args.openTasks.slice(0, WORKSPACE_PREVIEW_LIMITS.openTasks),
    activePolicies: args.activePolicies.slice(0, WORKSPACE_PREVIEW_LIMITS.activePolicies),
    financialProgressOpenTasks: args.openTasks,
    financialProgressPolicies: args.activePolicies,
  }
}

const MEMBER_ROW_SELECT = `
  id,
  household_id,
  first_name,
  last_name,
  relationship,
  is_primary_contact,
  email,
  phone,
  date_of_birth,
  created_at,
  updated_at,
  deleted_at
`

const MEMBER_RELATIONSHIPS = new Set<MemberRelationship>([
  'primary',
  'spouse',
  'partner',
  'child',
  'dependent',
  'parent',
  'grandparent',
  'business_partner',
  'employee',
  'other',
])

/** Options shown for create / edit. Includes schema-supported Partner and Dependent. */
export const MEMBER_RELATIONSHIP_CREATE_OPTIONS: {
  value: MemberRelationshipCreateOption
  label: string
}[] = [
  { value: 'primary', label: 'Primary/Self' },
  { value: 'spouse', label: 'Spouse' },
  { value: 'partner', label: 'Partner' },
  { value: 'child', label: 'Child' },
  { value: 'dependent', label: 'Dependent' },
  { value: 'parent', label: 'Parent' },
  { value: 'grandparent', label: 'Grandparent' },
  { value: 'business_partner', label: 'Business Partner' },
  { value: 'employee', label: 'Employee' },
  { value: 'other', label: 'Other' },
]

/**
 * Completed assessment types returned by workspace loading.
 * Intentionally excludes `household_onboarding` (dedicated onboarding APIs).
 */
export const WORKSPACE_ASSESSMENT_TYPES: readonly WorkspaceAssessmentType[] = PUBLIC_REPORT_CARD_ASSESSMENT_TYPES

const WORKSPACE_ASSESSMENT_TYPE_SET = new Set<string>(WORKSPACE_ASSESSMENT_TYPES)

const ASSESSMENT_CAPTURE_CHANNELS = new Set<string>([
  'public_self_report',
  'advisor_onboarding',
  'advisor_reviewed',
  'imported',
  'unknown',
])

export function normalizeAssessmentCaptureChannel(
  value: unknown,
): AssessmentCaptureChannel {
  if (typeof value === 'string' && ASSESSMENT_CAPTURE_CHANNELS.has(value)) {
    return value as AssessmentCaptureChannel
  }
  // Pre-020 rows / missing column → unknown (not trusted advisor evidence by accident).
  return 'unknown'
}

/**
 * Whether a completed workspace assessment may feed Household Financial Progress.
 * Excludes public self-report Initial Financial Diagnostics by provenance — not by type alone.
 */
export function isEligibleForFinancialProgressEvidence(
  assessment: Pick<HouseholdAssessmentSummary, 'capture_channel'>,
): boolean {
  return assessment.capture_channel !== 'public_self_report'
}

/**
 * Public Family Report Card / Initial Financial Diagnostic rows remain queryable
 * for CRM diagnostic history (separate from Financial Progress evidence).
 */
export function isPublicFamilyDiagnostic(
  assessment: Pick<HouseholdAssessmentSummary, 'assessment_type' | 'capture_channel'>,
): boolean {
  return (
    assessment.assessment_type === 'family' &&
    assessment.capture_channel === 'public_self_report'
  )
}

export function isPublicSelfReportAssessment(
  assessment: Pick<HouseholdAssessmentSummary, 'assessment_type' | 'capture_channel'>,
): boolean {
  return (
    assessment.capture_channel === 'public_self_report' &&
    isPublicReportCardAssessmentType(assessment.assessment_type)
  )
}

export function formatSupabaseError(source: string, error: unknown): string {
  if (error instanceof Error && error.name === 'PrimarySwitchMutationError') {
    return error.message
  }
  if (error && typeof error === 'object') {
    const e = error as Partial<PostgrestError> & { message?: string }
    const parts = [
      `${source} failed`,
      e.message ? `message=${e.message}` : null,
      e.code ? `code=${e.code}` : null,
      e.details ? `details=${e.details}` : null,
      e.hint ? `hint=${e.hint}` : null,
    ].filter(Boolean)
    if (parts.length > 1) return parts.join(' | ')
  }
  if (error instanceof Error && error.message) {
    return `${source} failed | message=${error.message}`
  }
  return `${source} failed | message=Unknown error`
}

function asSingle<T>(value: unknown): T | null {
  if (Array.isArray(value)) return (value[0] as T) ?? null
  return (value as T) ?? null
}

function normalizeRelationship(value: unknown): MemberRelationship {
  if (typeof value === 'string' && MEMBER_RELATIONSHIPS.has(value as MemberRelationship)) {
    return value as MemberRelationship
  }
  return 'other'
}

function sortMembers(members: HouseholdMemberSummary[]): HouseholdMemberSummary[] {
  return [...members].sort((a, b) => {
    if (a.is_primary_contact !== b.is_primary_contact) {
      return a.is_primary_contact ? -1 : 1
    }
    return `${a.last_name} ${a.first_name}`.localeCompare(`${b.last_name} ${b.first_name}`)
  })
}

function normalizeMemberRow(
  member: Record<string, unknown>,
  fallbackHouseholdId?: string,
): HouseholdMemberSummary | null {
  if (
    typeof member.id !== 'string' ||
    typeof member.first_name !== 'string' ||
    typeof member.last_name !== 'string'
  ) {
    return null
  }
  if (member.deleted_at != null) return null

  const householdId =
    typeof member.household_id === 'string'
      ? member.household_id
      : fallbackHouseholdId
  if (!householdId) return null

  return {
    id: member.id,
    household_id: householdId,
    first_name: member.first_name,
    last_name: member.last_name,
    relationship: normalizeRelationship(member.relationship),
    is_primary_contact: Boolean(member.is_primary_contact),
    email: (member.email as string | null) ?? null,
    phone: (member.phone as string | null) ?? null,
    date_of_birth: (member.date_of_birth as string | null) ?? null,
    created_at: typeof member.created_at === 'string' ? member.created_at : '',
    updated_at: typeof member.updated_at === 'string' ? member.updated_at : '',
  }
}

function normalizeMembers(
  value: unknown,
  fallbackHouseholdId?: string,
): HouseholdMemberSummary[] {
  if (!Array.isArray(value)) return []
  const members: HouseholdMemberSummary[] = []
  for (const row of value) {
    if (!row || typeof row !== 'object') continue
    const normalized = normalizeMemberRow(row as Record<string, unknown>, fallbackHouseholdId)
    if (normalized) members.push(normalized)
  }
  return sortMembers(members)
}

function normalizeHouseholdListItem(row: Record<string, unknown>): CrmHouseholdListItem {
  const id = String(row.id)
  return {
    id,
    display_name: String(row.display_name),
    status: row.status as CrmHouseholdListItem['status'],
    primary_email: (row.primary_email as string | null) ?? null,
    primary_phone: (row.primary_phone as string | null) ?? null,
    assigned_advisor_id: (row.assigned_advisor_id as string | null) ?? null,
    relationship_stage_id: String(row.relationship_stage_id),
    updated_at: String(row.updated_at),
    assigned_advisor: asSingle<HouseholdAdvisorSummary>(row.assigned_advisor),
    relationship_stage: asSingle<HouseholdStageSummary>(row.relationship_stage),
    members: normalizeMembers(row.members, id),
  }
}

function normalizeHouseholdDetail(row: Record<string, unknown>): CrmHouseholdDetail {
  return {
    ...normalizeHouseholdListItem(row),
    created_at: String(row.created_at),
    address_line1: (row.address_line1 as string | null) ?? null,
    address_line2: (row.address_line2 as string | null) ?? null,
    city: (row.city as string | null) ?? null,
    state: (row.state as string | null) ?? null,
    postal_code: (row.postal_code as string | null) ?? null,
  }
}

export function formatHouseholdAddress(household: {
  address_line1: string | null
  address_line2: string | null
  city: string | null
  state: string | null
  postal_code: string | null
}): string | null {
  const line1 = household.address_line1?.trim()
  const line2 = household.address_line2?.trim()
  const city = household.city?.trim()
  const state = household.state?.trim()
  const postal = household.postal_code?.trim()
  const cityState = [city, state].filter(Boolean).join(', ')
  const cityStatePostal = [cityState, postal].filter(Boolean).join(' ')
  const parts = [line1, line2, cityStatePostal].filter(Boolean)
  return parts.length > 0 ? parts.join(', ') : null
}

export function getPrimaryContactName(household: CrmHouseholdListItem): string | null {
  const primary = household.members.find((member) => member.is_primary_contact)
  if (primary) {
    const name = `${primary.first_name} ${primary.last_name}`.trim()
    return name || null
  }
  return null
}

export function getPrimaryContactLabel(household: CrmHouseholdListItem): string {
  const name = getPrimaryContactName(household)
  if (name) return name
  if (household.primary_email) return String(household.primary_email)
  if (household.primary_phone) return household.primary_phone
  return 'Primary contact not yet assigned'
}

export function getStageLabel(household: CrmHouseholdListItem): string {
  if (household.relationship_stage?.name) return household.relationship_stage.name
  if (household.status) {
    return household.status.replace(/_/g, ' ')
  }
  return 'Stage unavailable'
}

export function getAdvisorLabel(household: CrmHouseholdListItem): string {
  return household.assigned_advisor?.display_name?.trim() || 'Unassigned'
}

export function getStatusLabel(status: CrmHouseholdListItem['status']): string {
  return status.replace(/_/g, ' ')
}

export function getRelationshipLabel(relationship: MemberRelationship): string {
  switch (relationship) {
    case 'primary':
      return 'Self'
    case 'spouse':
      return 'Spouse'
    case 'partner':
      return 'Partner'
    case 'child':
      return 'Child'
    case 'dependent':
      return 'Dependent'
    case 'parent':
      return 'Parent'
    case 'grandparent':
      return 'Grandparent'
    case 'business_partner':
      return 'Business Partner'
    case 'employee':
      return 'Employee'
    default:
      return 'Other'
  }
}

/** Dropdown options from the existing member_relationship enum only. */
export function getRelationshipSelectOptions(
  _current?: MemberRelationship | null,
): { value: MemberRelationship; label: string }[] {
  return MEMBER_RELATIONSHIP_CREATE_OPTIONS.map((option) => ({
    value: option.value,
    label: option.label,
  }))
}

export function getMemberDisplayName(member: HouseholdMemberSummary): string {
  return `${member.first_name} ${member.last_name}`.trim() || 'Unnamed member'
}

export function formatActivityTypeLabel(activityType: string): string {
  // Delegate to Activity Engine labels (Sprint 4B.3) for consistent wording.
  return formatPlatformActivityTypeLabel(activityType)
}

export async function fetchVisibleHouseholds(
  supabase: SupabaseClient,
): Promise<CrmHouseholdListItem[]> {
  const { data, error } = await supabase
    .from('households')
    .select(HOUSEHOLD_LIST_SELECT)
    .is('deleted_at', null)
    .is('merged_into_household_id', null)
    // Exclude networking Manual Contact households (status=lead + lead_source=manual_contact).
    .or(MANUAL_CONTACT_HOUSEHOLD_EXCLUSION)
    .order('updated_at', { ascending: false })

  if (error) throw error
  return (data ?? []).map((row) => normalizeHouseholdListItem(row as Record<string, unknown>))
}

export type HouseholdDirectoryOption = { id: string; name: string }
export type HouseholdDirectoryPage = {
  rows: CrmHouseholdListItem[]
  total: number
  page: number
  pageSize: number
  stages: HouseholdDirectoryOption[]
  advisors: HouseholdDirectoryOption[]
}

export const HOUSEHOLD_DIRECTORY_PAGE_SIZE = 50

/** Server search/count/paging share one RLS-protected database snapshot. */
export async function fetchHouseholdDirectory(
  supabase: SupabaseClient,
  options: {
    search?: string
    stageId?: string
    advisorId?: string
    assignment?: 'all' | 'assigned' | 'unassigned'
    page?: number
  } = {},
): Promise<HouseholdDirectoryPage> {
  const { data, error } = await supabase.rpc('search_household_directory', {
    p_search: options.search?.trim() ?? '',
    p_stage_id: options.stageId && options.stageId !== 'all' ? options.stageId : null,
    p_advisor_id: options.advisorId && options.advisorId !== 'all' ? options.advisorId : null,
    p_assignment: options.assignment ?? 'all',
    p_page: options.page ?? 1,
    p_page_size: HOUSEHOLD_DIRECTORY_PAGE_SIZE,
  })
  if (error) throw error
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('Invalid household directory response')
  }
  const payload = data as Record<string, unknown>
  const validOptions = (value: unknown): value is HouseholdDirectoryOption[] =>
    Array.isArray(value) && value.every((item) => item && typeof item === 'object'
      && typeof item.id === 'string' && typeof item.name === 'string')
  if (!Number.isSafeInteger(payload.total) || Number(payload.total) < 0
    || !Number.isSafeInteger(payload.page) || Number(payload.page) < 1
    || payload.pageSize !== HOUSEHOLD_DIRECTORY_PAGE_SIZE
    || Number(payload.page) > Math.max(1, Math.ceil(Number(payload.total) / HOUSEHOLD_DIRECTORY_PAGE_SIZE))
    || !Array.isArray(payload.rows) || payload.rows.length > HOUSEHOLD_DIRECTORY_PAGE_SIZE
    || !payload.rows.every((row) => row && typeof row === 'object'
      && typeof row.id === 'string' && typeof row.display_name === 'string')
    || !validOptions(payload.stages) || !validOptions(payload.advisors)) {
    throw new Error('Invalid household directory response')
  }
  return {
    rows: payload.rows.map((row) => normalizeHouseholdListItem(row as Record<string, unknown>)),
    total: Number(payload.total),
    page: Number(payload.page),
    pageSize: HOUSEHOLD_DIRECTORY_PAGE_SIZE,
    stages: payload.stages,
    advisors: payload.advisors,
  }
}

export async function fetchHouseholdById(
  supabase: SupabaseClient,
  householdId: string,
): Promise<CrmHouseholdDetail | null> {
  const { data, error } = await supabase
    .from('households')
    .select(HOUSEHOLD_DETAIL_SELECT)
    .eq('id', householdId)
    .is('deleted_at', null)
    .is('merged_into_household_id', null)
    .maybeSingle()

  if (error) throw error
  if (!data) return null
  return normalizeHouseholdDetail(data as Record<string, unknown>)
}

async function countActiveMembers(
  supabase: SupabaseClient,
  householdId: string,
): Promise<number> {
  const { count, error } = await supabase
    .from('household_members')
    .select('id', { count: 'exact', head: true })
    .eq('household_id', householdId)
    .is('deleted_at', null)

  if (error) throw error
  return count ?? 0
}

async function findPrimaryMemberId(
  supabase: SupabaseClient,
  householdId: string,
): Promise<string | null> {
  const { data, error } = await supabase
    .from('household_members')
    .select('id')
    .eq('household_id', householdId)
    .eq('is_primary_contact', true)
    .is('deleted_at', null)
    .maybeSingle()

  if (error) throw error
  return data?.id ?? null
}

async function setMemberPrimaryFlag(
  supabase: SupabaseClient,
  memberId: string,
  isPrimary: boolean,
): Promise<void> {
  const { error } = await supabase
    .from('household_members')
    .update({ is_primary_contact: isPrimary })
    .eq('id', memberId)
    .is('deleted_at', null)

  if (error) throw error
}

/**
 * Raised when a primary-contact switch clears the previous primary, the follow-up
 * write fails, and restoring the previous primary also fails.
 */
export class PrimarySwitchMutationError extends Error {
  readonly context: string
  readonly operationError: unknown
  readonly restoreError: unknown
  readonly previousPrimaryId: string
  readonly primaryMayBeUnset = true as const

  constructor(args: {
    context: string
    operationError: unknown
    restoreError: unknown
    previousPrimaryId: string
  }) {
    const operationMessage = formatSupabaseError(args.context, args.operationError)
    const restoreMessage = formatSupabaseError(
      `${args.context}_restore_primary`,
      args.restoreError,
    )
    super(
      `${args.context} failed after clearing the previous primary contact, and restoring the previous primary also failed. The household may currently have no primary contact. ${operationMessage} | ${restoreMessage}`,
    )
    this.name = 'PrimarySwitchMutationError'
    this.context = args.context
    this.operationError = args.operationError
    this.restoreError = args.restoreError
    this.previousPrimaryId = args.previousPrimaryId
  }
}

/**
 * After a failed create/update that cleared another member's primary flag, attempt
 * restore. Never swallows the original or restore error.
 * - Restore succeeds → rethrow the original operation error.
 * - Restore fails → throw PrimarySwitchMutationError (explicit no-primary warning).
 */
export async function recoverFromPrimarySwitchFailure(args: {
  context: string
  previousPrimaryId: string | null
  operationError: unknown
  restorePrimary: (previousPrimaryId: string) => Promise<void>
}): Promise<never> {
  const { context, previousPrimaryId, operationError, restorePrimary } = args
  if (!previousPrimaryId) {
    throw operationError
  }

  try {
    await restorePrimary(previousPrimaryId)
  } catch (restoreError) {
    if (import.meta.env.DEV) {
      console.error(
        '[crm/households/members]',
        formatSupabaseError(`${context}_restore_primary`, restoreError),
      )
      console.error(
        '[crm/households/members]',
        formatSupabaseError(context, operationError),
      )
    }
    throw new PrimarySwitchMutationError({
      context,
      operationError,
      restoreError,
      previousPrimaryId,
    })
  }

  throw operationError
}

function buildMemberWritePayload(input: {
  first_name: string
  last_name: string
  relationship: MemberRelationship
  is_primary_contact: boolean
  email: string | null
  phone: string | null
  date_of_birth: string | null
}) {
  const email = input.email?.trim() || null
  const phone = input.phone?.trim() || null
  return {
    first_name: input.first_name.trim(),
    last_name: input.last_name.trim(),
    relationship: input.relationship,
    is_primary_contact: input.is_primary_contact,
    email,
    normalized_email: normalizeEmail(email),
    phone,
    normalized_phone: normalizePhone(phone),
    date_of_birth: input.date_of_birth?.trim() || null,
  }
}

/**
 * Creates a household member. The first active member of a household is always
 * marked primary. Switching primary clears the previous primary first, with
 * best-effort restoration if the create fails afterward.
 */
export async function createHouseholdMember(
  supabase: SupabaseClient,
  input: CreateHouseholdMemberInput,
): Promise<HouseholdMemberSummary> {
  const { data: household, error: householdError } = await supabase.from('households')
    .select('lead_source').eq('id', input.household_id).single()
  if (householdError) throw householdError
  if (household?.lead_source === 'manual_contact') {
    const { data, error } = await supabase.rpc('add_household_member', {
      p_household_id: input.household_id,
      p_member: buildMemberWritePayload(input),
    })
    if (error) throw error
    const member = normalizeMemberRow(data as Record<string, unknown>)
    if (!member) throw new Error('Created member could not be normalized')
    return member
  }
  const activeCount = await countActiveMembers(supabase, input.household_id)
  const wantPrimary = activeCount === 0 ? true : Boolean(input.is_primary_contact)

  let previousPrimaryId: string | null = null
  if (wantPrimary) {
    previousPrimaryId = await findPrimaryMemberId(supabase, input.household_id)
    if (previousPrimaryId) {
      await setMemberPrimaryFlag(supabase, previousPrimaryId, false)
    }
  }

  const payload = {
    household_id: input.household_id,
    ...buildMemberWritePayload({ ...input, is_primary_contact: wantPrimary }),
  }

  try {
    const { data, error } = await supabase
      .from('household_members')
      .insert(payload)
      .select(MEMBER_ROW_SELECT)
      .single()

    if (error) throw error
    const normalized = normalizeMemberRow(data as Record<string, unknown>)
    if (!normalized) {
      throw new Error('Created member could not be normalized')
    }
    return normalized
  } catch (error) {
    return recoverFromPrimarySwitchFailure({
      context: 'create_member',
      previousPrimaryId,
      operationError: error,
      restorePrimary: (id) => setMemberPrimaryFlag(supabase, id, true),
    })
  }
}

/**
 * Updates a household member. When promoting to primary, clears the previous
 * primary first and restores it if the update fails.
 */
export async function updateHouseholdMember(
  supabase: SupabaseClient,
  memberId: string,
  householdId: string,
  input: UpdateHouseholdMemberInput,
): Promise<HouseholdMemberSummary> {
  const wantPrimary = Boolean(input.is_primary_contact)
  let previousPrimaryId: string | null = null

  if (wantPrimary) {
    previousPrimaryId = await findPrimaryMemberId(supabase, householdId)
    if (previousPrimaryId && previousPrimaryId !== memberId) {
      await setMemberPrimaryFlag(supabase, previousPrimaryId, false)
    } else {
      previousPrimaryId = null
    }
  }

  const payload = buildMemberWritePayload(input)

  try {
    const { data, error } = await supabase
      .from('household_members')
      .update(payload)
      .eq('id', memberId)
      .eq('household_id', householdId)
      .is('deleted_at', null)
      .select(MEMBER_ROW_SELECT)
      .maybeSingle()

    if (error) throw error
    if (!data) {
      throw new Error('Member not found or no longer available')
    }
    const normalized = normalizeMemberRow(data as Record<string, unknown>)
    if (!normalized) {
      throw new Error('Updated member could not be normalized')
    }
    return normalized
  } catch (error) {
    return recoverFromPrimarySwitchFailure({
      context: 'update_member',
      previousPrimaryId,
      operationError: error,
      restorePrimary: (id) => setMemberPrimaryFlag(supabase, id, true),
    })
  }
}

/** Soft-deletes a member via soft_delete_household_member RPC. Does not auto-assign a replacement primary. */
export async function softDeleteHouseholdMember(
  supabase: SupabaseClient,
  memberId: string,
  householdId: string,
): Promise<void> {
  const { data, error } = await supabase.rpc('soft_delete_household_member', {
    p_member_id: memberId,
  })

  if (error) throw error

  if (data !== memberId) {
    throw new Error(
      'delete_member failed | Soft-delete RPC did not confirm the expected member id.',
    )
  }

  // SELECT RLS hides soft-deleted rows; confirm the member is no longer visible as active.
  const { data: stillActive, error: verifyError } = await supabase
    .from('household_members')
    .select('id')
    .eq('id', memberId)
    .eq('household_id', householdId)
    .is('deleted_at', null)
    .maybeSingle()

  if (verifyError) throw verifyError
  if (stillActive) {
    throw new Error(
      'delete_member failed | Soft-delete did not take effect; member is still active.',
    )
  }
}

/**
 * Loads all open/in-progress tasks for the household.
 * Preview slicing happens in `partitionWorkspaceScoringCollections` so Financial
 * Progress scoring receives the complete set (task-title signals).
 */
export async function fetchOpenTasksForHousehold(
  supabase: SupabaseClient,
  householdId: string,
  options?: { all?: boolean },
): Promise<HouseholdOpenTaskSummary[]> {
  const query = () => supabase
    .from('tasks')
    .select('id, title, due_date, priority, status, assigned_user_id, workflow_type, assessment_id, lead_id')
    .eq('household_id', householdId)
    .is('deleted_at', null)
    .in('status', ['open', 'in_progress'])
    .order('due_date', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false })

  const { data, error } = options?.all
    ? { data: await readAllPages((start, end) => query().order('id').range(start, end)), error: null }
    : await query()
  if (error) throw error

  return (data ?? []).map((row) => ({
    id: String(row.id),
    title: String(row.title),
    due_date: (row.due_date as string | null) ?? null,
    priority: String(row.priority),
    status: String(row.status),
    assigned_user_id: (row.assigned_user_id as string | null) ?? null,
    workflow_type: (row.workflow_type as string | null) ?? null,
    assessment_id: (row.assessment_id as string | null) ?? null,
    lead_id: (row.lead_id as string | null) ?? null,
  }))
}

async function fetchOpenOpportunitiesForHousehold(
  supabase: SupabaseClient,
  householdId: string,
): Promise<HouseholdOpenOpportunitySummary[]> {
  const { data, error } = await supabase
    .from('opportunities')
    .select(
      `
      id,
      title,
      status,
      next_action,
      stage:pipeline_stages!stage_id ( id, name ),
      service_vertical:service_verticals!service_vertical_id ( id, code, name ),
      assigned_advisor:advisor_profiles!assigned_advisor_id ( id, display_name )
    `,
    )
    .eq('household_id', householdId)
    .eq('status', 'open')
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })
    .limit(WORKSPACE_PREVIEW_LIMITS.openOpportunities)

  if (error) throw error
  return (data ?? []).map((row) => {
    const record = row as Record<string, unknown>
    return {
      id: String(record.id),
      title: String(record.title),
      status: String(record.status),
      next_action: (record.next_action as string | null) ?? null,
      stage: asSingle<{ id: string; name: string }>(record.stage),
      service_vertical: asSingle<{ id: string; code: string; name: string }>(
        record.service_vertical,
      ),
      assigned_advisor: asSingle<{ id: string; display_name: string }>(record.assigned_advisor),
      liveCase: null,
    }
  })
}

export function attachLiveCasesToOpenOpportunities(
  opportunities: readonly HouseholdOpenOpportunitySummary[],
  applications: ReadonlyArray<{
    id: string
    opportunity_id: string | null
    production_stage: string
    deleted_at?: string | null
  }>,
): HouseholdOpenOpportunitySummary[] {
  const liveCases = slimLiveCasesByOpportunityId(applications)
  return opportunities.map((opportunity) => ({
    ...opportunity,
    liveCase: liveCases.get(opportunity.id) ?? null,
  }))
}

function liveCaseFields(
  applications: ReadonlyArray<{
    id: string
    opportunity_id: string | null
    production_stage: string
    deleted_at?: string | null
  }>,
): Array<{
  id: string
  opportunity_id: string | null
  production_stage: string
  deleted_at?: string | null
}> {
  return applications.map((row) => ({
    id: row.id,
    opportunity_id: row.opportunity_id,
    production_stage: row.production_stage,
    deleted_at: row.deleted_at,
  }))
}

function normalizeAssessmentAnswers(
  value: unknown,
): Record<string, unknown> | null {
  if (value == null) return null
  if (typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
  return null
}

/**
 * Normalizes a completed workspace assessment row.
 * Rejects onboarding types, drafts, missing completed_at, and soft-deleted rows.
 * Does not filter by capture_channel — callers decide FP vs diagnostic eligibility.
 */
export function normalizeWorkspaceAssessment(
  row: Record<string, unknown>,
): HouseholdAssessmentSummary | null {
  if (row.deleted_at != null && row.deleted_at !== '') return null

  const assessmentType = row.assessment_type
  if (
    typeof assessmentType !== 'string' ||
    !WORKSPACE_ASSESSMENT_TYPE_SET.has(assessmentType)
  ) {
    return null
  }

  // Prefer explicit lifecycle status when present (migration 019+).
  if (row.status != null && row.status !== 'completed') return null

  const completedAt = row.completed_at
  if (typeof completedAt !== 'string' || completedAt.trim() === '') return null

  return {
    id: String(row.id),
    assessment_type: assessmentType as WorkspaceAssessmentType,
    overall_score:
      typeof row.overall_score === 'number'
        ? row.overall_score
        : row.overall_score == null
          ? null
          : Number(row.overall_score),
    overall_grade: (row.overall_grade as string | null) ?? null,
    completed_at: completedAt,
    capture_channel: normalizeAssessmentCaptureChannel(row.capture_channel),
    answers: normalizeAssessmentAnswers(row.answers),
    derived_metrics: normalizeAssessmentAnswers(row.derived_metrics),
    priorities: Array.isArray(row.priorities) ? row.priorities : null,
  }
}

/**
 * Picks the latest completed assessment per workspace type that is eligible for
 * Household Financial Progress evidence (excludes public_self_report).
 * Pure helper for tests and fetchAssessmentsForHousehold.
 */
export function selectLatestWorkspaceAssessments(
  rows: readonly Record<string, unknown>[],
): {
  familyAssessment: HouseholdAssessmentSummary | null
  businessAssessment: HouseholdAssessmentSummary | null
  protectionAssessment: HouseholdAssessmentSummary | null
  retirementAssessment: HouseholdAssessmentSummary | null
} {
  let familyAssessment: HouseholdAssessmentSummary | null = null
  let businessAssessment: HouseholdAssessmentSummary | null = null
  let protectionAssessment: HouseholdAssessmentSummary | null = null
  let retirementAssessment: HouseholdAssessmentSummary | null = null

  for (const row of rows) {
    const assessment = normalizeWorkspaceAssessment(row)
    if (!assessment) continue
    if (!isEligibleForFinancialProgressEvidence(assessment)) continue
    if (assessment.assessment_type === 'family' && !familyAssessment) {
      familyAssessment = assessment
    } else if (assessment.assessment_type === 'business' && !businessAssessment) {
      businessAssessment = assessment
    } else if (assessment.assessment_type === 'protection' && !protectionAssessment) {
      protectionAssessment = assessment
    } else if (assessment.assessment_type === 'retirement' && !retirementAssessment) {
      retirementAssessment = assessment
    }
  }

  return {
    familyAssessment,
    businessAssessment,
    protectionAssessment,
    retirementAssessment,
  }
}

/**
 * Latest completed public Family Initial Financial Diagnostic for CRM display.
 * Does not feed Financial Progress; history is never deleted by this helper.
 */
export function selectLatestPublicFamilyDiagnostic(
  rows: readonly Record<string, unknown>[],
): HouseholdAssessmentSummary | null {
  for (const row of rows) {
    const assessment = normalizeWorkspaceAssessment(row)
    if (!assessment) continue
    if (isPublicFamilyDiagnostic(assessment)) return assessment
  }
  return null
}

export function selectLatestPublicSelfReportAssessment(
  rows: readonly Record<string, unknown>[],
): HouseholdAssessmentSummary | null {
  for (const row of rows) {
    const assessment = normalizeWorkspaceAssessment(row)
    if (!assessment) continue
    if (isPublicSelfReportAssessment(assessment)) return assessment
  }
  return null
}

async function fetchAssessmentsForHousehold(
  supabase: SupabaseClient,
  householdId: string,
): Promise<{
  familyAssessment: HouseholdAssessmentSummary | null
  businessAssessment: HouseholdAssessmentSummary | null
  protectionAssessment: HouseholdAssessmentSummary | null
  retirementAssessment: HouseholdAssessmentSummary | null
  publicFamilyDiagnostic: HouseholdAssessmentSummary | null
  publicFamilyDiagnosticCount: number
  publicLatestAssessment: HouseholdAssessmentSummary | null
  publicAssessmentCount: number
}> {
  const { data, error } = await supabase
    .from('assessments')
    .select(
      'id, assessment_type, status, overall_score, overall_grade, completed_at, capture_channel, answers, derived_metrics, priorities, deleted_at',
    )
    .eq('household_id', householdId)
    .in('assessment_type', [...WORKSPACE_ASSESSMENT_TYPES])
    .eq('status', 'completed')
    .not('completed_at', 'is', null)
    .is('deleted_at', null)
    .order('completed_at', { ascending: false })
    .order('id', { ascending: false })

  if (error) throw error

  const rows = (data ?? []) as Record<string, unknown>[]
  const selected = selectLatestWorkspaceAssessments(rows)
  let publicFamilyDiagnosticCount = 0
  let publicAssessmentCount = 0
  for (const row of rows) {
    const assessment = normalizeWorkspaceAssessment(row)
    if (!assessment) continue
    if (isPublicFamilyDiagnostic(assessment)) publicFamilyDiagnosticCount += 1
    if (isPublicSelfReportAssessment(assessment)) publicAssessmentCount += 1
  }

  return {
    ...selected,
    publicFamilyDiagnostic: selectLatestPublicFamilyDiagnostic(rows),
    publicFamilyDiagnosticCount,
    publicLatestAssessment: selectLatestPublicSelfReportAssessment(rows),
    publicAssessmentCount,
  }
}

async function fetchLatestAnnualReview(
  supabase: SupabaseClient,
  householdId: string,
): Promise<HouseholdAnnualReviewSummary | null> {
  const { data, error } = await supabase
    .from('annual_reviews')
    .select('id, scheduled_for, completed_at, summary')
    .eq('household_id', householdId)
    .is('deleted_at', null)
    .order('scheduled_for', { ascending: false, nullsFirst: false })
    .order('updated_at', { ascending: false })
    .limit(1)

  if (error) throw error
  const row = data?.[0]
  if (!row) return null
  return {
    id: String(row.id),
    scheduled_for: (row.scheduled_for as string | null) ?? null,
    completed_at: (row.completed_at as string | null) ?? null,
    summary: (row.summary as string | null) ?? null,
  }
}

async function fetchRecentActivities(
  supabase: SupabaseClient,
  householdId: string,
): Promise<HouseholdActivitySummary[]> {
  const { data, error } = await supabase
    .from('activities')
    .select('id, activity_type, title, body, occurred_at')
    .eq('household_id', householdId)
    .is('deleted_at', null)
    .order('occurred_at', { ascending: false })
    .limit(WORKSPACE_PREVIEW_LIMITS.recentActivities)

  if (error) throw error
  return (data ?? []).map((row) => ({
    id: String(row.id),
    activity_type: String(row.activity_type),
    title: String(row.title),
    body: (row.body as string | null) ?? null,
    occurred_at: String(row.occurred_at),
  }))
}

/**
 * Loads all non-deleted policies, then keeps active ones.
 * Preview slicing happens in `partitionWorkspaceScoringCollections` so Financial
 * Progress scoring receives complete policy type/coverage/beneficiary signals.
 */
async function fetchActivePoliciesForHousehold(
  supabase: SupabaseClient,
  householdId: string,
): Promise<HouseholdPolicySummary[]> {
  const { data, error } = await supabase
    .from('policies')
    .select(
      'id, carrier, policy_type, status, coverage_amount, renewal_or_review_date, beneficiary, source_application_id',
    )
    .eq('household_id', householdId)
    .is('deleted_at', null)
    .order('updated_at', { ascending: false })

  if (error) throw error

  return (data ?? [])
    .map((row) => ({
      id: String(row.id),
      carrier: String(row.carrier),
      policy_type: String(row.policy_type),
      status: String(row.status),
      coverage_amount:
        typeof row.coverage_amount === 'number'
          ? row.coverage_amount
          : row.coverage_amount == null
            ? null
            : Number(row.coverage_amount),
      renewal_or_review_date: (row.renewal_or_review_date as string | null) ?? null,
      beneficiary:
        typeof row.beneficiary === 'string' && row.beneficiary.trim() !== ''
          ? row.beneficiary.trim()
          : null,
      source_application_id: row.source_application_id
        ? String(row.source_application_id)
        : null,
    }))
    .filter(isActiveHouseholdPolicy)
}

async function fetchRecentDocumentsForHousehold(
  supabase: SupabaseClient,
  householdId: string,
): Promise<HouseholdDocumentSummary[]> {
  const { data, error } = await supabase
    .from('documents')
    .select('id, file_name, doc_type, created_at')
    .eq('household_id', householdId)
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(WORKSPACE_PREVIEW_LIMITS.recentDocuments)

  if (error) throw error
  return (data ?? []).map((row) => ({
    id: String(row.id),
    file_name: String(row.file_name),
    doc_type: String(row.doc_type),
    created_at: String(row.created_at),
  }))
}

/** Soft-fail helper for non-critical overview sections (tasks, assessments, etc.). */
async function settledOrEmpty<T>(promise: Promise<T>, fallback: T, source: string): Promise<T> {
  try {
    return await promise
  } catch (error) {
    if (import.meta.env.DEV) {
      console.error('[crm/households/workspace]', formatSupabaseError(source, error))
    }
    return fallback
  }
}

/**
 * Settles a workspace section without throwing.
 * Preserves a domain fallback while recording success vs failure.
 */
export async function settleWorkspaceLoad<T>(
  promise: Promise<T>,
  fallback: T,
  source: string,
): Promise<WorkspaceLoadResult<T>> {
  try {
    const value = await promise
    return { ok: true, value }
  } catch (error) {
    const formatted = formatSupabaseError(source, error)
    if (import.meta.env.DEV) {
      console.error('[crm/households/workspace]', formatted)
    }
    return { ok: false, value: fallback, error: formatted }
  }
}

/**
 * Builds the merged timeline only when both sources loaded successfully.
 * On partial/failed loads returns [] — callers must check timelineComplete.
 */
export function buildWorkspaceTimeline(
  notesResult: WorkspaceLoadResult<HouseholdNote[]>,
  activitiesResult: WorkspaceLoadResult<HouseholdActivityRecord[]>,
): { timeline: HouseholdTimelineItem[]; timelineComplete: boolean } {
  if (!notesResult.ok || !activitiesResult.ok) {
    return { timeline: [], timelineComplete: false }
  }
  return {
    timeline: buildHouseholdTimeline(notesResult.value, activitiesResult.value),
    timelineComplete: true,
  }
}

export async function fetchHouseholdWorkspace(
  supabase: SupabaseClient,
  householdId: string,
): Promise<CrmHouseholdWorkspace | null> {
  const household = await fetchHouseholdById(supabase, householdId)
  if (!household) return null

  const [
    openTasks,
    openOpportunities,
    assessments,
    annualReview,
    recentActivities,
    notes,
    activities,
    activePolicies,
    recentDocuments,
    productionApplications,
  ] = await Promise.all([
    settledOrEmpty(
      fetchOpenTasksForHousehold(supabase, householdId),
      [] as HouseholdOpenTaskSummary[],
      'open_tasks',
    ),
    settledOrEmpty(
      fetchOpenOpportunitiesForHousehold(supabase, householdId),
      [] as HouseholdOpenOpportunitySummary[],
      'open_opportunities',
    ),
    settledOrEmpty(
      fetchAssessmentsForHousehold(supabase, householdId),
      {
        familyAssessment: null,
        businessAssessment: null,
        protectionAssessment: null,
        retirementAssessment: null,
        publicFamilyDiagnostic: null,
        publicFamilyDiagnosticCount: 0,
        publicLatestAssessment: null,
        publicAssessmentCount: 0,
      },
      'assessments',
    ),
    settledOrEmpty(
      fetchLatestAnnualReview(supabase, householdId),
      null as HouseholdAnnualReviewSummary | null,
      'annual_reviews',
    ),
    settledOrEmpty(
      fetchRecentActivities(supabase, householdId),
      [] as HouseholdActivitySummary[],
      'activities',
    ),
    settleWorkspaceLoad(
      fetchHouseholdNotes(supabase, householdId),
      [] as HouseholdNote[],
      'notes',
    ),
    settleWorkspaceLoad(
      fetchHouseholdActivityRecords(supabase, householdId),
      [] as HouseholdActivityRecord[],
      'activity_records',
    ),
    settledOrEmpty(
      fetchActivePoliciesForHousehold(supabase, householdId),
      [] as HouseholdPolicySummary[],
      'active_policies',
    ),
    settledOrEmpty(
      fetchRecentDocumentsForHousehold(supabase, householdId),
      [] as HouseholdDocumentSummary[],
      'recent_documents',
    ),
    settledOrEmpty(
      fetchHouseholdProductionApplications(supabase, householdId),
      [],
      'production_applications',
    ),
  ])

  const { timeline, timelineComplete } = buildWorkspaceTimeline(notes, activities)
  const scoringCollections = partitionWorkspaceScoringCollections({
    openTasks,
    activePolicies,
  })

  return {
    household,
    openTasks: scoringCollections.openTasks,
    openOpportunities: attachLiveCasesToOpenOpportunities(
      openOpportunities,
      liveCaseFields(productionApplications),
    ),
    familyAssessment: assessments.familyAssessment,
    businessAssessment: assessments.businessAssessment,
    protectionAssessment: assessments.protectionAssessment,
    retirementAssessment: assessments.retirementAssessment,
    publicFamilyDiagnostic: assessments.publicFamilyDiagnostic,
    publicFamilyDiagnosticCount: assessments.publicFamilyDiagnosticCount,
    publicLatestAssessment: assessments.publicLatestAssessment,
    publicAssessmentCount: assessments.publicAssessmentCount,
    annualReview,
    recentActivities,
    notes,
    activities,
    timeline,
    timelineComplete,
    openCasesCount: countOpenPolicyCases(productionApplications),
    activePolicies: scoringCollections.activePolicies,
    financialProgressPolicies: scoringCollections.financialProgressPolicies,
    financialProgressOpenTasks: scoringCollections.financialProgressOpenTasks,
    recentDocuments,
  }
}
