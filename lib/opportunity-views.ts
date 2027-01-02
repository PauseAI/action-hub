import { DOING_STATUSES, type OpportunityLabel } from './opportunities'
import type { Filters, Findable } from './opportunity-filters'
import { LABEL_BADGES, REGION_LABELS } from './opportunity-labels'

type Group<T> = { key: string; title: string; opportunities: T[] }

const MONTHS_AHEAD = 6

/** The first day of the month `ahead` months after that of `today`, as `yyyy-mm`. */
function monthFrom(today: string, ahead: number): string {
  const [year, month] = today.split('-').map(Number)
  return new Date(Date.UTC(year, month - 1 + ahead)).toISOString().slice(0, 7)
}
const monthName = (month: string) =>
  new Date(`${month}-01`).toLocaleDateString('en-GB', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

const LABELS: OpportunityLabel[] = [1, 2, 3, 4]

/** Each way to group a list: its headings in order, and which of them an opportunity is under. */
const GROUPINGS = {
  label: {
    label: 'By urgency and importance',
    headings: () =>
      LABELS.map((l) => [String(l), LABEL_BADGES[l]?.text ?? 'Neither urgent nor important']),
    under: (o: Findable) => [String(o.label)],
  },
  region: {
    label: 'By region',
    headings: () => [
      ['all', 'All chapters'],
      ...Object.entries(REGION_LABELS),
      ['none', 'No region'],
    ],
    under: (o: Findable) => {
      const places = [
        ...(o.allChapters ? ['all'] : []),
        ...new Set(o.countries.flatMap((c) => c.region ?? [])),
      ]
      return places.length > 0 ? places : ['none']
    },
  },
  month: {
    label: 'By month of the event',
    headings: (today: string) => [
      ...Array.from({ length: MONTHS_AHEAD }, (_, i) => monthFrom(today, i)).map((m) => [
        m,
        monthName(m),
      ]),
      ['later', 'Later'],
      ['over', 'Event over'],
      ['none', 'No event date'],
    ],
    under: (o: Findable, today: string) => {
      if (o.eventStart === null) return ['none']
      if ((o.eventEnd ?? o.eventStart) < today) return ['over']
      // One under way is in this month, whenever it began.
      const month = (o.eventStart < today ? today : o.eventStart).slice(0, 7)
      return [month < monthFrom(today, MONTHS_AHEAD) ? month : 'later']
    },
  },
  outcome: {
    label: 'By what came of it',
    headings: () => [
      ['done', 'Done'],
      ['doing', 'Taken on, not marked as done'],
      ['nobody', 'Nobody took it on'],
      ['open', 'Still open, with nobody on it'],
    ],
    under: ({ responses, past }: Findable) => {
      if (responses.some((r) => r.status === 'DONE')) return ['done']
      if (responses.some((r) => DOING_STATUSES.includes(r.status))) return ['doing']
      return [past ? 'nobody' : 'open']
    },
  },
} satisfies Record<
  string,
  {
    label: string
    headings: (today: string) => string[][]
    under: (o: Findable, today: string) => string[]
  }
>

export type Grouping = keyof typeof GROUPINGS

export const GROUP_OPTIONS = [
  { value: '', label: 'Not grouped' },
  ...(Object.keys(GROUPINGS) as Grouping[]).map((g) => ({ value: g, label: GROUPINGS[g].label })),
]

export const isGrouping = (value: string | null): value is Grouping =>
  value !== null && Object.hasOwn(GROUPINGS, value)

/**
 * The list under headings, without any that are empty. One may be under several. Months go by the
 * date of the event, the latest first once it is over, unless `keepOrder` says the list's own
 * order was chosen.
 */
export function groupOpportunities<T extends Findable>(
  all: T[],
  by: Grouping,
  today: string,
  { keepOrder = false } = {},
): Group<T>[] {
  const { headings, under } = GROUPINGS[by]
  const byEvent = (a: T, b: T) => (a.eventStart ?? '').localeCompare(b.eventStart ?? '')
  return headings(today)
    .map(([key, title]) => {
      const opportunities = all.filter((o) => under(o, today).includes(key))
      if (by === 'month' && !keepOrder) {
        opportunities.sort(key === 'over' ? (a, b) => byEvent(b, a) : byEvent)
      }
      return { key, title, opportunities }
    })
    .filter((g) => g.opportunities.length > 0)
}

/** Ready-made views: each is an address of the list, as anyone could make by hand. */
export const VIEWS = [
  { value: 'group=label', label: 'Priority matrix' },
  { value: 'level=regional&group=region', label: 'Regional board' },
  { value: 'group=month', label: 'Calendar' },
  { value: 'who=nudge', label: 'Chapters to nudge' },
  { value: 'show=all&group=outcome', label: 'Outcomes' },
  { value: 'show=all&material=yes&sort=newest', label: 'Library' },
]

/** What should be looked at, each as filters of the list, so that a count is what its link opens. */
export const HEALTH_CHECKS: { title: string; filters: Filters }[] = [
  { title: 'Urgent, with no guide', filters: { urgency: 'urgent', guide: 'needs' } },
  { title: 'Urgent, with nobody on it', filters: { urgency: 'urgent', who: 'nobody' } },
  { title: 'High importance, with no date', filters: { importance: 'HIGH', when: 'none' } },
]
