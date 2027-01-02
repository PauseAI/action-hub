import { ORPCError } from '@orpc/client'
import type {
  OpportunityImportance,
  OpportunityLevel,
  OpportunityType,
} from '@/generated/prisma/enums'

/**
 * The rules that say what an opportunity is worth now. Pure, so pages and the server agree. Dates
 * are calendar days as `yyyy-mm-dd`, which sort as text and never drift with a time zone.
 */
export type OpportunityDates = {
  actionDeadline: string | null
  eventStart: string | null
  eventEnd: string | null
}

/** What the rules read. */
export type Ruled = OpportunityDates & {
  type: OpportunityType
  importance: OpportunityImportance
  level: OpportunityLevel
  allChapters: boolean
  countries: readonly object[]
}

/** Today's date in UTC, the day every stored date is read in. */
export const todayUtc = () => new Date().toISOString().slice(0, 10)

/** Something in the news for PauseAI Global to comment on: no chapter's, and hidden from them. */
export const isCommentMoment = (
  o: Pick<Ruled, 'type' | 'level' | 'allChapters' | 'countries'>,
): boolean =>
  o.type === 'MEDIA' && o.level === 'GLOBAL' && !o.allChapters && o.countries.length === 0

/**
 * Whether a chapter in a country could act on it: one that names it, is for every chapter, or
 * names no country and so is open to all.
 */
export const concernsCountry = (
  o: Pick<Ruled, 'type' | 'level' | 'allChapters'> & { countries: readonly { code: string }[] },
  code: string,
): boolean =>
  !isCommentMoment(o) &&
  (o.allChapters || o.countries.length === 0 || o.countries.some((c) => c.code === code))

/** Who it is for, as names to read. */
export const placesOf = (o: {
  allChapters: boolean
  countries: readonly { name: string }[]
}): string[] => {
  const places = [...(o.allChapters ? ['All chapters'] : []), ...o.countries.map((c) => c.name)]
  return places.length > 0 ? places : ['PauseAI Global']
}

/** "Ghana, Kenya and 3 more": names where there is little room. */
export const shortList = (names: string[]) =>
  names.length > 3
    ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`
    : names.join(', ')

/** Whether only the event still counts: a comment can be made once the pitch date has gone. */
const pitchGone = (o: Ruled, today: string) =>
  isCommentMoment(o) &&
  o.actionDeadline !== null &&
  o.actionDeadline < today &&
  o.eventStart !== null

/** The date to act by: the action deadline, or the event when there is none. */
export const keyDate = (o: Ruled, today: string): string | null =>
  pitchGone(o, today) ? o.eventStart : (o.actionDeadline ?? o.eventStart)

/** The last day it can be acted on. */
export const lastDay = (o: Ruled, today: string): string | null => {
  const eventEnds = o.eventEnd ?? o.eventStart
  return pitchGone(o, today) ? eventEnds : (o.actionDeadline ?? eventEnds)
}

/**
 * Whether it is too late to act: the day after its deadline, even with the event still ahead, or
 * after the event when it has no deadline. A later deadline brings it back; no date is never past.
 */
export function isPast(o: Ruled, today: string): boolean {
  const last = lastDay(o, today)
  return last !== null && last < today
}

const isUnderWay = (o: Ruled, today: string) =>
  o.eventStart !== null && o.eventStart <= today && (o.eventEnd ?? o.eventStart) >= today

const MS_PER_DAY = 24 * 60 * 60 * 1000

/** Whole days from `today` to `day`. */
export const daysUntil = (day: string, today: string) =>
  Math.round((Date.parse(day) - Date.parse(today)) / MS_PER_DAY)

/** "12 Feb 2027": the calendar day itself, in whatever time zone it is read. */
export const formatDay = (day: string) =>
  new Date(day).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })

/** The dates as lines to read, or that there are none yet. */
export function dateLines(o: OpportunityDates): string[] {
  const lines = []
  if (o.actionDeadline) lines.push(`Act by ${formatDay(o.actionDeadline)}`)
  if (o.eventStart) {
    const end = o.eventEnd && o.eventEnd !== o.eventStart ? ` to ${formatDay(o.eventEnd)}` : ''
    lines.push(`Happens ${formatDay(o.eventStart)}${end}`)
  }
  return lines.length > 0 ? lines : ['Date to be confirmed']
}

/** How near its key date must be for an opportunity to be urgent. */
export const URGENT_DAYS = 28

export function isUrgent(o: Ruled, today: string): boolean {
  if (isPast(o, today)) return false
  const key = keyDate(o, today)
  return isUnderWay(o, today) || (key !== null && daysUntil(key, today) <= URGENT_DAYS)
}

/** 1: urgent and important; 2: important; 3: urgent; 4: neither. Important means High. */
export type OpportunityLabel = 1 | 2 | 3 | 4

export function labelOf(o: Ruled, today: string): OpportunityLabel {
  const urgent = isUrgent(o, today)
  if (o.importance === 'HIGH') return urgent ? 1 : 2
  return urgent ? 3 : 4
}

/** Soonest first, then those with no date. */
export function compareByDate(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}

type Labelled = { label: OpportunityLabel; keyDate: string | null }

/** The order of every list: by label, then key date, then those with no date. */
export const compareByLabel = (a: Labelled, b: Labelled): number =>
  a.label - b.label || compareByDate(a.keyDate, b.keyDate)

/** Whether it was confirmed in the last 7 days. */
export const isNew = (confirmedAt: Date | null, now: Date): boolean =>
  confirmedAt !== null && now.getTime() - confirmedAt.getTime() < 7 * MS_PER_DAY

/** Whether someone should write its guide by now. */
export const isGuideDue = (
  o: Ruled & { hasGuide: boolean; noGuideNeeded: boolean },
  today: string,
): boolean => !o.hasGuide && !o.noGuideNeeded && isUrgent(o, today)

/** "Today", "Tomorrow", "12 days left" or "On now" for an urgent one; null for any other. */
export function soonLabel(o: Ruled, today: string): string | null {
  if (!isUrgent(o, today)) return null
  const days = daysUntil(keyDate(o, today)!, today)
  // An event under way counts as now unless a deadline is about to close it.
  const deadlineNear = o.actionDeadline !== null && days >= 0 && days <= URGENT_DAYS
  if (isUnderWay(o, today) && !deadlineNear) return 'On now'
  return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${days} days left`
}

