import { describe, expect, it } from 'vitest'
import { ORPCError } from '@orpc/client'
import {
  compareByLabel,
  dateLines,
  failedToLoad,
  isCommentMoment,
  isGuideDue,
  isNew,
  isPast,
  isUrgent,
  keyDate,
  labelOf,
  outcomeLine,
  soonLabel,
  type Ruled,
} from './opportunities'

const today = '2027-02-10'
const opportunity = (overrides: Partial<Ruled> = {}): Ruled => ({
  actionDeadline: null,
  eventStart: null,
  eventEnd: null,
  type: 'CONSULTATION',
  importance: 'MEDIUM',
  level: 'COUNTRY',
  allChapters: false,
  countries: [{}],
  ...overrides,
})
const comment = (overrides: Partial<Ruled> = {}) =>
  opportunity({ type: 'MEDIA', level: 'GLOBAL', countries: [], ...overrides })

describe('isCommentMoment', () => {
  it('is a media moment for PauseAI Global alone', () => {
    expect(isCommentMoment(comment())).toBe(true)
    expect(isCommentMoment(comment({ countries: [{}] }))).toBe(false)
    expect(isCommentMoment(comment({ allChapters: true }))).toBe(false)
    expect(isCommentMoment(comment({ level: 'REGIONAL' }))).toBe(false)
    expect(isCommentMoment(comment({ type: 'FUNDING' }))).toBe(false)
  })
})

describe('keyDate', () => {
  it('is the action deadline, or the event without one', () => {
    const event = { eventStart: '2027-03-01', eventEnd: '2027-03-02' }
    expect(keyDate(opportunity({ actionDeadline: '2027-02-12', ...event }), today)).toBe(
      '2027-02-12',
    )
    expect(keyDate(opportunity(event), today)).toBe('2027-03-01')
    expect(keyDate(opportunity(), today)).toBeNull()
  })

  it('moves to the event once a comment moment’s pitch date has gone', () => {
    const dates = { actionDeadline: '2027-02-09', eventStart: '2027-02-20' }
    expect(keyDate(comment(dates), today)).toBe('2027-02-20')
    expect(keyDate(comment(dates), '2027-02-09')).toBe('2027-02-09')
    expect(keyDate(opportunity(dates), today)).toBe('2027-02-09')
  })
})

describe('isPast', () => {
  it('is the day after the deadline, though the event is still ahead', () => {
    const dates = { actionDeadline: '2027-02-10', eventStart: '2027-03-01' }
    expect(isPast(opportunity(dates), today)).toBe(false)
    expect(isPast(opportunity(dates), '2027-02-11')).toBe(true)
    // A later way in brings it back.
    expect(isPast(opportunity({ ...dates, actionDeadline: '2027-02-20' }), '2027-02-11')).toBe(
      false,
    )
  })

  it('is the day after the event ends, without a deadline or for a comment moment', () => {
    const event = { eventStart: '2027-02-08', eventEnd: '2027-02-10' }
    for (const o of [opportunity(event), comment({ ...event, actionDeadline: '2027-02-01' })]) {
      expect(isPast(o, today)).toBe(false)
      expect(isPast(o, '2027-02-11')).toBe(true)
    }
    expect(isPast(opportunity({ eventStart: '2027-02-09' }), today)).toBe(true)
  })

  it('is never true with no dates', () => {
    expect(isPast(opportunity(), today)).toBe(false)
  })
})

describe('isUrgent and labelOf', () => {
  const urgent = { actionDeadline: '2027-03-10' }

  it('is within 28 days of the key date, or while the event is on', () => {
    expect(isUrgent(opportunity(urgent), today)).toBe(true)
    expect(isUrgent(opportunity({ actionDeadline: '2027-03-11' }), today)).toBe(false)
    expect(isUrgent(opportunity(), today)).toBe(false)
    const underWay = { eventStart: '2027-02-01', eventEnd: '2027-06-01' }
    expect(isUrgent(opportunity(underWay), today)).toBe(true)
    expect(isUrgent(opportunity({ ...underWay, actionDeadline: '2027-05-01' }), today)).toBe(true)
    expect(isUrgent(opportunity({ ...underWay, actionDeadline: '2027-02-09' }), today)).toBe(false)
  })

  it('labels 1 to 4, counting only High as important', () => {
    const label = (overrides: Partial<Ruled>) => labelOf(opportunity(overrides), today)
    expect(label({ importance: 'HIGH', ...urgent })).toBe(1)
    expect(label({ importance: 'HIGH' })).toBe(2)
    expect(label({ importance: 'MEDIUM', ...urgent })).toBe(3)
    expect(label({ importance: 'LOW' })).toBe(4)
  })
})

