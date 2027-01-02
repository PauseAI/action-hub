import { describe, expect, it } from 'vitest'
import { mondayOf, writeGlobalEmail, writeLeadsEmail, type EmailEntry } from './opportunity-emails'

const TODAY = '2027-01-11'
const APP = 'https://hub.example.org'
const country = (name: string, region: EmailEntry['countries'][number]['region']) => ({
  code: name,
  name,
  region,
})
const KENYA = country('Kenya', 'AFRICA')
const FRANCE = country('France', 'EUROPE')

let id = 0
const made = (title: string, overrides: Partial<EmailEntry> = {}): EmailEntry => ({
  id: ++id,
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
  commentMoment: false,
  isNew: false,
  accessPoints: [],
  hasGuide: false,
  noGuideNeeded: false,
  sharedDraftUrl: null,
  createdAt: new Date('2026-12-01'),
  responses: [],
  ...overrides,
})
const due = (day: string) => ({ actionDeadline: day, keyDate: day })
const now = (title: string, day: string, overrides: Partial<EmailEntry> = {}) =>
  made(title, { importance: 'HIGH', urgent: true, label: 1, ...due(day), ...overrides })
const answer = (chapterName: string, status: EmailEntry['responses'][number]['status']) => ({
  chapterId: chapterName === 'PauseAI Global' ? null : 1,
  chapterName,
  status,
  link: null,
})
/** The text from one heading to the next. */
const section = (body: string, title: string) =>
  body.split(`## ${title}\n`)[1]?.split('\n## ')[0] ?? ''
const order = (text: string, titles: string[]) =>
  titles.filter((t) => text.includes(t)).toSorted((a, b) => text.indexOf(a) - text.indexOf(b))

it('finds the Monday of a week', () => {
  expect(['2027-01-11', '2027-01-13', '2027-01-17'].map(mondayOf)).toEqual(
    Array(3).fill('2027-01-11'),
  )
  expect(mondayOf('2027-01-10')).toBe('2027-01-04')
})

