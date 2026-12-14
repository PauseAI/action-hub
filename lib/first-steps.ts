import type { ProfileStep } from '@/generated/prisma/enums'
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

/** One step on a volunteer's Home card, drawn by components/FirstSteps.tsx. */
export type HomeFirstStep =
  | {
      /** A step an admin set: ticked off or dismissed by hand. */
      kind: 'link'
      id: number
      title: string
      body: string | null
      url: string
      done: boolean
    }
  | {
      /** A built-in step about their own profile: done once the profile holds it. */
      kind: 'profile'
      step: ProfileStep
      title: string
      body: string
      url: string
      done: boolean
    }

/** The built-in profile steps, in the order the card shows them, ahead of the admins' steps. */
export const PROFILE_STEPS: { step: ProfileStep; title: string; body: string }[] = [
  {
    step: 'SKILLS',
    title: 'Add your skills',
    body: 'Projects that need them are suggested to you first.',
  },
  {
    step: 'BIO',
    title: 'Write a few lines about yourself',
    body: 'Other volunteers read it in the directory. You can start from your application.',
  },
  {
    step: 'PHOTO',
    title: 'Add a profile picture',
    body: 'So the people you work with can put a face to your name.',
  },
]
