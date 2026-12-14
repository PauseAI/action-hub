import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import { canAdminChapter, type ChapterAccess } from '@/lib/chapter-access'
import { chapterFilter } from '@/lib/chapter-access-server'
import {
  sendApplicationApprovedEmail,
  sendApplicationRejectedEmail,
  sendApplicationNeedsInfoEmail,
  sendApplicationReopenedEmail,
} from '@/lib/email'
import { APPLICATION_ANONYMISATION_MS } from '@/lib/applications'
import { ApplicationActionSchema } from '@/lib/schemas'
import { staffProcedure } from '../../procedures'
import { ApprovalStatus, ChapterAuditAction } from '@/generated/prisma/enums'
import type { Prisma } from '@/generated/prisma/client'
import { audit } from '@/lib/chapter-roles'
import { clearNotifications, createNotification } from '@/lib/notify'
import { logger } from '@/lib/logger'
import { hashEmail } from '@/lib/auth'
import { approvedViaInviteSelect, waitingInvites } from '@/lib/team-invites'

/** An applicant in a chapter the caller runs; anyone else is not found. */
async function applicantRunBy<T extends { nationalChapterId: number | null }>(
  access: ChapterAccess,
  applicant: T | null,
): Promise<T> {
  if (!applicant || !canAdminChapter(access, applicant.nationalChapterId)) {
    throw new ORPCError('NOT_FOUND', { message: 'Volunteer not found' })
  }
  return applicant
}

/** Every audit action for a step in an application, in the order a trail reads. */
export const APPLICATION_STEPS: readonly ChapterAuditAction[] = [
  ChapterAuditAction.APPLICATION_REVIEW_STARTED,
  ChapterAuditAction.APPLICATION_INFO_REQUESTED,
  ChapterAuditAction.APPLICATION_REJECTED,
  ChapterAuditAction.APPLICATION_REOPENED,
  ChapterAuditAction.APPLICATION_APPROVED,
]

/**
 * Saves a step in an application with the chapter audit event that records who took it, so the
 * trail survives the next reviewer overwriting `reviewerId`. The change applies only while the
 * application still holds the status it was read with: of two reviewers acting at once, the
 * second is refused rather than both recorded from the same status.
 */
async function decide(
  applicant: { id: number; nationalChapterId: number | null; approvalStatus: ApprovalStatus },
  actorId: number,
  action: ChapterAuditAction,
  data: Prisma.VolunteerUncheckedUpdateManyInput,
) {
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.volunteer.updateMany({
      where: { id: applicant.id, approvalStatus: applicant.approvalStatus },
      data: { ...data, reviewerId: actorId },
    })
    if (!count) {
      throw new ORPCError('CONFLICT', {
        message: 'Someone else changed this application just now. Reload to see it.',
      })
    }
    await audit(tx, action, {
      actorId,
      chapterId: applicant.nationalChapterId,
      targetVolunteerId: applicant.id,
      details: { from: applicant.approvalStatus },
    })
  })
}

type InviteRef = { team: { id: number; name: string }; invitedBy: { id: number; name: string } }

/**
 * Where a team invite comes into an application: the invite that approved them, or one waiting
 * for them, so a reviewer knows they were invited rather than applied on their own.
 */
function inviteOrigin(
  v: { email: string | null; approvedViaInvite: InviteRef | null },
  waiting: Map<string, InviteRef>,
) {
  return {
    approvedViaInvite: v.approvedViaInvite,
    waitingInvite: (v.email && waiting.get(v.email.toLowerCase())) || null,
  }
}

