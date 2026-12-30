import { describe, expect, it } from 'vitest'
import { compareByDate, isPast, nextDate, type OpportunityDates } from './opportunities'

const today = '2027-02-10'
const dates = (overrides: Partial<OpportunityDates>): OpportunityDates => ({
  actionDeadline: null,
  eventStart: null,
  eventEnd: null,
  ...overrides,
})

describe('isPast', () => {
  it('is false on the last day and true the day after', () => {
    expect(isPast(dates({ actionDeadline: '2027-02-10' }), today)).toBe(false)
    expect(isPast(dates({ actionDeadline: '2027-02-09' }), today)).toBe(true)
  })

  it('waits for the event to finish, even once the deadline has gone', () => {
    const event = { actionDeadline: '2027-02-01', eventStart: '2027-02-08' }
    expect(isPast(dates({ ...event, eventEnd: '2027-02-10' }), today)).toBe(false)
    expect(isPast(dates({ ...event, eventEnd: '2027-02-09' }), today)).toBe(true)
    expect(isPast(dates(event), today)).toBe(true)
  })

  it('is never true with no dates', () => {
    expect(isPast(dates({}), today)).toBe(false)
  })
})

describe('nextDate', () => {
  it('is the deadline, then the event, then the end of an event under way', () => {
    const all = { actionDeadline: '2027-02-12', eventStart: '2027-03-01', eventEnd: '2027-03-02' }
    expect(nextDate(dates(all), today)).toBe('2027-02-12')
    expect(nextDate(dates(all), '2027-02-13')).toBe('2027-03-01')
    expect(nextDate(dates(all), '2027-03-02')).toBe('2027-03-02')
    expect(nextDate(dates(all), '2027-03-03')).toBeNull()
  })
})

describe('compareByDate', () => {
  it('puts the soonest first and those with no date to come last', () => {
    const sorted = [null, '2027-03-01', '2027-02-12', null].sort(compareByDate)
    expect(sorted).toEqual(['2027-02-12', '2027-03-01', null, null])
  })
})
