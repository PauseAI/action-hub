import { isDeepStrictEqual } from 'node:util'
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import type { ChapterAccess } from '@/lib/chapter-access'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { prisma } from '@/lib/prisma'
import { canManageTeam, canSeeTeamMeetings } from '@/lib/team-access'
import { approvedProcedure } from '../procedures'

type Viewer = { volunteer: { id: number }; access: ChapterAccess }

const MeetingBody = z.object({
  title: z.string().trim().min(1, 'Give it a title').max(200),
  startsAt: z.date(),
  place: z.string().trim().max(500).nullable(),
  attendees: z.string().trim().max(2000).nullable(),
  meetingNotes: z.string().max(LONGER_FIELDS.meetingNotes),
})

const toRow = ({
  meetingNotes: notes,
  place,
  attendees,
  ...rest
}: z.infer<typeof MeetingBody>) => ({
  ...rest,
  place: place || null,
  attendees: attendees || null,
  notes,
})

const pick = ({ title, startsAt, place, attendees, notes }: ReturnType<typeof toRow>) => ({
  title,
  startsAt,
  place,
  attendees,
  notes,
})

const noTeam = () => new ORPCError('NOT_FOUND', { message: 'Team not found' })
const noMeeting = () => new ORPCError('NOT_FOUND', { message: 'Meeting not found' })

/** What `teamFor` reads to decide who the viewer is to a team. */
const teamFacts = (viewerId: number) =>
  ({
    id: true,
    name: true,
    nationalChapterId: true,
    members: { where: { volunteerId: viewerId }, select: { role: true } },
  }) as const

/**
 * The team, if the viewer may see its meetings. To anyone else it reads as not there, as a
 * refusal would say that it has meetings.
 */
async function teamFor(id: number, { volunteer, access }: Viewer) {
  const team = await prisma.team.findUnique({ where: { id }, select: teamFacts(volunteer.id) })
  if (!team || !canSeeTeamMeetings(access, team, team.members[0]?.role ?? null)) throw noTeam()
  return team
}

/** A meeting the viewer may see, and whether they may delete it: a manager, or who added it. */
async function meetingFor(id: number, { volunteer, access }: Viewer) {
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

/** A team's meetings and their notes, for those canSeeTeamMeetings admits (lib/team-access.ts). */
export const meetingsRouter = {
  /** Newest first. */
  list: approvedProcedure
    .input(z.object({ teamId: z.number().int() }))
    .handler(async ({ input, context }) => {
      const team = await teamFor(input.teamId, context)
      const meetings = await prisma.meeting.findMany({
        where: { teamId: team.id },
        orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
        select: { id: true, title: true, startsAt: true },
      })
      return { team: { id: team.id, name: team.name }, meetings }
    }),

  getById: approvedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const { meeting, canDelete } = await meetingFor(input.id, context)
      const { id, title, startsAt, place, attendees, notes, updatedAt, updatedBy, team } = meeting
      return {
        id,
        title,
        startsAt,
        place,
        attendees,
        notes,
        updatedAt,
        updatedBy: updatedBy?.name ?? null,
        team: { id: team.id, name: team.name },
        canDelete,
      }
    }),

  create: approvedProcedure
    .input(MeetingBody.extend({ teamId: z.number().int() }))
    .handler(async ({ input: { teamId, ...body }, context }) => {
      const team = await teamFor(teamId, context)
      const by = context.volunteer.id
      const { id } = await prisma.meeting.create({
        data: { ...toRow(body), teamId: team.id, createdById: by, updatedById: by },
      })
      return { id }
    }),

  /** Saves an edit, if the meeting is still the version it was `basedOn`; returns the new one. */
  save: approvedProcedure
    .input(MeetingBody.extend({ id: z.number().int(), basedOn: z.date() }))
    .handler(async ({ input: { id, basedOn, ...body }, context }) => {
      const { meeting } = await meetingFor(id, context)
      const data = toRow(body)
      // Nothing to write, so nobody else's edit is made to look out of date.
      if (isDeepStrictEqual(data, pick(meeting))) return { updatedAt: meeting.updatedAt }
      const [saved] = await prisma.meeting.updateManyAndReturn({
        where: { id, updatedAt: basedOn },
        data: { ...data, updatedById: context.volunteer.id },
        select: { updatedAt: true },
      })
      if (!saved) {
        throw new ORPCError('CONFLICT', { message: 'Someone else has just changed this meeting' })
      }
      return saved
    }),

  remove: approvedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const { canDelete } = await meetingFor(input.id, context)
      if (!canDelete) {
        throw new ORPCError('FORBIDDEN', {
          message: 'Only whoever added it, or someone who runs the team, can delete a meeting',
        })
      }
      await prisma.meeting.deleteMany({ where: { id: input.id } })
      return { message: 'Meeting deleted' }
    }),
}
