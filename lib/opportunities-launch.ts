import { isStaff, type ChapterAccess } from './chapter-access'

/**
 * Whether chapters' leads and deputies have Opportunities: the menu link, the pages and the API.
 * While false, only global admins do. Launching is changing this to true.
 */
export const OPPORTUNITIES_OPEN_TO_CHAPTERS: boolean = false

let openToChapters = OPPORTUNITIES_OPEN_TO_CHAPTERS

/** Overrides the switch, so a test can cover either side of the launch. */
export function setOpportunitiesOpenToChapters(open: boolean): void {
  openToChapters = open
}

export const mayUseOpportunities = (access: ChapterAccess): boolean =>
  access.globalAdmin || (openToChapters && isStaff(access))
