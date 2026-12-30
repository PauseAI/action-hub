import type {
  OpportunityImportance,
  OpportunityLevel,
  OpportunityStatus,
  OpportunityType,
} from '@/generated/prisma/enums'
import type { BadgeVariant } from '@/components/Badge'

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
  DONE: 'Done',
  NOT_FOR_US: 'Not for us',
  WITHDRAWN: 'Took back their answer',
}

export const ANSWER_VARIANTS: Record<OpportunityStatus, BadgeVariant> = {
  DOING: 'info',
  DONE: 'success',
  NOT_FOR_US: 'neutral',
  WITHDRAWN: 'neutral',
}