describe("the leads' email", () => {
  const write = (entries: EmailEntry[]) => writeLeadsEmail(entries, TODAY, APP)

  it('puts at most six urgent and important ones first, soonest first, with what a lead needs', () => {
    const entries = [8, 7, 6, 5, 4, 3, 2].map((n) => now(`Act ${n}`, `2027-01-1${n}`))
    Object.assign(entries[6], {
      suggestedAction: 'Send two\npages',
      hasGuide: true,
      responses: [answer('Kenya', 'DOING'), answer('France', 'NOT_FOR_US')],
    })
    const { subject, body, discordText } = write(entries)
    expect(subject).toBe('Opportunities this week: 7 to act on now')
    const act = section(body, 'Act now')
    expect(
      order(
        act,
        entries.map((e) => e.title),
      ),
    ).toEqual(['Act 2', 'Act 3', 'Act 4', 'Act 5', 'Act 6', 'Act 7'])
    expect(act).toContain(`### [Act 2](${APP}/opportunities/${entries[6].id})`)
    expect(act).toContain('**When:** Act by 12 Jan 2027\n')
    expect(act).toContain('**What to do:** Send two pages')
    expect(act).toContain('**Guide:** yes')
    expect(act).toContain("**Who's on it:** Kenya")
    expect(act).toContain("**Who's on it:** nobody yet")
    expect(act).toContain(
      `[1 more is urgent and important](${APP}/opportunities?importance=HIGH&urgency=urgent)`,
    )
    // That one still has a place further down.
    expect(section(body, 'Around the world')).toContain('Act 8')
    expect(discordText).toContain('Act 2')
    expect(discordText.length).toBeLessThan(2000)
  })

  it('says PauseAI Global is on it only when it is, and after what chapters do', () => {
    const { body } = write([
      now('Global is', '2027-01-12', {
        allChapters: true,
        responses: [answer('PauseAI Global', 'DOING'), answer('Kenya', 'DONE')],
      }),
      now('Global may', '2027-01-13', { allChapters: true }),
      now('Not Global', '2027-01-14'),
      now('Global alone', '2027-01-15', { responses: [answer('PauseAI Global', 'DOING')] }),
      now('Global did', '2027-01-16', { responses: [answer('PauseAI Global', 'DONE')] }),
    ])
    expect(body).toContain('no chapter yet. PauseAI Global is on this')
    expect(body).toContain('no chapter yet. PauseAI Global has done this')
    expect(body).toContain('Kenya. PauseAI Global is on this')
    expect(body).toContain('nobody yet. PauseAI Global may also act')
    expect(body.match(/PauseAI Global may/g)).toHaveLength(1)
  })

  it('goes round the world, Global first, a few from each and none twice', () => {
    const high = (title: string, place: object) =>
      made(title, { importance: 'HIGH', label: 2, ...place })
    const entries = [
      ...[1, 2, 3, 4].map((n) =>
        high(`Europe ${n}`, { countries: [FRANCE], ...due(`2027-06-0${n}`) }),
      ),
      ...[1, 2, 3].map((n) => high(`Africa ${n}`, { countries: [KENYA], ...due(`2027-06-0${n}`) })),
      high('Everyone', { countries: [], allChapters: true }),
      high('Two regions', { countries: [FRANCE, KENYA], ...due('2027-05-01') }),
      now('Already above', '2027-01-12'),
    ]
    const world = section(write(entries).body, 'Around the world')
    const found = order(
      world,
      entries.map((e) => e.title),
    )
    expect(found[0]).toBe('Everyone')
    expect(found).not.toContain('Already above')
    expect(found.filter((t) => t.startsWith('Europe')).length).toBeLessThanOrEqual(3)
    expect(found.filter((t) => t === 'Two regions')).toHaveLength(1)
    expect(found).not.toContain('Africa 3')
    expect(world).toContain('**Global**')
    expect(world).toContain('**Africa**')
  })

  it('takes those due soon, new or regional after the High ones, or one Medium if there is nothing', () => {
    const asia = country('Japan', 'ASIA')
    const { body } = write([
      made('Low and quiet', { importance: 'LOW' }),
      made('Due soon', due('2027-03-01')),
      made('Too far', due('2027-09-01')),
      made('High', { importance: 'HIGH', label: 2, ...due('2027-10-01') }),
      made('Only Medium', { countries: [asia], ...due('2027-09-01') }),
      made('Only Low', { countries: [country('Chile', 'AMERICAS')], importance: 'LOW' }),
    ])
    const world = section(body, 'Around the world')
    expect(
      order(world, ['High', 'Due soon', 'Too far', 'Low and quiet', 'Only Medium', 'Only Low']),
    ).toEqual(['High', 'Due soon', 'Only Medium'])
  })

  it('holds no more than fifteen lines', () => {
    const regions = ['AFRICA', 'AMERICAS', 'ASIA', 'EUROPE', 'MIDDLE_EAST', 'PACIFIC'] as const
    const entries = regions.flatMap((region) =>
      [1, 2, 3].map((n) =>
        made(`${region} ${n}`, { importance: 'HIGH', countries: [country(region, region)] }),
      ),
    )
    entries.push(
      ...[1, 2, 3].map((n) =>
        made(`World ${n}`, { importance: 'HIGH', level: 'GLOBAL', countries: [] }),
      ),
    )
    const lines = section(write(entries).body, 'Around the world').match(/^- \[/gm)
    expect(lines).toHaveLength(15)
  })

  it('leaves out comment moments and past ones, and says so when nothing is urgent', () => {
    const { subject, body } = write([
      now('In the news', '2027-01-12', { commentMoment: true }),
      now('Gone', '2027-01-02', { past: true }),
    ])
    expect(subject).toBe('Opportunities this week')
    expect(body).not.toMatch(/In the news|Gone/)
    expect(body).toContain('Nothing is both urgent and important this week')
    expect(body).toMatch(/with the help of AI.*check the source/)
    expect(body).toContain(`${APP}/opportunities`)
  })

  it('leaves web and email addresses working, and no sign of how soon, as it may go out days later', () => {
    const { body } = write([
      now('Call', '2027-01-12', {
        suggestedAction: 'See https://gov.test/call_for#how_to. Write to ai_team@gov.test, *soon*',
      }),
    ])
    expect(body).toContain(
      'See <https://gov.test/call_for#how_to>. Write to <ai_team@gov.test>, \\*soon\\*',
    )
    expect(body).not.toMatch(/tomorrow|days left/)
  })

  it('names every country on Discord, or how many more there are', () => {
    const places = ['Chad', 'France', 'Ghana', 'Kenya'].map((n) => country(n, 'AFRICA'))
    const { discordText } = write([
      now('Two', '2027-01-12', { countries: places.slice(0, 2) }),
      now('Four', '2027-01-13', { countries: places }),
    ])
    expect(discordText).toContain('Chad, France')
    expect(discordText).toContain('Chad, France and 2 more')
  })

  it('shows what was typed as typed, and pings nobody on Discord', () => {
    const { body, discordText } = write([
      now('A [trap](https://bad.test) *bold* <b>', '2027-01-12'),
      now('Hello @everyone', '2027-01-13'),
    ])
    expect(body).toContain('A \\[trap\\](https://bad.test) \\*bold\\* \\<b\\>')
    expect(discordText).not.toContain('@everyone')
  })
})

describe("PauseAI Global's email", () => {
  it('has only what Global could act on, what nobody is on first', () => {
    const everyone = { allChapters: true, countries: [] }
    const { subject, body } = writeGlobalEmail(
      [
        now('Owned', '2027-01-12', { ...everyone, responses: [answer('PauseAI Global', 'DOING')] }),
        now('Unowned', '2027-01-20', everyone),
        now('Finished', '2027-01-20', {
          ...everyone,
          responses: [answer('PauseAI Global', 'DONE')],
        }),
        now('In China', '2027-01-21', { countries: [country('China', 'ASIA')] }),
        now('Kenyan', '2027-01-12'),
        made('Plan', { ...everyone, importance: 'HIGH', label: 2 }),
        made('Quick', { ...everyone, urgent: true, label: 3 }),
        made('Moment', {
          commentMoment: true,
          countries: [],
          level: 'GLOBAL',
          ...due('2027-02-01'),
        }),
        made('Far moment', {
          commentMoment: true,
          countries: [],
          level: 'GLOBAL',
          ...due('2027-08-01'),
        }),
        made('Just gone', { ...everyone, past: true, ...due('2027-01-05') }),
        made('Long gone', { ...everyone, past: true, ...due('2026-11-05') }),
      ],
      3,
      TODAY,
      APP,
    )
    expect(subject).toBe('Opportunities for PauseAI Global: 3 to do now')
    expect(order(section(body, 'Do now'), ['Owned', 'Unowned', 'In China'])).toEqual([
      'Unowned',
      'In China',
      'Owned',
    ])
    expect(body).not.toMatch(/Kenyan|Far moment|Long gone|Finished/)
    expect(section(body, 'Plan ahead')).toContain('Plan')
    expect(section(body, 'Quick, or to hand on')).toContain('Quick')
    expect(section(body, 'Comment moments')).toContain('Moment')
    expect(section(body, 'What happened')).toContain('Nobody took this on')
    expect(section(body, 'What needs work')).toContain('Suggestions to check: 3')
  })

  it('leaves out a heading with nothing under it', () => {
    const { subject, body } = writeGlobalEmail([], 0, TODAY, APP)
    expect(subject).toBe('Opportunities for PauseAI Global')
    expect(body).toContain('Nothing to do now')
    expect(body).not.toContain('## Plan ahead')
  })
})
