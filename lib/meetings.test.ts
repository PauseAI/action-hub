import { describe, expect, it } from 'vitest'
import { meetingValues, mergeMeeting, toLocalInput } from './meetings'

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
    })
  })

  it('keeps mine where both changed, and says which; the same change twice is no clash', () => {
    const mine = { ...base, notes: 'Mine', title: 'Same' }
    const theirs = { ...base, notes: 'Theirs', title: 'Same' }
    expect(mergeMeeting(base, mine, theirs)).toEqual({ values: mine, clashes: ['notes'] })
  })
})

it('gives a moment to the form on the local clock, and back', () => {
  const at = new Date(2027, 0, 5, 9, 7)
  expect(toLocalInput(at)).toBe('2027-01-05T09:07')
  expect(new Date(toLocalInput(at))).toEqual(at)
  expect(
    meetingValues({ title: 't', startsAt: at, place: null, attendees: null, notes: '' }),
  ).toEqual({ title: 't', startsAt: '2027-01-05T09:07', place: '', attendees: '', notes: '' })
})
