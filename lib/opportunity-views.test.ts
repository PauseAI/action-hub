import { describe, expect, it } from 'vitest'
import type { Findable } from './opportunity-filters'
import { groupOpportunities, type Grouping } from './opportunity-views'

const TODAY = '2027-01-15'
const KENYA = { code: 'KE', name: 'Kenya', region: 'AFRICA' } as const
const FRANCE = { code: 'FR', name: 'France', region: 'EUROPE' } as const
const NOWHERE = { code: 'XX', name: 'Unplaced', region: null } as const

const made = (title: string, overrides: Partial<Findable> = {}): Findable => ({
  title,
  summary: 'Made up',
  suggestedAction: null,
  type: 'CONSULTATION',
  importance: 'MEDIUM',
  level: 'COUNTRY',
  allChapters: false,
  countries: [KENYA],
  actionDeadline: null,
  eventStart: null,
  eventEnd: null,
  keyDate: null,
  past: false,
  urgent: false,
  label: 4,
  accessPoints: [],
  hasGuide: false,
  noGuideNeeded: false,
  sharedDraftUrl: null,
  createdAt: new Date('2026-12-01'),
  responses: [],
  ...overrides,
})
const groups = (all: Findable[], by: Grouping) =>
  groupOpportunities(all, by, TODAY).map((g) => [g.title, g.opportunities.map((o) => o.title)])

describe('grouping opportunities', () => {
  it('goes by urgency and importance, leaving out what is empty', () => {
    expect(groups([made('D'), made('A', { label: 1 }), made('E')], 'label')).toEqual([
      ['Urgent and important', ['A']],
      ['Neither urgent nor important', ['D', 'E']],
    ])
  })

  it('goes by region, listing one under each region it names', () => {
    const all = [
      made('Kenyan'),
      made('Both', { countries: [FRANCE, KENYA] }),
      made('Everyone', { countries: [], allChapters: true }),
      made('UN', { countries: [], level: 'GLOBAL' }),
      made('Unplaced', { countries: [NOWHERE] }),
    ]
    expect(groups(all, 'region')).toEqual([
      ['All chapters', ['Everyone']],
      ['Africa', ['Kenyan', 'Both']],
      ['Europe', ['Both']],
      ['No region', ['UN', 'Unplaced']],
    ])
  })

  it('goes by the month of the event, for six months from this one', () => {
    const on = (title: string, eventStart: string, eventEnd: string | null = null) =>
      made(title, { eventStart, eventEnd })
    const all = [
      on('June', '2027-06-30'),
      on('July', '2027-07-01'),
      on('Soon', '2027-01-31'),
      on('Under way', '2026-12-20', '2027-01-20'),
      on('Over', '2026-12-01'),
      on('Just over', '2027-01-10'),
      made('No event', { actionDeadline: '2027-02-01' }),
    ]
    expect(groups(all, 'month')).toEqual([
      ['January 2027', ['Under way', 'Soon']],
      ['June 2027', ['June']],
      ['Later', ['July']],
      ['Event over', ['Just over', 'Over']],
      ['No event date', ['No event']],
    ])
    // An order someone chose is kept.
    const [january] = groupOpportunities(all, 'month', TODAY, { keepOrder: true })
    expect(january.opportunities.map((o) => o.title)).toEqual(['Soon', 'Under way'])
  })

  it('goes by what came of them', () => {
    const by = (...statuses: string[]) => ({
      responses: statuses.map((status) => ({ status, link: null })),
    })
    const all = [
      made('Declined', { ...by('NOT_FOR_US'), past: true }),
      made('Done', by('DOING', 'DONE')),
      made('Doing', by('DOING_REGIONAL')),
      made('Silent', { past: true }),
      made('Open'),
    ]
    expect(groups(all, 'outcome')).toEqual([
      ['Done', ['Done']],
      ['Taken on, not marked as done', ['Doing']],
      ['Nobody took it on', ['Declined', 'Silent']],
      ['Still open, with nobody on it', ['Open']],
    ])
  })
})
