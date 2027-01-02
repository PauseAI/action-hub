import type { CountryRegion } from '@/generated/prisma/enums'
import type { FilterOption } from '@/components/FilterDropdown'
import {
  compareByDate,
  compareByLabel,
  concernsCountry,
  daysUntil,
  DOING_STATUSES,
  isPickedUp,
  type OpportunityDates,
  type OpportunityLabel,
  type Ruled,
} from './opportunities'
import {
  ACCESS_POINT_LABELS,
  FIELD_LABELS,
  IMPORTANCE_LABELS,
  LEVEL_LABELS,
  REGION_LABELS,
  TYPE_LABELS,
} from './opportunity-labels'
import { textMatches } from './text-match'

/** What finding and sorting read of an opportunity, as `opportunities.list` returns it. */
export type Findable = Omit<Ruled, 'countries'> & {
  title: string
  summary: string
  suggestedAction: string | null
  countries: readonly { code: string; name: string; region: CountryRegion | null }[]
  keyDate: string | null
  past: boolean
  urgent: boolean
  label: OpportunityLabel
  accessPoints: readonly string[]
  hasGuide: boolean
  noGuideNeeded: boolean
  sharedDraftUrl: string | null
  createdAt: Date
  responses: { status: string; link: string | null }[]
}

const optionsOf = (labels: Record<string, string>): FilterOption[] =>
  Object.entries(labels).map(([value, label]) => ({ value, label }))

/** Days from `today` to its deadline or its event, whichever is sooner and not over. */
function daysToNext(o: OpportunityDates, today: string): number | null {
  const eventEnds = o.eventEnd ?? o.eventStart
  const ahead = [
    o.actionDeadline !== null && o.actionDeadline >= today ? o.actionDeadline : null,
    eventEnds !== null && eventEnds >= today ? o.eventStart : null,
  ]
  const days = ahead.filter((d) => d !== null).map((d) => daysUntil(d, today))
  return days.length > 0 ? Math.min(...days) : null
}

const MONTH_DAYS = 30
const QUARTER_DAYS = 90

/**
 * Each filter of a list of opportunities: what it is called, what it says while off, its options
 * and what each lets through. A country can be chosen in `where` as well as a region.
 */
export const FILTERS = {
  where: {
    label: 'Country or region',
    any: 'Everywhere',
    options: optionsOf(REGION_LABELS),
    lets: (o: Findable, place: string) =>
      concernsCountry(o, place) || o.countries.some((c) => c.region === place),
  },
  type: {
    label: 'Type',
    any: 'Any type',
    options: optionsOf(TYPE_LABELS),
    lets: (o: Findable, type: string) => o.type === type,
  },
  level: {
    label: FIELD_LABELS.level,
    any: 'Any level',
    options: [
      { value: 'country', label: LEVEL_LABELS.COUNTRY },
      { value: 'regional', label: LEVEL_LABELS.REGIONAL },
      { value: 'global', label: LEVEL_LABELS.GLOBAL },
    ],
    // One for both a country and its region is found under either.
    lets: (o: Findable, level: string) => o.level.toLowerCase().split('_and_').includes(level),
  },
  importance: {
    label: 'Importance',
    any: 'Any importance',
    options: optionsOf(IMPORTANCE_LABELS),
    lets: (o: Findable, importance: string) => o.importance === importance,
  },
  urgency: {
    label: 'Urgency',
    any: 'Urgent or not',
    options: [
      { value: 'urgent', label: 'Urgent' },
      { value: 'later', label: 'Not urgent yet' },
    ],
    lets: (o: Findable, urgency: string) =>
      urgency === 'urgent' ? o.urgent : !o.urgent && !o.past,
  },
  when: {
    label: 'When',
    any: 'Any time',
    options: [
      { value: 'month', label: 'In the next 30 days' },
      { value: 'quarter', label: 'In the next 3 months' },
      { value: 'later', label: 'Later' },
      { value: 'none', label: 'No date' },
    ],
    lets: (o: Findable, when: string, today: string) => {
      const days = daysToNext(o, today)
      if (when === 'none') return o.actionDeadline === null && o.eventStart === null
      if (days === null) return false
      return when === 'later'
        ? days > QUARTER_DAYS
        : days <= (when === 'month' ? MONTH_DAYS : QUARTER_DAYS)
    },
  },
  way: {
    label: 'Way in',
    any: 'Any way in',
    options: optionsOf(ACCESS_POINT_LABELS),
    lets: (o: Findable, way: string) => o.accessPoints.includes(way),
  },
  who: {
    label: "Who's on it",
    any: 'Anyone or nobody',
    options: [
      { value: 'nobody', label: 'Nobody yet' },
      { value: 'doing', label: 'Someone is doing it' },
      { value: 'done', label: 'Done' },
      { value: 'nudge', label: 'Nobody yet, and urgent or High' },
    ],
    lets: (o: Findable, who: string) =>
      who === 'nudge'
        ? !isPickedUp(o) && !o.past && o.level !== 'GLOBAL' && (o.urgent || o.importance === 'HIGH')
        : who === 'nobody'
          ? !isPickedUp(o)
          : o.responses.some((r) =>
              who === 'done' ? r.status === 'DONE' : DOING_STATUSES.includes(r.status),
            ),
  },
  guide: {
    label: 'Guide',
    any: 'With or without',
    options: [
      { value: 'has', label: 'Has a guide' },
      { value: 'needs', label: 'Needs a guide' },
    ],
    lets: (o: Findable, guide: string) =>
      guide === 'has' ? o.hasGuide : !o.hasGuide && !o.noGuideNeeded,
  },
  material: {
    label: 'Something to share',
    any: 'With or without',
    options: [{ value: 'yes', label: 'Has a shared draft, or what was sent' }],
    lets: (o: Findable) => o.sharedDraftUrl !== null || o.responses.some((r) => r.link !== null),
  },
} satisfies Record<
  string,
  {
    label: string
    any: string
    options: FilterOption[]
    lets: (o: Findable, value: string, today: string) => boolean
  }
