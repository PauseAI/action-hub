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
