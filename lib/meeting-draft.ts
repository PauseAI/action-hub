import type { MeetingBase, MeetingValues } from './meetings'

/** What someone had typed into a meeting and not saved, and for an edit, what it started from. */
export type MeetingDraft = { values: MeetingValues; base?: MeetingBase }

/** The same for a team's notes template. */
export type TemplateDraft = { text: string; base: string | null }

/** Each person's own, as someone else may sign in to the same tab. `of` is a meeting or a team. */
const PREFIX = 'meeting-draft:'
export const draftKey = (userId: number, of: string) => `${PREFIX}${userId}:${of}`

/**
 * Unsaved writing outlasts its page, as being signed out or going back takes that away. It is
 * kept in this tab until it is closed. Storage can be full or blocked, so nothing relies on it.
 */
export function keepDraft(key: string, draft: MeetingDraft | TemplateDraft) {
  try {
    sessionStorage.setItem(key, JSON.stringify(draft))
  } catch {
    // The page still asks before it is left.
  }
}

export function dropDraft(key: string) {
  try {
    sessionStorage.removeItem(key)
  } catch {
    // Nothing was kept.
  }
}

/** For someone logging out, perhaps of a computer they share. */
export function dropAllDrafts() {
  try {
    for (const key of Object.keys(sessionStorage)) {
      if (key.startsWith(PREFIX)) sessionStorage.removeItem(key)
    }
  } catch {
    // Nothing was kept.
  }
}

/** A draft as it was kept: its dates are text. */
export function readKept<T>(key: string): T | null {
  try {
    return JSON.parse(sessionStorage.getItem(key)!) as T | null
  } catch {
    return null
  }
}

export function readDraft(key: string): MeetingDraft | null {
  const kept = readKept<MeetingDraft>(key)
  if (!kept?.base) return kept
  const { values, base } = kept
  const [startsAt, updatedAt] = [new Date(base.startsAt), new Date(base.updatedAt)]
  return { values, base: { ...base, startsAt, updatedAt } }
}
