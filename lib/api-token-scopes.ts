import { z } from 'zod'
import type { ChapterAccess } from './chapter-access'
import { canManageOpportunities } from './permissions'

/** What an API token may do. Its owner's own permissions still apply on top. */
export const API_TOKEN_SCOPES = {
  'bug_reports:read': 'Read bug reports and their comments',
  'bug_reports:write': 'Comment on bug reports and change their status',
  'opportunities:read': 'List and read opportunities, and what to look for in each country',
  'opportunities:write': 'Add and update opportunities, and record chapters’ answers',
} as const

export type ApiTokenScope = keyof typeof API_TOKEN_SCOPES

export const ApiTokenScopeSchema = z.enum(
  Object.keys(API_TOKEN_SCOPES) as [ApiTokenScope, ...ApiTokenScope[]],
)

const ALL = Object.keys(API_TOKEN_SCOPES) as ApiTokenScope[]

/**
 * The scopes `viewer` may give a token, and may use through one: every scope for a global admin,
 * the Opportunities ones for an organiser, none for anyone else.
 */
export function scopesOf(viewer: { id: number; access: ChapterAccess }): ApiTokenScope[] {
  if (viewer.access.globalAdmin) return ALL
  return canManageOpportunities(viewer) ? ALL.filter((s) => s.startsWith('opportunities:')) : []
}
