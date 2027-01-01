import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { ApprovalStatus, ChapterAuditAction, GlobalRoleKind } from '@/generated/prisma/enums'
import { isSuperAdmin } from '@/lib/auth'
import { tellEnded, usableConnections } from '@/lib/claude-notices'
import { audit } from '@/lib/chapter-roles'
import { prisma } from '@/lib/prisma'
import { adminProcedure } from '../../procedures'

const role = GlobalRoleKind.COMMUNITY_ORGANISER
const volunteerInput = z.object({ volunteerId: z.number().int() })

/**
 * The Global community organisers, whom only a global admin appoints and removes. Each change is
 * written to the audit log with no chapter, since the role is over none in particular.
 */
export const adminOrganisersRouter = {
  list: adminProcedure.handler(async () => {
    const rows = await prisma.globalRole.findMany({
      where: { role, volunteer: { deletedAt: null } },
      select: {
        createdAt: true,
        volunteer: { select: { id: true, name: true, email: true } },
        appointedBy: { select: { name: true } },
      },
      orderBy: { createdAt: 'asc' },
    })
    return rows.map((r) => ({
      volunteerId: r.volunteer.id,
      name: r.volunteer.name,
      email: r.volunteer.email,
      appointedByName: r.appointedBy?.name ?? null,
      createdAt: r.createdAt,
    }))
  }),

  appoint: adminProcedure.input(volunteerInput).handler(async ({ input, context }) => {
    const volunteer = await prisma.volunteer.findFirst({
      where: {
        id: input.volunteerId,
        deletedAt: null,
        duplicateOfId: null,
        suspendedAt: null,
        approvalStatus: ApprovalStatus.approved,
        emailConfirmed: true,
      },
      select: { id: true, name: true },
    })
    if (!volunteer) {
      throw new ORPCError('NOT_FOUND', {
        message: 'Only an approved, confirmed volunteer can be an organiser',
      })
    }
    await prisma.$transaction(async (tx) => {
      const { count } = await tx.globalRole.createMany({
        data: [{ volunteerId: volunteer.id, role, appointedById: context.volunteer.id }],
        skipDuplicates: true,
      })
      if (!count) return
      await audit(tx, ChapterAuditAction.GLOBAL_ROLE_APPOINTED, {
        actorId: context.volunteer.id,
        chapterId: null,
        targetVolunteerId: volunteer.id,
        details: { role },
      })
    })
    return { message: `${volunteer.name} is a Global community organiser` }
  }),

  remove: adminProcedure.input(volunteerInput).handler(async ({ input, context }) => {
    const ended = await prisma.$transaction(async (tx) => {
      const { count } = await tx.globalRole.deleteMany({
        where: { volunteerId: input.volunteerId, role },
      })
      if (!count) throw new ORPCError('NOT_FOUND', { message: 'Organiser not found' })
      // A token or a connected Claude rests on this role alone unless they are a global admin, and
      // one left behind would work again if they were reappointed.
      const person = await tx.volunteer.findUniqueOrThrow({ where: { id: input.volunteerId } })
      const mine = { volunteerId: person.id }
      const claude = isSuperAdmin(person)
        ? []
        : await tx.claudeConnection.findMany({
            where: { ...mine, ...usableConnections(new Date()) },
          })
      if (!isSuperAdmin(person)) {
        await tx.apiToken.deleteMany({ where: mine })
        await tx.claudeConnection.deleteMany({ where: mine })
      }
      await audit(tx, ChapterAuditAction.GLOBAL_ROLE_REMOVED, {
        actorId: context.volunteer.id,
        chapterId: null,
        targetVolunteerId: input.volunteerId,
        details: { role },
      })
      return claude
    })
    await tellEnded(ended, 'You no longer run Opportunities as a Global community organiser.', {
      mayReconnect: false,
    })
    return { message: 'They are no longer a Global community organiser' }
  }),
}
