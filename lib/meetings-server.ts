import { ORPCError } from '@orpc/server'
import type { Prisma } from '@/generated/prisma/client'
import { ApprovalStatus } from '@/generated/prisma/enums'
import type { ChapterAccess } from './chapter-access'
import { prisma } from './prisma'
import { canManageTeam, canSeeTeamMeetings } from './team-access'

type Viewer = { volunteer: { id: number }; access: ChapterAccess }

const noTeam = () => new ORPCError('NOT_FOUND', { message: 'Team not found' })
const noMeeting = () => new ORPCError('NOT_FOUND', { message: 'Meeting not found' })

/** What `teamFor` reads to decide who the viewer is to a team. */
const teamFacts = (viewerId: number) =>
  ({
    id: true,
    name: true,
    nationalChapterId: true,
    meetingTemplate: true,
    members: { where: { volunteerId: viewerId }, select: { role: true } },
  }) as const

/**
 * The team, if the viewer may see its meetings. To anyone else it reads as not there, as a
 * refusal would say that it has meetings.
 */
export async function teamFor(id: number, { volunteer, access }: Viewer) {
  const team = await prisma.team.findUnique({ where: { id }, select: teamFacts(volunteer.id) })
  if (!team || !canSeeTeamMeetings(access, team, team.members[0]?.role ?? null)) throw noTeam()
  return team
}

/** A meeting the viewer may see, and whether they may delete it: a manager, or who added it. */
export async function meetingFor(id: number, { volunteer, access }: Viewer) {
  const meeting = await prisma.meeting.findUnique({
    where: { id },
    include: {
      team: { select: teamFacts(volunteer.id) },
      updatedBy: { select: { name: true } },
    },
  })
  const role = meeting?.team.members[0]?.role ?? null
  if (!meeting || !canSeeTeamMeetings(access, meeting.team, role)) throw noMeeting()
  const canDelete =
    canManageTeam(access, meeting.team, role) || meeting.createdById === volunteer.id
  return { meeting, canDelete }
}

/** Leaves an action point out of someone's own work unless they are approved and in its team. */
export const listedAsTheirs = (volunteerId: number): Prisma.WorkItemWhereInput => ({
  OR: [
    { meetingId: null },
    {
      meeting: {
        team: {
          members: {
            some: { volunteerId, volunteer: { approvalStatus: ApprovalStatus.approved } },
          },
        },
      },
    },
  ],
})

/** What `meetingHref` needs of a task's meeting. */
export const MEETING_REF = { select: { id: true, title: true, teamId: true } } as const

/**
 * A team's approved members: those an action point can go to, as nobody else is to read its title,
 * and those offered by name for who came.
 */
export const activeIn = (teamId: number) =>
  ({
    teamMemberships: { some: { teamId } },
    approvalStatus: ApprovalStatus.approved,
    deletedAt: null,
    suspendedAt: null,
  }) satisfies Prisma.VolunteerWhereInput

export const activeMembers = (teamId: number) =>
  prisma.volunteer.findMany({
    where: activeIn(teamId),
    orderBy: { name: 'asc' },
    select: { id: true, name: true },
  })
