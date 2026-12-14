import { canAdminChapter, type ChapterAccess } from './chapter-access'

/**
 * Who a first step is for: everyone, the people whose country it is, or a chapter's members.
 * Global admins edit every scope; a chapter's lead and deputies edit their chapter's.
 */
export type FirstStepScope =
  | { kind: 'everyone' }
  | { kind: 'country'; country: string }
  | { kind: 'chapter'; chapterId: number }

export const FIRST_STEP_TITLE_MAX = 120
export const FIRST_STEP_BODY_MAX = 300

/** The rows of `scope`, as a Prisma `where`. */
export function scopeWhere(scope: FirstStepScope) {
  return {
    country: scope.kind === 'country' ? scope.country : null,
    nationalChapterId: scope.kind === 'chapter' ? scope.chapterId : null,
  }
}

/** The scope a stored row belongs to. */
export function scopeOf(task: {
  country: string | null
  nationalChapterId: number | null
}): FirstStepScope {
  if (task.nationalChapterId !== null) return { kind: 'chapter', chapterId: task.nationalChapterId }
  if (task.country !== null) return { kind: 'country', country: task.country }
  return { kind: 'everyone' }
}

export function canEditFirstSteps(access: ChapterAccess, scope: FirstStepScope): boolean {
  return scope.kind === 'chapter' ? canAdminChapter(access, scope.chapterId) : access.globalAdmin
}
