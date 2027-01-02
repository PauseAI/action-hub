// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { draftKey, dropAllDrafts, dropDraft, keepDraft, readDraft } from './meeting-draft'

const values = { title: 't', startsAt: '2027-01-05T19:00', place: '', attendees: '', notes: 'n' }
const key = draftKey(1, '7')

afterEach(() => {
  vi.restoreAllMocks()
  sessionStorage.clear()
})

it('keeps a draft with its dates, for the person who wrote it', () => {
  const draft = { values, base: { values, startsAt: new Date(1), updatedAt: new Date(2) } }
  keepDraft(key, draft)
  expect(readDraft(key)).toEqual(draft)
  expect(readDraft(draftKey(2, '7'))).toBeNull()
  keepDraft(key, { values })
  expect(readDraft(key)).toEqual({ values })
  dropDraft(key)
  expect(readDraft(key)).toBeNull()
})

it('drops every draft, and nothing else, when someone logs out', () => {
  sessionStorage.setItem('other', 'kept')
  keepDraft(key, { values })
  keepDraft(draftKey(2, 'team-3'), { values })
  dropAllDrafts()
  expect(Object.keys(sessionStorage)).toEqual(['other'])
})

it('does without when storage is blocked', () => {
  const blocked = () => {
    throw new Error('blocked')
  }
  for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
    vi.spyOn(Storage.prototype, method).mockImplementation(blocked)
  }
  keepDraft(key, { values })
  dropDraft(key)
  dropAllDrafts()
  expect(readDraft(key)).toBeNull()
})
