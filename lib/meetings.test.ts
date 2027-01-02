import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  addNames,
  meetingInput,
  meetingValues,
  mergeMeeting,
  namesIn,
  nextStart,
  removeName,
  toLocalInput,
} from './meetings'

const base = {
  title: 'General meeting',
  startsAt: '2027-01-05T19:00',
  place: '',
  attendees: 'Ann',
  notes: 'Agenda',
}

describe('mergeMeeting', () => {
  it('takes what only they changed, and keeps what only I changed', () => {
    const mine = { ...base, notes: 'Agenda\nMine' }
    const theirs = { ...base, attendees: 'Ann, Bo' }
    expect(mergeMeeting(base, mine, theirs)).toEqual({
      values: { ...base, notes: 'Agenda\nMine', attendees: 'Ann, Bo' },
      clashes: [],
      base: theirs,
    })
  })

  it('keeps mine where both changed, and says which; the same change twice is no clash', () => {
    const mine = { ...base, notes: 'Mine', title: 'Same' }
    const theirs = { ...base, notes: 'Theirs', title: 'Same' }
    expect(mergeMeeting(base, mine, theirs)).toEqual({
      values: mine,
      clashes: ['notes'],
      base: { ...theirs, notes: 'Agenda' },
    })
  })
})

it('keeps a clash open when they save again without touching that field', () => {
  const mine = { ...base, notes: 'Mine' }
  const first = mergeMeeting(base, mine, { ...base, notes: 'Theirs' })
  const second = mergeMeeting(first.base, first.values, {
    ...base,
    notes: 'Theirs',
    attendees: 'Ann, Bo',
  })
  expect(second.clashes).toEqual(['notes'])
  expect(second.values).toEqual({ ...mine, attendees: 'Ann, Bo' })
})

it('sends an untouched time as it was, to the second and on either side of a clock change', () => {
  const was = new Date('2027-10-31T01:30:15Z')
  const values = { ...base, startsAt: toLocalInput(was) }
  expect(meetingInput(values, was).startsAt).toBe(was)
  expect(meetingInput({ ...values, startsAt: '2027-11-01T09:00' }, was).startsAt).toEqual(
    new Date(2027, 10, 1, 9),
  )
})

it('gives a moment to the form on the local clock, and back', () => {
  const at = new Date(2027, 0, 5, 9, 7)
  expect(toLocalInput(at)).toBe('2027-01-05T09:07')
  expect(new Date(toLocalInput(at))).toEqual(at)
  expect(
    meetingValues({ title: 't', startsAt: at, place: null, attendees: null, notes: '' }),
  ).toEqual({ title: 't', startsAt: '2027-01-05T09:07', place: '', attendees: '', notes: '' })
})

describe('nextStart', () => {
  afterEach(() => vi.unstubAllEnvs())
  const now = new Date('2027-01-02T12:00:00Z')

  it('is now, unless the last meeting is still to come', () => {
    expect(nextStart(undefined, now)).toBe(now)
    expect(nextStart(new Date('2026-12-29T19:00:00Z'), now)).toBe(now)
  })

  it('is the same time a week later, even when the clocks change between', () => {
    vi.stubEnv('TZ', 'Europe/London')
    expect(nextStart(new Date('2027-01-05T19:00:00Z'), now)).toEqual(
      new Date('2027-01-12T19:00:00Z'),
    )
    expect(nextStart(new Date('2027-03-25T19:00:00Z'), now)).toEqual(
      new Date('2027-04-01T18:00:00Z'),
    )
  })
})

describe('who came, as text', () => {
  it('reads one name to a line, and leaves text from before whole', () => {
    expect(namesIn('Ann\nBo\n')).toEqual(['Ann', 'Bo'])
    expect(namesIn('Sam, Alex, and a guest from another group')).toHaveLength(1)
    expect(namesIn('')).toEqual([])
  })

  it('adds names typed with commas, once each, after what is there', () => {
    expect(addNames('', ' Ann , Bo,,ann ')).toBe('Ann\nBo')
    expect(addNames('Sam, Alex\n\nBo', 'bo, Cy')).toBe('Sam, Alex\n\nBo\nCy')
    expect(addNames(' Ann ', ' ')).toBe(' Ann ')
  })

  it('takes one away, and leaves every other line as it was', () => {
    expect(removeName('Ann \n\n Bo, Cy\nAnn ', 1)).toBe('Ann \n\nAnn ')
    expect(removeName('Ann', 0)).toBe('')
  })
})
