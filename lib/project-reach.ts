import { ProjectReach } from '@/generated/prisma/enums'

/**
 * What someone who wants online work only is shown: online projects, and those that do not yet
 * say where they happen (COUNTRY_WIDE), since most of those are done online.
 */
export const ONLINE_ONLY_REACHES: ProjectReach[] = [ProjectReach.REMOTE, ProjectReach.COUNTRY_WIDE]

/** Projects that happen in person: anywhere in the country, in a local group or in a town. */
export const IN_PERSON_REACHES: ProjectReach[] = [
  ProjectReach.NATIONWIDE,
  ProjectReach.LOCAL,
  ProjectReach.CITY,
]