>

export type FilterKey = keyof typeof FILTERS
/** The filters used most, kept in sight where there is room. */
export const MAIN_FILTERS: readonly FilterKey[] = ['where', 'when', 'who']
export type Filters = Partial<Record<FilterKey, string>>

/** The filters a list offers: a finished one is never urgent or still to come. */
export const filtersOffered = ({ past, manages }: { past: boolean; manages: boolean }) =>
  (Object.keys(FILTERS) as FilterKey[]).filter(
    (key) => !(past && (key === 'when' || key === 'urgency')) && (manages || key !== 'guide'),
  )

/** The filters an address asks for, without any that are not offered or not known. */
export function readFilters(
  params: Pick<URLSearchParams, 'get'>,
  list: Parameters<typeof filtersOffered>[0],
): Filters {
  const filters: Filters = {}
  for (const key of filtersOffered(list)) {
    const value = params.get(key)
    // Any place is kept: which countries there are is known only once they have loaded.
    if (value && (key === 'where' || FILTERS[key].options.some((o) => o.value === value)))
      filters[key] = value
  }
  return filters
}

/** Those with every word of `search`, accents and capitals aside, that every filter lets through. */
export function findOpportunities<T extends Findable>(
  all: T[],
  { search, filters }: { search: string; filters: Filters },
  today: string,
): T[] {
  const words = search.split(/\s+/).filter(Boolean)
  const chosen = Object.entries(filters) as [FilterKey, string][]
  return all.filter((o) => {
    const text = [o.title, o.summary, o.suggestedAction, ...o.countries.map((c) => c.name)]
    return (
      chosen.every(([key, value]) => FILTERS[key].lets(o, value, today)) &&
      words.every((word) => textMatches(text.join('\n'), word))
    )
  })
}

/** The orders a list can take; the first is its own. */
export const SORT_OPTIONS = [
  { value: '', label: 'Urgent and important' },
  { value: 'date', label: 'Next date' },
  { value: 'newest', label: 'Newest added' },
] as const
export type OpportunitySort = (typeof SORT_OPTIONS)[number]['value']

/** Finished ones after those that can still be acted on. */
const pastLast = (a: Findable, b: Findable) => Number(a.past) - Number(b.past)

const COMPARE: Record<OpportunitySort, (a: Findable, b: Findable) => number> = {
  '': (a, b) => pastLast(a, b) || compareByLabel(a, b),
  date: (a, b) => pastLast(a, b) || compareByDate(a.keyDate, b.keyDate) || compareByLabel(a, b),
  newest: (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || compareByLabel(a, b),
}

export const sortOpportunities = <T extends Findable>(all: T[], sort: OpportunitySort): T[] =>
  all.toSorted(COMPARE[sort])
