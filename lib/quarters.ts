import { env } from './env'

/**
 * Calendar quarters, as chapter reports are filed by. All in UTC, so a deadline is the same
 * moment for every chapter.
 */
export type Quarter = { year: number; quarter: number }

/** How long after its quarter ends a report is due. */
export const REPORT_DUE_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000

/** A count of quarters, to step through and compare them by. */
const ordinal = (q: Quarter) => q.year * 4 + q.quarter - 1
const fromOrdinal = (n: number): Quarter => ({ year: Math.floor(n / 4), quarter: (n % 4) + 1 })

/**
 * The first quarter chapters report on here. Anywhere but production starts earlier, so that a
 * preview has a quarter whose deadline has passed.
 */
export function firstReportQuarter(): Quarter {
  return env.RAILWAY_ENVIRONMENT_NAME === 'production'
    ? { year: 2027, quarter: 1 }
    : { year: 2026, quarter: 3 }
}

export const quarterOf = (date: Date): Quarter => ({
  year: date.getUTCFullYear(),
  quarter: Math.floor(date.getUTCMonth() / 3) + 1,
})

/** The moment the quarter is over: midnight UTC as the next one starts. */
export const quarterEnd = ({ year, quarter }: Quarter) => new Date(Date.UTC(year, quarter * 3, 1))

/** The moment a report becomes late: the end of the last day it is due. */
export const reportDeadline = (q: Quarter) =>
  new Date(quarterEnd(q).getTime() + REPORT_DUE_DAYS * DAY_MS)

/** The last day the report is due, for showing. */
export const reportDueDate = (q: Quarter) => new Date(reportDeadline(q).getTime() - DAY_MS)

/** "2027-Q1", as in a report's address. */
export const quarterKey = ({ year, quarter }: Quarter) => `${year}-Q${quarter}`

/** "Q1 2027 (January to March)". */
export function quarterLabel({ year, quarter }: Quarter): string {
  const months = ['January to March', 'April to June', 'July to September', 'October to December']
  return `Q${quarter} ${year} (${months[quarter - 1]})`
}

/** Every quarter a report can be filed for, newest first: the first one to the one in progress. */
export function reportQuarters(now: Date): Quarter[] {
  const first = ordinal(firstReportQuarter())
  const last = Math.max(first, ordinal(quarterOf(now)))
  return Array.from({ length: last - first + 1 }, (_, i) => fromOrdinal(last - i))
}

/** The quarter `key` names, if a report can be filed for it. */
export const findReportQuarter = (key: string, now: Date): Quarter | undefined =>
  reportQuarters(now).find((q) => quarterKey(q) === key)

/** The quarter whose reports are being gathered: the last to end, or the first of all. */
export function currentReportQuarter(now: Date): Quarter {
  const quarters = reportQuarters(now)
  return quarters.find((q) => quarterEnd(q) <= now) ?? quarters[quarters.length - 1]
}
