import { ORPCError } from '@orpc/client'

/**
 * What an opportunity's dates say about it. Pure, so pages and the server agree. Dates are
 * calendar days as `yyyy-mm-dd`, which sort as text and never drift with a time zone.
 */
export type OpportunityDates = {
  actionDeadline: string | null
  eventStart: string | null
  eventEnd: string | null
}

/** Today's date in UTC, the day every stored date is read in. */
export const todayUtc = () => new Date().toISOString().slice(0, 10)

const datesOf = (o: OpportunityDates) =>
  [o.actionDeadline, o.eventStart, o.eventEnd].filter((d) => d !== null).sort()

export const lastDate = (o: OpportunityDates): string | null => datesOf(o).at(-1) ?? null

/** Whether its last date has gone. One with no dates is never past. */
export function isPast(o: OpportunityDates, today: string): boolean {
  const last = lastDate(o)
  return last !== null && last < today
}

/** The soonest of its dates still to come, today included. */
export function nextDate(o: OpportunityDates, today: string): string | null {
  return datesOf(o).find((d) => d >= today) ?? null
}

/** Soonest first, then those with no date to come. */
export function compareByDate(a: string | null, b: string | null): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  return a < b ? -1 : 1
}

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

/** How near a date must be to count as due soon. */
export const DUE_SOON_DAYS = 30

/** "Today", "Tomorrow" or "12 days left" for one due soon; null for one further off or undated. */
export function dueSoonLabel(next: string | null, today: string): string | null {
  if (next === null) return null
  const days = daysUntil(next, today)
  if (days > DUE_SOON_DAYS) return null
  return days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `${days} days left`
}

/** Whether a fetch failed for any reason but there being no such opportunity. */
export const failedToLoad = (error: unknown) =>
  Boolean(error) && !(error instanceof ORPCError && error.code === 'NOT_FOUND')

/** Whether a chapter or PauseAI Global is doing it or has done it. */
export const isPickedUp = (o: { responses: { status: string }[] }) =>
  o.responses.some((r) => r.status === 'DOING' || r.status === 'DONE')
