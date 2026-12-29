import { prisma } from '@/lib/prisma'
import { staffProcedure } from '../../procedures'
import { chapterFilter } from '@/lib/chapter-access-server'
import {
  ProjectReach,
  ProjectStatus,
  TemplateSourceType,
  WorkItemType,
  ApprovalStatus,
} from '@/generated/prisma/enums'
import { ADMIN_NOTIFICATION_TYPES } from '@/lib/admin-notifications'
import { findDuplicatePairs } from '@/lib/duplicate-accounts'
import type { ChapterAccess } from '@/lib/chapter-access'
import { ADVERTISABLE_STATUSES } from '@/lib/project-status'
import { NOT_STANDING } from '@/lib/requests'
import { templateReach } from '@/lib/template-porting'

/** Whether a template's structure does not say if its projects are online or in person. */
function unsetTemplate(structure: string): boolean {
  try {
    return templateReach(JSON.parse(structure)) === ProjectReach.COUNTRY_WIDE
  } catch {
    // Unreadable: nothing to mark, and it cannot be used anyway.
    return false
  }
}

/**
 * The live projects and templates still saying only "across the country", which the caller can
 * mark online or in person: their chapter's projects, or for a global admin everyone's; the
 * templates they made, or for a global admin all of them.
 */
async function unplaced(access: ChapterAccess, volunteerId: number) {
  const [projects, templates] = await Promise.all([
    prisma.workItem.findMany({
      where: {
        type: WorkItemType.PROJECT,
        ...NOT_STANDING,
        reach: ProjectReach.COUNTRY_WIDE,
        status: { in: ADVERTISABLE_STATUSES as ProjectStatus[] },
        nationalChapterId: chapterFilter(access),
      },
      select: {
        id: true,
        title: true,
        nationalChapterId: true,
        chapter: { select: { name: true } },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
    prisma.template.findMany({
      where: {
        isArchived: false,
        sourceType: TemplateSourceType.PROJECT,
        ...(access.globalAdmin ? {} : { createdById: volunteerId }),
      },
      select: { id: true, title: true, structure: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    }),
  ])
  return {
    projects: projects.map((p) => ({
      id: p.id,
      title: p.title,
      nationalChapterId: p.nationalChapterId,
      chapterName: p.chapter?.name ?? null,
    })),
    templates: templates
      .filter((t) => unsetTemplate(t.structure))
      .map((t) => ({ id: t.id, title: t.title })),
  }
}

export const adminOverviewRouter = {
  /** What waits on the caller: their chapter's, or for a global admin, everyone's. */
  counts: staffProcedure.handler(async ({ context }) => {
    const nationalChapterId = chapterFilter(context.access)
    const [
      pendingTriage,
      pendingApplications,
      openBugReports,
      unreadNotifications,
      possibleDuplicates,
      unplacedProjects,
    ] = await Promise.all([
      prisma.workItem.count({
        where: {
          type: WorkItemType.PROJECT,
          status: { in: [ProjectStatus.pending_review, ProjectStatus.needs_discussion] },
          nationalChapterId,
        },
      }),
      prisma.volunteer.count({
        where: {
          approvalStatus: { in: [ApprovalStatus.pending, ApprovalStatus.under_review] },
          deletedAt: null,
          nationalChapterId,
        },
      }),
      // Bug reports are the global admins'.
      context.access.globalAdmin
        ? prisma.bugReport.count({ where: { status: { in: ['open', 'in_progress'] } } })
        : 0,
      prisma.notification.count({
        where: {
          volunteerId: context.volunteer.id,
          readAt: null,
          type: { in: ADMIN_NOTIFICATION_TYPES },
        },
      }),
      // So are accounts that look like one person.
      context.access.globalAdmin ? findDuplicatePairs().then((pairs) => pairs.length) : 0,
      unplaced(context.access, context.volunteer.id).then(
        (u) => u.projects.length + u.templates.length,
      ),
    ])

    return {
      pendingTriage,
      pendingApplications,
      openBugReports,
      unreadNotifications,
      possibleDuplicates,
      unplacedProjects,
    }
  }),

  /** Projects and templates to mark online or in person (`unplaced`). */
  unplaced: staffProcedure.handler(({ context }) => unplaced(context.access, context.volunteer.id)),
}