/** Applications are decided by the applicant's chapter, or the global admins for the pool. */
export const adminApplicationsRouter = {
  list: staffProcedure
    .input(
      z.object({
        filter: z
          .enum(['mine', 'others', 'approved', 'rejected', 'needs_info', 'invited'])
          .optional()
          .default('mine'),
        chapter: z.union([z.number().int(), z.literal('pool')]).optional(),
      }),
    )
    .handler(async ({ input, context }) => {
      const admin = context.volunteer
      const nationalChapterId = chapterFilter(context.access, input.chapter)

      type WhereClause = NonNullable<Parameters<typeof prisma.volunteer.findMany>[0]>['where']
      const where: WhereClause = (() => {
        switch (input.filter) {
          case 'mine':
            return {
              deletedAt: null,
              approvalStatus: { in: [ApprovalStatus.pending, ApprovalStatus.under_review] },
              OR: [{ reviewerId: null }, { reviewerId: admin.id }],
            }
          case 'others':
            return {
              deletedAt: null,
              approvalStatus: ApprovalStatus.under_review,
              reviewerId: { not: admin.id },
            }
          case 'approved':
            return { deletedAt: null, approvalStatus: ApprovalStatus.approved }
          case 'rejected':
            return { deletedAt: null, approvalStatus: ApprovalStatus.rejected }
          case 'needs_info':
            return { deletedAt: null, approvalStatus: ApprovalStatus.needs_info }
          case 'invited':
            return { deletedAt: null, approvedViaInviteId: { not: null } }
        }
      })()

      const volunteers = await prisma.volunteer.findMany({
        where: { ...where, nationalChapterId },
        include: {
          group: { select: { name: true } },
          skills: {
            include: { skill: { include: { category: true } } },
            orderBy: [
              { skill: { category: { sortOrder: 'asc' } } },
              { skill: { sortOrder: 'asc' } },
            ],
          },
          reviewer: { select: { id: true, name: true } },
          approvedViaInvite: approvedViaInviteSelect,
        },
        orderBy: { createdAt: 'asc' },
      })
      const waiting = await waitingInvites(volunteers.map((v) => v.email))

      const emailHashes = volunteers.filter((v) => v.email).map((v) => hashEmail(v.email!))

      const rejectionRows =
        emailHashes.length > 0
          ? await prisma.rejectedApplication.findMany({
              where: { emailHash: { in: emailHashes } },
              orderBy: { rejectedAt: 'desc' },
              select: {
                emailHash: true,
                rejectedAt: true,
                adminNotes: true,
                applicantNotes: true,
              },
            })
          : []

      const rejectionsByHash = new Map<string, typeof rejectionRows>()
      for (const row of rejectionRows) {
        const list = rejectionsByHash.get(row.emailHash) ?? []
        list.push(row)
        rejectionsByHash.set(row.emailHash, list)
      }

      return volunteers.map((v) => {
        const emailHash = v.email ? hashEmail(v.email) : null
        const previousRejections = emailHash ? (rejectionsByHash.get(emailHash) ?? []) : []
        return {
          id: v.id,
          name: v.name,
          email: v.email,
          bio: v.bio,
          applicationMessage: v.applicationMessage,
          approvalStatus: v.approvalStatus,
          createdAt: v.createdAt,
          rejectedAt: v.rejectedAt,
          anonymiseAt: v.rejectedAt
            ? new Date(v.rejectedAt.getTime() + APPLICATION_ANONYMISATION_MS).toISOString()
            : null,
          adminNotes: v.applicationAdminNotes,
          applicantNotes: v.applicationApplicantNotes,
          reviewer: v.reviewer ? { id: v.reviewer.id, name: v.reviewer.name } : null,
          ...inviteOrigin(v, waiting),
          previousRejections: previousRejections.map((r) => ({
            rejectedAt: r.rejectedAt,
            adminNotes: r.adminNotes,
            applicantNotes: r.applicantNotes,
          })),
          availabilityHoursPerWeek: v.availabilityHoursPerWeek,
          location: v.location,
          country: v.country,
          localGroup: v.group?.name ?? null,
          signalNumber: v.signalNumber,
          whatsappNumber: v.whatsappNumber,
          discordHandle: v.discordHandle,
          contactNotes: v.contactNotes,
          skills: v.skills.map((vs) => ({
            id: vs.skill.id,
            categoryId: vs.skill.categoryId,
            name: vs.skill.name,
            description: vs.skill.description,
            sortOrder: vs.skill.sortOrder,
            createdAt: vs.skill.createdAt,
            categoryName: vs.skill.category.name,
            proficiencyLevel: vs.proficiencyLevel,
          })),
        }
      })
    }),

  getById: staffProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const found = await prisma.volunteer.findFirst({
        where: { id: input.id, deletedAt: null },
        include: {
          group: { select: { name: true } },
          skills: {
            include: { skill: { include: { category: true } } },
            orderBy: [
              { skill: { category: { sortOrder: 'asc' } } },
              { skill: { sortOrder: 'asc' } },
            ],
          },
          reviewer: { select: { id: true, name: true } },
          approvedViaInvite: approvedViaInviteSelect,
        },
      })

      const v = await applicantRunBy(context.access, found)
      const waiting = await waitingInvites([v.email])

      const emailHash = v.email ? hashEmail(v.email) : null
      const steps = await prisma.chapterAuditEvent.findMany({
        where: { targetVolunteerId: v.id, action: { in: [...APPLICATION_STEPS] } },
        include: { actor: { select: { id: true, name: true } } },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      })

      const previousRejections = emailHash
        ? await prisma.rejectedApplication.findMany({
            where: { emailHash },
            orderBy: { rejectedAt: 'desc' },
            select: { rejectedAt: true, adminNotes: true, applicantNotes: true },
          })
        : []

      return {
        id: v.id,
        name: v.name,
        email: v.email,
        bio: v.bio,
        applicationMessage: v.applicationMessage,
        approvalStatus: v.approvalStatus,
        createdAt: v.createdAt,
        rejectedAt: v.rejectedAt,
        anonymiseAt: v.rejectedAt
          ? new Date(v.rejectedAt.getTime() + APPLICATION_ANONYMISATION_MS).toISOString()
          : null,
        adminNotes: v.applicationAdminNotes,
        applicantNotes: v.applicationApplicantNotes,
        reviewer: v.reviewer ? { id: v.reviewer.id, name: v.reviewer.name } : null,
        ...inviteOrigin(v, waiting),
        /** Who took each step, oldest first; an actor whose account is gone is null. */
        trail: steps.map((e) => ({ id: e.id, action: e.action, at: e.createdAt, actor: e.actor })),
        previousRejections: previousRejections.map((r) => ({
          rejectedAt: r.rejectedAt,
          adminNotes: r.adminNotes,
          applicantNotes: r.applicantNotes,
        })),
        availabilityHoursPerWeek: v.availabilityHoursPerWeek,
        location: v.location,
        country: v.country,
        localGroup: v.group?.name ?? null,
        signalNumber: v.signalNumber,
        whatsappNumber: v.whatsappNumber,
        discordHandle: v.discordHandle,
        contactNotes: v.contactNotes,
        skills: v.skills.map((vs) => ({
          id: vs.skill.id,
          categoryId: vs.skill.categoryId,
          name: vs.skill.name,
          description: vs.skill.description,
          sortOrder: vs.skill.sortOrder,
          createdAt: vs.skill.createdAt,
          categoryName: vs.skill.category.name,
          proficiencyLevel: vs.proficiencyLevel,
        })),
      }
    }),

  action: staffProcedure
    .input(z.object({ id: z.number().int() }).merge(ApplicationActionSchema))
    .handler(async ({ input, context }) => {
      const admin = context.volunteer
      const { action, adminNotes: rawAdminNotes, applicantNotes: rawApplicantNotes } = input

      const adminNotes = rawAdminNotes !== null ? (rawAdminNotes ?? undefined) : undefined
      const applicantNotes =
        rawApplicantNotes !== null ? (rawApplicantNotes ?? undefined) : undefined

      const volunteer = await applicantRunBy(
        context.access,
        await prisma.volunteer.findFirst({
          where: { id: input.id, deletedAt: null },
          select: {
            id: true,
            name: true,
            email: true,
            emailConfirmed: true,
            approvalStatus: true,
            applicationAdminNotes: true,
            applicationApplicantNotes: true,
            nationalChapterId: true,
          },
        }),
      )

      if (action === 'update_notes') {
        await prisma.volunteer.update({
          where: { id: input.id },
          data: {
            ...(adminNotes !== undefined && { applicationAdminNotes: adminNotes }),
            ...(applicantNotes !== undefined && { applicationApplicantNotes: applicantNotes }),
          },
        })
        return { message: 'Notes updated' }
      }

      if (action === 'start_review') {
        if (
          volunteer.approvalStatus !== ApprovalStatus.pending &&
          volunteer.approvalStatus !== ApprovalStatus.under_review
        ) {
          throw new ORPCError('BAD_REQUEST', {
            message: `Cannot start review on a ${volunteer.approvalStatus} application`,
          })
        }
        await decide(volunteer, admin.id, ChapterAuditAction.APPLICATION_REVIEW_STARTED, {
          approvalStatus: ApprovalStatus.under_review,
          ...(adminNotes !== undefined && { applicationAdminNotes: adminNotes }),
          ...(applicantNotes !== undefined && { applicationApplicantNotes: applicantNotes }),
        })
        return { message: 'Review started' }
      }

      if (action === 'request_info') {
        if (
          volunteer.approvalStatus !== ApprovalStatus.pending &&
          volunteer.approvalStatus !== ApprovalStatus.under_review
        ) {
          throw new ORPCError('BAD_REQUEST', {
            message: `Cannot request info on a ${volunteer.approvalStatus} application`,
          })
        }
        await decide(volunteer, admin.id, ChapterAuditAction.APPLICATION_INFO_REQUESTED, {
          approvalStatus: ApprovalStatus.needs_info,
          ...(adminNotes !== undefined && { applicationAdminNotes: adminNotes }),
          ...(applicantNotes !== undefined && { applicationApplicantNotes: applicantNotes }),
        })
        if (volunteer.email) {
          const resolvedApplicantNotes =
            applicantNotes ?? volunteer.applicationApplicantNotes ?? undefined
          sendApplicationNeedsInfoEmail({
            to: volunteer.email,
            name: volunteer.name,
            applicantNotes: resolvedApplicantNotes,
          }).catch((e) => logger.error(e, '[APPLICATIONS] Needs-info email failed'))
        }
        return { message: 'More information requested' }
      }

      if (action === 'reopen') {
        if (volunteer.approvalStatus !== ApprovalStatus.rejected) {
          throw new ORPCError('BAD_REQUEST', {
            message: `Cannot reopen a ${volunteer.approvalStatus} application`,
          })
        }
        await decide(volunteer, admin.id, ChapterAuditAction.APPLICATION_REOPENED, {
          approvalStatus: ApprovalStatus.needs_info,
          rejectedAt: null,
          ...(adminNotes !== undefined && { applicationAdminNotes: adminNotes }),
          ...(applicantNotes !== undefined && { applicationApplicantNotes: applicantNotes }),
        })
        if (volunteer.email) {
          const resolvedApplicantNotes =
            applicantNotes ?? volunteer.applicationApplicantNotes ?? undefined
          sendApplicationReopenedEmail({
            to: volunteer.email,
            name: volunteer.name,
            applicantNotes: resolvedApplicantNotes,
          }).catch((e) => logger.error(e, '[APPLICATIONS] Reopened email failed'))
        }
        return { message: 'Application reopened' }
      }

      if (
        volunteer.approvalStatus !== ApprovalStatus.pending &&
        volunteer.approvalStatus !== ApprovalStatus.under_review &&
        volunteer.approvalStatus !== ApprovalStatus.needs_info
      ) {
        throw new ORPCError('BAD_REQUEST', {
          message: `Application already ${volunteer.approvalStatus}`,
        })
      }

      const newStatus = action === 'approve' ? ApprovalStatus.approved : ApprovalStatus.rejected

      await decide(
        volunteer,
        admin.id,
        action === 'approve'
          ? ChapterAuditAction.APPLICATION_APPROVED
          : ChapterAuditAction.APPLICATION_REJECTED,
        {
          approvalStatus: newStatus,
          ...(adminNotes !== undefined && { applicationAdminNotes: adminNotes }),
          ...(applicantNotes !== undefined && { applicationApplicantNotes: applicantNotes }),
          ...(action === 'reject' && { rejectedAt: new Date() }),
        },
      )

      if (volunteer.email) {
        const resolvedApplicantNotes =
          applicantNotes ?? volunteer.applicationApplicantNotes ?? undefined
        if (action === 'approve') {
          sendApplicationApprovedEmail({ to: volunteer.email, name: volunteer.name }).catch((e) =>
            logger.error(e, '[APPLICATIONS] Approved email failed'),
          )
        } else {
          sendApplicationRejectedEmail({
            to: volunteer.email,
            name: volunteer.name,
            applicantNotes: resolvedApplicantNotes,
          }).catch((e) => logger.error(e, '[APPLICATIONS] Rejected email failed'))
        }
      }

      if (action === 'approve') {
        await createNotification(
          volunteer.id,
          'application_approved',
          'Approved: welcome to Action Hub',
          'Next: confirm your email and pick a first task.',
          volunteer.emailConfirmed ? '/projects' : '/verify-email',
        )
      }

      await clearNotifications('new_volunteer_signup', input.id)

      const label = action === 'approve' ? 'approved' : action === 'reject' ? 'rejected' : 'started'
      return { message: `Application ${label}` }
    }),
}
