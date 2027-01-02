import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import { ApprovalStatus, TaskStatus, WorkItemType } from '@/generated/prisma/enums'
import { html } from '@/lib/email'
import { meetingHref } from '@/lib/meetings'
import { meetingFor, MEETING_REF } from '@/lib/meetings-server'
import { notifyUser } from '@/lib/notify'
import { prisma } from '@/lib/prisma'
import { updateWorkItem } from '@/lib/work-item-events'
import { approvedProcedure } from '../procedures'

const Fields = z.object({
  title: z.string().trim().min(1, 'Say what needs doing').max(200),
  /** Null while nobody has taken it on. */
  assigneeId: z.number().int().nullable(),
  deadline: z.date().nullable(),
})

const ACTION_POINT = {
  id: true,
  title: true,
  status: true,
  deadline: true,
  assignee: { select: { id: true, name: true } },
  meeting: MEETING_REF,
} as const satisfies Prisma.WorkItemSelect

type Viewer = Parameters<typeof meetingFor>[1]

const serialize = ({
  status,
  ...point
}: Prisma.WorkItemGetPayload<{ select: typeof ACTION_POINT }>) => ({
  ...point,
  // The field is null only on a task that is no action point.
  meeting: point.meeting!,
  done: status === TaskStatus.completed,
})

/** Those who can own one: the team's approved members, as nobody else is to read its title. */
const ownersIn = (teamId: number) =>
  ({
    teamMemberships: { some: { teamId } },
    approvalStatus: ApprovalStatus.approved,
    deletedAt: null,
    suspendedAt: null,
  }) satisfies Prisma.VolunteerWhereInput

async function assertCanOwn(assigneeId: number, teamId: number) {
  const found = await prisma.volunteer.count({ where: { id: assigneeId, ...ownersIn(teamId) } })
  if (!found) {
    throw new ORPCError('BAD_REQUEST', { message: 'An action point goes to someone in the team' })
  }
}

/** An action point and its meeting, or for anyone who may not read that, the same as if neither were there. */
async function pointFor(id: number, viewer: Viewer) {
  const point = await prisma.workItem.findFirst({
    where: { id, type: WorkItemType.TASK, meetingId: { not: null } },
  })
  if (!point) throw new ORPCError('NOT_FOUND', { message: 'Meeting not found' })
  const { meeting } = await meetingFor(point.meetingId!, viewer)
  return { point, meeting }
}

/** Tells a new owner, unless they took it on themselves. */
async function tellOwner(
  ownerId: number | null | undefined,
  title: string,
  meeting: { id: number; teamId: number; title: string },
  actorId: number,
) {
  if (!ownerId || ownerId === actorId) return
  const link = meetingHref(meeting)
  await notifyUser(ownerId, 'task_assigned', `Action point from '${meeting.title}'`, title, link, {
    message: html`You have an action point from the meeting <strong>${meeting.title}</strong>:
      <strong>${title}</strong>.`,
    ctaLabel: 'Open the meeting',
    ctaUrl: link,
  })
}

/**
 * What a team agreed to do in its meetings. Each is a task with no project, which every other way
 * to a task leaves out, so whoever can read the meeting can see and change it, and nobody else.
 */
export const actionPointsRouter = {
  /** A meeting's, those still open from the team's earlier ones, and who can own one. */
  list: approvedProcedure
    .input(z.object({ meetingId: z.number().int() }))
    .handler(async ({ input, context }) => {
      const { meeting } = await meetingFor(input.meetingId, context)
      const [points, stillOpen, people] = await Promise.all([
        prisma.workItem.findMany({
          where: { type: WorkItemType.TASK, meetingId: meeting.id },
          orderBy: { id: 'asc' },
          select: ACTION_POINT,
        }),
        prisma.workItem.findMany({
          where: {
            type: WorkItemType.TASK,
            status: { not: TaskStatus.completed },
            meeting: {
              teamId: meeting.teamId,
              OR: [
                { startsAt: { lt: meeting.startsAt } },
                { startsAt: meeting.startsAt, id: { lt: meeting.id } },
              ],
            },
          },
          orderBy: [{ meeting: { startsAt: 'desc' } }, { id: 'asc' }],
          select: ACTION_POINT,
        }),
        prisma.volunteer.findMany({
          where: ownersIn(meeting.teamId),
          orderBy: { name: 'asc' },
          select: { id: true, name: true },
        }),
      ])
      return { points: points.map(serialize), stillOpen: stillOpen.map(serialize), people }
    }),

  add: approvedProcedure
    .input(Fields.extend({ meetingId: z.number().int() }))
    .handler(async ({ input: { meetingId, ...fields }, context }) => {
      const { meeting } = await meetingFor(meetingId, context)
      if (fields.assigneeId) await assertCanOwn(fields.assigneeId, meeting.teamId)
      const { id } = await prisma.workItem.create({
        data: {
          ...fields,
          type: WorkItemType.TASK,
          status: TaskStatus.not_started,
          meetingId,
          creatorId: context.volunteer.id,
          claimedAt: fields.assigneeId ? new Date() : null,
        },
      })
      await tellOwner(fields.assigneeId, fields.title, meeting, context.volunteer.id)
      return { id }
    }),

  /** Changes only what it is given, so two people can change different things at once. */
  update: approvedProcedure
    .input(Fields.partial().extend({ id: z.number().int(), done: z.boolean().optional() }))
    .handler(async ({ input: { id, done, ...fields }, context }) => {
      const { point, meeting } = await pointFor(id, context)
      const newOwner = fields.assigneeId !== point.assigneeId ? fields.assigneeId : undefined
      if (newOwner) await assertCanOwn(newOwner, meeting.teamId)
      const now = new Date()
      await updateWorkItem(
        point,
        {
          ...fields,
          ...(newOwner !== undefined ? { claimedAt: newOwner ? now : null } : {}),
          ...(done !== undefined
            ? {
                status: done ? TaskStatus.completed : TaskStatus.not_started,
                completedAt: done ? now : null,
              }
            : {}),
          updatedAt: now,
        },
        { actorId: context.volunteer.id },
      )
      await tellOwner(newOwner, fields.title ?? point.title, meeting, context.volunteer.id)
      return { id }
    }),

  remove: approvedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const { point } = await pointFor(input.id, context)
      await prisma.workItem.deleteMany({ where: { id: point.id } })
      return { message: 'Action point deleted' }
    }),
}
