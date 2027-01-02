import { isDeepStrictEqual } from 'node:util'
import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { DEFAULT_TEMPLATE } from '@/lib/meetings'
import { activeMembers, meetingFor, teamFor } from '@/lib/meetings-server'
import { prisma } from '@/lib/prisma'
import { importMeetings } from '@/lib/meetings-import'
import { adminProcedure, approvedProcedure } from '../procedures'

const ImportInput = z.object({
  teamId: z.number().int(),
  file: z.string().max(LONGER_FIELDS.file),
})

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

/** A team's meetings and their notes, for those canSeeTeamMeetings admits (lib/team-access.ts). */
export const meetingsRouter = {
  /** Newest first, with the team's members, to pick who came from. */
  list: approvedProcedure
    .input(z.object({ teamId: z.number().int() }))
    .handler(async ({ input, context }) => {
      const team = await teamFor(input.teamId, context)
      const [meetings, people] = await Promise.all([
        prisma.meeting.findMany({
          where: { teamId: team.id },
          orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
          select: { id: true, title: true, startsAt: true },
        }),
        activeMembers(team.id),
      ])
      const { meetingTemplate } = team
      return { team: { id: team.id, name: team.name, meetingTemplate }, meetings, people }
    }),

  /**
   * Changes what the team's new meetings start with, if it is still what the writer began from.
   * Saving the default's own text goes back to the default.
   */
  saveTemplate: approvedProcedure
    .input(
      z.object({
        teamId: z.number().int(),
        basedOn: z.object({ meetingTemplate: z.string().nullable() }),
        meetingTemplate: z.string().max(LONGER_FIELDS.meetingTemplate),
      }),
    )
    .handler(async ({ input, context }) => {
      const team = await teamFor(input.teamId, context)
      const meetingTemplate =
        input.meetingTemplate === DEFAULT_TEMPLATE ? null : input.meetingTemplate
      // As when the answer to an earlier save was lost, and it is sent again.
      if (team.meetingTemplate === meetingTemplate) return { message: 'Template saved' }
      const { count } = await prisma.team.updateMany({
        where: { id: team.id, meetingTemplate: input.basedOn.meetingTemplate },
        data: { meetingTemplate },
      })
      if (!count) {
        throw new ORPCError('CONFLICT', { message: 'Someone else has just changed the template' })
      }
      return { message: 'Template saved' }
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

  /** What importing a file of past meetings (lib/meetings-import.ts) would do, writing nothing. */
  previewImport: adminProcedure
    .input(ImportInput)
    .handler(({ input, context }) =>
      importMeetings(input.teamId, input.file, context.volunteer.id, true),
    ),

  runImport: adminProcedure
    .input(ImportInput)
    .handler(({ input, context }) =>
      importMeetings(input.teamId, input.file, context.volunteer.id, false),
    ),
}
