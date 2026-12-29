import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  currentReportQuarter,
  findReportQuarter,
  quarterEnd,
  quarterKey,
  quarterLabel,
  quarterOf,
  reportDeadline,
  reportDueDate,
  reportQuarters,
} from './quarters'

const at = (iso: string) => new Date(iso)
const keys = (now: string) => reportQuarters(at(now)).map(quarterKey)

afterEach(() => vi.unstubAllEnvs())

describe('quarters', () => {
  it('ends and falls due in UTC, across a year end', () => {
    expect(quarterOf(at('2026-12-31T23:59:59Z'))).toEqual({ year: 2026, quarter: 4 })
    expect(quarterOf(at('2027-01-01T00:00:00Z'))).toEqual({ year: 2027, quarter: 1 })
    const q4 = { year: 2026, quarter: 4 }
    expect(quarterEnd(q4)).toEqual(at('2027-01-01T00:00:00Z'))
    expect(reportDueDate(q4)).toEqual(at('2027-01-07T00:00:00Z'))
    expect(reportDeadline(q4)).toEqual(at('2027-01-08T00:00:00Z'))
    expect(quarterLabel(q4)).toBe('Q4 2026 (October to December)')
  })

  it('takes reports in production from the first quarter of 2027', () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    expect(keys('2026-12-27T12:00:00Z')).toEqual(['2027-Q1'])
    expect(quarterKey(currentReportQuarter(at('2026-12-27T12:00:00Z')))).toBe('2027-Q1')
    expect(keys('2027-04-03T12:00:00Z')).toEqual(['2027-Q2', '2027-Q1'])
    expect(findReportQuarter('2026-Q4', at('2027-04-03T12:00:00Z'))).toBeUndefined()
  })

  it('starts earlier anywhere else, and gathers the last quarter to end', () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'action-hub-pr-1')
    expect(keys('2026-12-27T12:00:00Z')).toEqual(['2026-Q4', '2026-Q3'])
    expect(quarterKey(currentReportQuarter(at('2026-12-27T12:00:00Z')))).toBe('2026-Q3')
    expect(quarterKey(currentReportQuarter(at('2027-01-01T00:00:00Z')))).toBe('2026-Q4')
  })

  it('finds a quarter by its key only once it has started', () => {
    const now = at('2027-02-01T00:00:00Z')
    expect(findReportQuarter('2027-Q1', now)).toEqual({ year: 2027, quarter: 1 })
    expect(findReportQuarter('2027-Q2', now)).toBeUndefined()
    expect(findReportQuarter('nonsense', now)).toBeUndefined()
  })
})
