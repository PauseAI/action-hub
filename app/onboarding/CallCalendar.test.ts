import { describe, expect, it } from 'vitest'
import { addCallAt } from './CallCalendar'

describe('the time a call added from the calendar starts at', () => {
  const day = new Date('2026-12-08T00:00:00Z')

  it('is the usual time on a day it has not reached', () => {
    expect(addCallAt(day, '14:00', new Date('2026-12-08T09:10:00Z'))).toBe('2026-12-08T14:00')
    expect(addCallAt(day, '14:00', new Date('2026-12-01T20:00:00Z'))).toBe('2026-12-08T14:00')
  })

  it('is the next hour once the usual time has passed', () => {
    expect(addCallAt(day, '14:00', new Date('2026-12-08T15:10:00Z'))).toBe('2026-12-08T16:00')
  })

  it('is left empty when the next hour is on another day', () => {
    expect(addCallAt(day, '14:00', new Date('2026-12-08T23:10:00Z'))).toBe('')
  })
})