describe('compareByLabel', () => {
  it('sorts by label, then key date, then those with no date', () => {
    const o = (label: 1 | 2 | 3 | 4, key: string | null) => ({ label, keyDate: key })
    const sorted = [o(2, null), o(3, '2027-02-11'), o(2, '2027-04-01'), o(1, '2027-02-20')]
    expect(sorted.sort(compareByLabel)).toEqual([
      o(1, '2027-02-20'),
      o(2, '2027-04-01'),
      o(2, null),
      o(3, '2027-02-11'),
    ])
  })
})

describe('isNew', () => {
  it('is for the 7 days after it was confirmed', () => {
    const now = new Date('2027-02-10T12:00:00Z')
    expect(isNew(new Date('2027-02-03T12:00:01Z'), now)).toBe(true)
    expect(isNew(new Date('2027-02-03T11:59:59Z'), now)).toBe(false)
    expect(isNew(null, now)).toBe(false)
  })
})

describe('isGuideDue', () => {
  it('is for an urgent one with no guide, unless it needs none', () => {
    const o = { ...opportunity({ actionDeadline: '2027-02-20' }), noGuideNeeded: false }
    expect(isGuideDue({ ...o, hasGuide: false }, today)).toBe(true)
    expect(isGuideDue({ ...o, hasGuide: true }, today)).toBe(false)
    expect(isGuideDue({ ...o, hasGuide: false, noGuideNeeded: true }, today)).toBe(false)
    expect(isGuideDue({ ...o, hasGuide: false, actionDeadline: '2027-06-01' }, today)).toBe(false)
  })
})

describe('soonLabel', () => {
  it('counts the days to an urgent key date, or says the event is on', () => {
    const label = (overrides: Partial<Ruled>) => soonLabel(opportunity(overrides), today)
    expect(label({ actionDeadline: '2027-02-10' })).toBe('Today')
    expect(label({ actionDeadline: '2027-02-11' })).toBe('Tomorrow')
    expect(label({ actionDeadline: '2027-03-10' })).toBe('28 days left')
    expect(label({ eventStart: '2027-02-09', eventEnd: '2027-02-12' })).toBe('On now')
    expect(label({ actionDeadline: '2027-06-01' })).toBeNull()
    // The deadline is what runs out, though the event has begun.
    const underWay = { eventStart: '2027-02-01', eventEnd: '2027-06-01' }
    expect(label({ ...underWay, actionDeadline: '2027-02-11' })).toBe('Tomorrow')
    expect(label({ ...underWay, actionDeadline: '2027-05-01' })).toBe('On now')
  })
})

describe('outcomeLine', () => {
  const answer = (chapterName: string, status: string) => ({ chapterName, status })
  it('says who did it, who was still on it, or that nobody was', () => {
    expect(outcomeLine([answer('Ireland', 'DONE'), answer('France', 'DOING')])).toBe(
      'Done by Ireland',
    )
    expect(outcomeLine([answer('France', 'DOING'), answer('Spain', 'DOING_REGIONAL')])).toBe(
      'Not marked as done by France, Spain',
    )
    expect(outcomeLine([answer('France', 'NOT_FOR_US')])).toBe('Nobody took this on')
  })
})

describe('dateLines', () => {
  it('reads out the deadline and the event, or that there is no date yet', () => {
    const event = { eventStart: '2027-03-01', eventEnd: '2027-03-02' }
    expect(dateLines(opportunity({ actionDeadline: '2027-02-12', ...event }))).toEqual([
      'Act by 12 Feb 2027',
      'Happens 1 Mar 2027 to 2 Mar 2027',
    ])
    expect(dateLines(opportunity({ ...event, eventEnd: event.eventStart }))).toEqual([
      'Happens 1 Mar 2027',
    ])
    expect(dateLines(opportunity())).toEqual(['Date to be confirmed'])
  })
})

describe('failedToLoad', () => {
  it('sets a failure apart from there being no such opportunity', () => {
    expect(failedToLoad(null)).toBe(false)
    expect(failedToLoad(new ORPCError('NOT_FOUND'))).toBe(false)
    expect(failedToLoad(new ORPCError('INTERNAL_SERVER_ERROR'))).toBe(true)
    expect(failedToLoad(new TypeError('Failed to fetch'))).toBe(true)
  })
})
