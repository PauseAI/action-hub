import { ORPCError } from '@orpc/server'
import { ProjectReach } from '@/generated/prisma/enums'
import { runsTeam } from './team-access'
import type { ChapterAccess } from './chapter-access'
import { prisma } from './prisma'

type Location = {
  nationalChapterId: number | null
  reach: ProjectReach
  localGroupId: number | null
  city: string | null
}

/**
 * Where a project goes, from what was asked and where it is now. It stays in its chapter (a new
 * one goes in its creator's), which only a global admin changes. An in-person project in a
 * local group names one of its chapter's groups, and one in a town names the town; a move to
 * another chapter leaves both behind, so such a project moved without a new place becomes
 * in person anywhere in its new country. Nothing is newly made "Across the country", which
 * does not say whether it is online or in person.
 */
export async function projectLocation(
  access: ChapterAccess,
  input: {
    chapterId?: number | null
    reach?: ProjectReach | null
    localGroupId?: number | null
    city?: string | null
  },
  current?: Location,
): Promise<Location & { chapterChanged: boolean }> {
  const from = current ? current.nationalChapterId : access.chapterId
  const nationalChapterId = input.chapterId === undefined ? from : input.chapterId
  const chapterChanged = current !== undefined && nationalChapterId !== from
  if (nationalChapterId !== from && !access.globalAdmin) {
    throw new ORPCError('FORBIDDEN', {
      message: 'Only a global admin moves a project to another chapter',
    })
  }
  if (nationalChapterId !== null && nationalChapterId !== from) {
    const exists = await prisma.nationalChapter.findUnique({ where: { id: nationalChapterId } })
    if (!exists) throw new ORPCError('NOT_FOUND', { message: 'Chapter not found' })
  }

  const placed = current?.reach === ProjectReach.LOCAL || current?.reach === ProjectReach.CITY
  if (input.reach === ProjectReach.COUNTRY_WIDE && current?.reach !== ProjectReach.COUNTRY_WIDE) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'Say whether it happens online or in person',
    })
  }
  const keptReach = chapterChanged && placed ? ProjectReach.NATIONWIDE : current?.reach
  const reach = input.reach ?? keptReach ?? ProjectReach.REMOTE
  if (reach === ProjectReach.CITY) {
    const city = (
      input.city !== undefined ? input.city : chapterChanged ? null : current?.city
    )?.trim()
    if (!city) {
      throw new ORPCError('BAD_REQUEST', { message: 'Name the town or city it happens in' })
    }
    return { nationalChapterId, reach, localGroupId: null, city, chapterChanged }
  }
  if (reach !== ProjectReach.LOCAL) {
    return { nationalChapterId, reach, localGroupId: null, city: null, chapterChanged }
  }

  const localGroupId =
    input.localGroupId !== undefined
      ? input.localGroupId
      : chapterChanged
        ? null
        : (current?.localGroupId ?? null)
  const group =
    localGroupId === null
      ? null
      : await prisma.localGroup.findUnique({ where: { id: localGroupId } })
  if (!group || group.nationalChapterId === null || group.nationalChapterId !== nationalChapterId) {
    throw new ORPCError('BAD_REQUEST', {
      message: "A local project needs one of its chapter's local groups",
    })
  }
  return { nationalChapterId, reach, localGroupId, city: null, chapterChanged }
}

/** Throws unless the team is in the project's chapter; a global admin tags any team. */
export async function assertTeamInChapter(
  access: ChapterAccess,
  teamId: number | null | undefined,
  chapterId: number | null,
): Promise<void> {
  if (teamId === null || teamId === undefined) return
  const team = await prisma.team.findUnique({ where: { id: teamId } })
  if (!team) throw new ORPCError('BAD_REQUEST', { message: 'Team not found' })
  if (!access.globalAdmin && team.nationalChapterId !== chapterId) {
    throw new ORPCError('BAD_REQUEST', { message: "Choose one of the project's chapter's teams" })
  }
}

/**
 * Throws unless someone without triage may put a proposal in this team: only a team they run, as
 * its leader or a deputy. Anyone else's proposal goes in without a team, and its reviewers choose one.
 */
export async function assertRunsTeam(volunteerId: number, teamId: number): Promise<void> {
  const membership = await prisma.teamMembership.findUnique({
    where: { teamId_volunteerId: { teamId, volunteerId } },
    select: { role: true },
  })
  if (!runsTeam(membership?.role)) {
    throw new ORPCError('FORBIDDEN', {
      message: 'A proposal goes in a team its reviewers choose, unless you run the team',
    })
  }
}
