import { describe, expect, it } from 'vitest'
import { concernsCountry } from './opportunities'
import {
  findOpportunities,
  readFilters,
  sortOpportunities,
  type Findable,
  type Filters,
} from './opportunity-filters'

const TODAY = '2027-01-01'
const KENYA = { code: 'KE', name: 'Kenya', region: 'AFRICA' } as const
const FRANCE = { code: 'FR', name: 'France', region: 'EUROPE' } as const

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
const titles = (found: { title: string }[]) => found.map((o) => o.title)
const find = (all: Findable[], filters: Filters, search = '') =>
  titles(findOpportunities(all, { search, filters }, TODAY))

describe('finding opportunities', () => {
  it('searches the title, summary, next step and countries for every word', () => {
    const all = [
      made('AI strategy'),
      made('B', { summary: 'A strategy for élections' }),
      made('C', { suggestedAction: 'Write to the ministry', countries: [FRANCE] }),
    ]
    expect(find(all, {}, 'strategy')).toEqual(['AI strategy', 'B'])
    expect(find(all, {}, ' ELECTIONS  strategy ')).toEqual(['B'])
    expect(find(all, {}, 'ministry france')).toEqual(['C'])
    expect(find(all, {}, 'ministry kenya')).toEqual([])
    expect(find(all, {}, '  ')).toHaveLength(3)
  })

  it('finds what a country or region can act on, whoever else it is for', () => {
    const all = [
      made('Kenyan'),
      made('French', { countries: [FRANCE] }),
      made('Both', { countries: [FRANCE, KENYA], level: 'REGIONAL' }),
      made('Everyone', { countries: [], allChapters: true }),
      made('UN', { countries: [], level: 'GLOBAL' }),
      made('News', { countries: [], level: 'GLOBAL', type: 'MEDIA' }),
    ]
    expect(find(all, { where: 'KE' })).toEqual(['Kenyan', 'Both', 'Everyone', 'UN'])
    expect(find(all, { where: 'EUROPE' })).toEqual(['French', 'Both', 'Everyone', 'UN'])
    expect(concernsCountry(all[5], 'KE')).toBe(false)
  })

  it('filters by type, importance, urgency and way in, together', () => {
    const all = [
      made('A', { type: 'ELECTION', importance: 'HIGH', urgent: true, accessPoints: ['UN'] }),
      made('B', { type: 'ELECTION', importance: 'HIGH', accessPoints: ['UN', 'EU'] }),
      made('C', { importance: 'HIGH', urgent: true }),
    ]
    expect(find(all, { type: 'ELECTION' })).toEqual(['A', 'B'])
    expect(find(all, { importance: 'HIGH', urgency: 'urgent' })).toEqual(['A', 'C'])
    expect(find(all, { urgency: 'later' })).toEqual(['B'])
    expect(find(all, { way: 'UN' })).toEqual(['A', 'B'])
    expect(find(all, { way: 'EU', urgency: 'urgent' })).toEqual([])
  })

  it('goes by the deadline or the event, whichever falls in the time asked for', () => {
    const all = [
      made('Day 30', { actionDeadline: '2027-01-31' }),
      made('Day 31', { actionDeadline: '2027-02-01' }),
      made('Event first', { actionDeadline: '2027-09-01', eventStart: '2027-01-10' }),
      made('Under way', { eventStart: '2026-12-20', eventEnd: '2027-01-05' }),
      made('Event over', {
        actionDeadline: '2027-09-01',
        eventStart: '2026-12-20',
        eventEnd: '2026-12-21',
      }),
      made('Day 90', { eventStart: '2027-04-01' }),
      made('Day 91', { eventStart: '2027-04-02' }),
      made('None'),
    ]
    expect(find(all, { when: 'month' })).toEqual(['Day 30', 'Event first', 'Under way'])
    expect(find(all, { when: 'quarter' })).toEqual([
      'Day 30',
      'Day 31',
      'Event first',
      'Under way',
      'Day 90',
    ])
    expect(find(all, { when: 'later' })).toEqual(['Event over', 'Day 91'])
    expect(find(all, { when: 'none' })).toEqual(['None'])
  })

  it('goes by the event once the deadline to pitch has gone', () => {
    const moment = made('News', {
      type: 'MEDIA',
      level: 'GLOBAL',
      countries: [],
      actionDeadline: '2026-12-20',
      eventStart: '2027-06-01',
    })
    expect(find([moment], { when: 'month' })).toEqual([])
    expect(find([moment], { when: 'later' })).toEqual(['News'])
  })

  it('filters by who is on it and by guide', () => {
    const by = (...statuses: string[]) => ({
      responses: statuses.map((status) => ({ status, link: null })),
    })
    const all = [
      made('Free', { noGuideNeeded: true }),
      made('Declined', by('NOT_FOR_US')),
      made('Doing', { ...by('NOT_FOR_US', 'DOING_REGIONAL'), hasGuide: true }),
      made('Done', { ...by('DONE'), hasGuide: true, noGuideNeeded: true }),
    ]
    expect(find(all, { who: 'nobody' })).toEqual(['Free', 'Declined'])
    expect(find(all, { who: 'doing' })).toEqual(['Doing'])
    expect(find(all, { who: 'done' })).toEqual(['Done'])
    expect(find(all, { guide: 'has' })).toEqual(['Doing', 'Done'])
    expect(find(all, { guide: 'needs' })).toEqual(['Declined'])
  })

  it('finds what chapters could be nudged about, what is regional, and what there is to share', () => {
    const sent = { responses: [{ status: 'DONE', link: 'https://example.org' }] }
    const all = [
      made('High', { importance: 'HIGH' }),
      made('Urgent', { urgent: true, sharedDraftUrl: 'https://example.org' }),
      made('Global', { urgent: true, level: 'GLOBAL' }),
      made('Quiet', { level: 'REGIONAL' }),
      made('Taken', { importance: 'HIGH', level: 'COUNTRY_AND_REGIONAL', ...sent }),
    ]
    expect(find(all, { who: 'nudge' })).toEqual(['High', 'Urgent'])
    expect(find(all, { level: 'regional' })).toEqual(['Quiet', 'Taken'])
    expect(find(all, { level: 'country' })).toEqual(['High', 'Urgent', 'Taken'])
    expect(find(all, { level: 'global' })).toEqual(['Global'])
    expect(find(all, { material: 'yes' })).toEqual(['Urgent', 'Taken'])
  })

  it('never takes one whose dates have gone for one with no date', () => {
    const gone = made('Gone', { actionDeadline: '2026-12-01', past: true })
    for (const when of ['none', 'month', 'later']) expect(find([gone], { when })).toEqual([])
    expect(find([gone], { urgency: 'later' })).toEqual([])
  })

  it('puts past ones last in its own order', () => {
    const all = [made('Past', { past: true, label: 2 }), made('Open')]
    expect(titles(sortOpportunities(all, ''))).toEqual(['Open', 'Past'])
    const dated = [made('Past', { past: true, keyDate: '2026-01-01' }), made('Open')]
    expect(titles(sortOpportunities(dated, 'date'))).toEqual(['Open', 'Past'])
  })

  it('sorts by label, next date or newest', () => {
    const all = [
      made('Old', { label: 4, keyDate: '2027-02-01', createdAt: new Date('2026-01-01') }),
      made('No date', { label: 2 }),
      made('Urgent', { label: 1, keyDate: '2027-03-01', createdAt: new Date('2026-12-30') }),
    ]
    expect(titles(sortOpportunities(all, ''))).toEqual(['Urgent', 'No date', 'Old'])
    expect(titles(sortOpportunities(all, 'date'))).toEqual(['Old', 'Urgent', 'No date'])
    expect(titles(sortOpportunities(all, 'newest'))).toEqual(['Urgent', 'No date', 'Old'])
  })
})

describe('reading filters from an address', () => {
  const read = (query: string, past = false, manages = true) =>
    readFilters(new URLSearchParams(query), { past, manages })

  it('keeps what it knows and drops the rest', () => {
    expect(read('type=ELECTION&who=nobody&where=KE&q=x')).toEqual({
      type: 'ELECTION',
      who: 'nobody',
      where: 'KE',
    })
    expect(read('type=PARTY&when=&way=toString')).toEqual({})
  })

  it('drops what is not offered: time and urgency for past ones, guides to chapters', () => {
    expect(read('when=month&urgency=urgent&guide=has&who=done', true)).toEqual({
      guide: 'has',
      who: 'done',
    })
    expect(read('guide=has', false, false)).toEqual({})
  })
})
