import type { MeetingBase, MeetingValues } from './meetings'

/** What someone had typed into a meeting and not saved, and for an edit, what it started from. */
export type MeetingDraft = { values: MeetingValues; base?: MeetingBase }

/** Each person's own, as someone else may sign in to the same tab. `of` is a meeting or a team. */
const PREFIX = 'meeting-draft:'
export const draftKey = (userId: number, of: string) => `${PREFIX}${userId}:${of}`

/**
 * Unsaved writing outlasts its page, as being signed out or going back takes that away. It is
 * kept in this tab until it is closed. Storage can be full or blocked, so nothing relies on it.
 */
export function keepDraft(key: string, draft: MeetingDraft) {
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

export function readDraft(key: string): MeetingDraft | null {
  try {
    const { values, base } = JSON.parse(sessionStorage.getItem(key)!) as MeetingDraft
    if (!base) return { values }
    const [startsAt, updatedAt] = [new Date(base.startsAt), new Date(base.updatedAt)]
    return { values, base: { ...base, startsAt, updatedAt } }
  } catch {
    return null
  }
}
