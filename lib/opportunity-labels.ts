import type {
  AccessPoint,
  CountryRegion,
  OpportunityImportance,
  OpportunityLevel,
  OpportunityStatus,
  OpportunityType,
} from '@/generated/prisma/enums'
import type { BadgeVariant } from '@/components/Badge'
import type { OpportunityLabel } from './opportunities'

export const TYPE_LABELS: Record<OpportunityType, string> = {
  CONSULTATION: 'Consultation',
  CONFERENCE: 'Conference or summit',
  PARLIAMENTARY: 'Parliamentary or legislative',
  ELECTION: 'Election',
  GOVERNMENT_MEETING: 'Government or regulator meeting',
  MEDIA: 'Media moment',
  PROTEST: 'Protest moment',
  FUNDING: 'Funding',
  COALITION: 'Coalition or partner event',
  OTHER: 'Other',
}

export const IMPORTANCE_LABELS: Record<OpportunityImportance, string> = {
  HIGH: 'High',
  MEDIUM: 'Medium',
  LOW: 'Low',
}

export const LEVEL_LABELS: Record<OpportunityLevel, string> = {
  COUNTRY: 'Country',
  REGIONAL: 'Regional',
  COUNTRY_AND_REGIONAL: 'Country and regional',
  GLOBAL: 'Global',
}

export const ANSWER_LABELS: Record<OpportunityStatus, string> = {
  DOING: 'Doing this',
  DOING_REGIONAL: 'Doing it with the region',
  DONE: 'Done',
  NOT_FOR_US: 'Not for us',
  WITHDRAWN: 'Took back their answer',
}

export const ANSWER_VARIANTS: Record<OpportunityStatus, BadgeVariant> = {
  DOING: 'info',
  DOING_REGIONAL: 'info',
  DONE: 'success',
  NOT_FOR_US: 'neutral',
  WITHDRAWN: 'neutral',
}

/** The label as a badge; an opportunity that is neither urgent nor important has none. */
export const LABEL_BADGES: Record<
  OpportunityLabel,
  { text: string; variant: BadgeVariant } | null
> = {
  1: { text: 'Urgent and important', variant: 'attention' },
  2: { text: 'Important', variant: 'neutral' },
  3: { text: 'Urgent', variant: 'attention' },
  4: null,
}

export const ACCESS_POINT_LABELS: Record<AccessPoint, string> = {
  EU: 'EU institutions',
  COUNCIL_OF_EUROPE: 'Council of Europe',
  UN: 'UN system',
  OECD_GPAI: 'OECD / GPAI',
  G7_G20: 'G7 / G20',
  AI_SUMMITS: 'AI Summit series',
  AFRICAN_UNION: 'African Union',
  ECOWAS: 'ECOWAS',
  EAC: 'EAC',
  MERCOSUR: 'Mercosur',
  ASEAN: 'ASEAN',
  COMMONWEALTH: 'Commonwealth',
  PARLIAMENT: 'National parliament',
  GOVERNMENT: 'National government or regulator',
  STANDARDS_BODIES: 'Standards bodies',
  INDUSTRY: 'Industry or AI labs',
  MEDIA_PUBLIC: 'Media or public',
}

export const REGION_LABELS: Record<CountryRegion, string> = {
  AFRICA: 'Africa',
  AMERICAS: 'Americas',
  ASIA: 'Asia',
  EUROPE: 'Europe',
  MIDDLE_EAST: 'Middle East',
  PACIFIC: 'Pacific',
}

/** An opportunity's fields as the form names them. */
export const FIELD_LABELS: Record<string, string> = {
  title: 'Title',
  summary: 'What it is and why it matters',
  suggestedAction: 'What to do next',
  guide: 'Step-by-step guide',
  sourceUrl: 'Source link',
  type: 'Type',
  importance: 'Importance',
  level: 'Best handled at',
  allChapters: 'For all chapters',
  countries: 'Countries',
  actionDeadline: 'Act by',
  eventStart: 'Event starts',
  eventEnd: 'Event ends',
  outcomeNote: 'What came of it',
  accessPoints: 'Ways in',
  noGuideNeeded: 'Needs no guide',
  sharedDraftPlanned: 'PauseAI is writing a draft',
  sharedDraftUrl: 'Link to the shared draft',
}