/** Whether a fetch failed for any reason but there being no such opportunity. */
export const failedToLoad = (error: unknown) =>
  Boolean(error) && !(error instanceof ORPCError && error.code === 'NOT_FOUND')

/** The answers of a chapter, or PauseAI Global, that is on it. */
export const DOING_STATUSES: readonly string[] = ['DOING', 'DOING_REGIONAL']

/** Whether a chapter or PauseAI Global is doing it or has done it. */
export const isPickedUp = (o: { responses: { status: string }[] }) =>
  o.responses.some((r) => r.status === 'DONE' || DOING_STATUSES.includes(r.status))

/** What came of a finished opportunity, going by the answers to it. */
export function outcomeLine(responses: { chapterName: string; status: string }[]): string {
  const names = (statuses: readonly string[]) =>
    responses.filter((r) => statuses.includes(r.status)).map((r) => r.chapterName)
  const done = names(['DONE'])
  const doing = names(DOING_STATUSES)
  if (done.length > 0) return `Done by ${done.join(', ')}`
  if (doing.length > 0) return `Not marked as done by ${doing.join(', ')}`
  return 'Nobody took this on'
}

type Listed = Ruled & {
  past: boolean
  keyDate: string | null
  hasGuide: boolean
  noGuideNeeded: boolean
  confirmedAt: Date | null
  outcomeNote: string | null
  responses: { status: string }[]
}

/** What someone, or a scan, should look at among every opportunity, finished ones included. */
export function needsWork<T extends Listed>(all: T[], today: string) {
  const confirmed = all.filter((o) => o.confirmedAt !== null)
  const open = confirmed.filter((o) => !o.past)
  const past = confirmed.filter((o) => o.past)
  /** Whether its event is still to come or under way. */
  const eventAhead = (o: T) => (o.eventEnd ?? o.eventStart ?? '') >= today
  return {
    guidesDue: open.filter((o) => isGuideDue(o, today)),
    noDate: open.filter((o) => o.keyDate === null),
    missedDeadlines: past.filter((o) => eventAhead(o) && !isPickedUp(o)),
    suggestions: all.filter((o) => o.confirmedAt === null),
    finishedUnanswered: past.filter(
      (o) => !eventAhead(o) && o.responses.length === 0 && !o.outcomeNote,
    ),
  }
}
