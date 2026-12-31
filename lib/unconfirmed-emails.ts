import { GLOBAL_ROLE_NAMES } from './global-roles'
import { prisma } from '@/lib/prisma'
import type { TeamRole } from '@/lib/team-access'
import { DIRECTORY_PAGE_SIZE } from '@/lib/pagination'
import { TERMINAL_STATUSES, UNAPPROVED_STATUSES } from '@/lib/project-status'
import {
  ApprovalStatus,
  InterestStatus,
  QuickTaskStatus,
  TaskStatus,
  WorkItemType,
} from '@/generated/prisma/enums'

/** Approved and not yet finished: live work, not a draft or something done or put away. */
const OPEN_PROJECT = { notIn: [...UNAPPROVED_STATUSES, ...TERMINAL_STATUSES] }
/** An unfinished task on a live project. */
const OPEN_TASK = {
  type: WorkItemType.TASK,
  status: { not: TaskStatus.completed },
  parent: { status: OPEN_PROJECT },
}
const OPEN_QUICK_TASK = {
  type: WorkItemType.QUICK_TASK,
  status: { not: QuickTaskStatus.completed },
}

export type ProjectPart = { id: number; title: string; role: 'Owner' | 'Deputy' | 'Member' }

export type UnconfirmedAccount = {
  id: number
  name: string
  email: string | null
  chapter: string | null
  joinedAt: Date | null
  lastActiveAt: Date | null
  /** Open tasks and quick tasks they hold. */
  tasksLeading: number
  tasksHelping: number
  projects: ProjectPart[]
  teams: { id: number; name: string; role: TeamRole }[]
  /** Chapter lead or deputy, coordinator, organiser, Global Onboarding. */
  roles: string[]
}

const ONBOARDING_ROLES = {
  LEAD: 'Onboarding lead',
  DEPUTY: 'Onboarding deputy',
  MEMBER: 'Onboarding member',
}

// No global admin is exempt here: an ADMIN_EMAILS address counts as admin only once confirmed
// (isSuperAdmin, lib/auth.ts).
const UNCONFIRMED = {
  approvalStatus: ApprovalStatus.approved,
  emailConfirmed: false,
  deletedAt: null,
  suspendedAt: null,
  mergedIntoId: null,
}

/**
 * Approved, live accounts whose email is not confirmed, and what they are part of: who a
 * confirmed-email requirement would stop. Most recently active first, then by id, so pages of an unchanged list never overlap; one page at a time.
 */
export async function unconfirmedAccounts({
  limit = DIRECTORY_PAGE_SIZE,
  offset = 0,
}: { limit?: number; offset?: number } = {}): Promise<{
  total: number
  people: UnconfirmedAccount[]
}> {
  const total = await prisma.volunteer.count({ where: UNCONFIRMED })
  const people = await prisma.volunteer.findMany({
    where: UNCONFIRMED,
    take: limit,
    skip: offset,
    orderBy: [{ lastActiveAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      email: true,
      createdAt: true,
      lastActiveAt: true,
      chapter: { select: { name: true } },
      workItemsAssigned: {
        where: {
          OR: [OPEN_TASK, OPEN_QUICK_TASK, { type: WorkItemType.PROJECT, status: OPEN_PROJECT }],
        },
        select: { id: true, type: true, title: true },
      },
      workItemInterests: {
        where: {
          status: InterestStatus.accepted,
          OR: [
            { workItem: OPEN_TASK },
            { workItem: { type: WorkItemType.PROJECT, status: OPEN_PROJECT } },
          ],
        },
        select: { workItem: { select: { id: true, type: true, title: true } } },
      },
      deputyRoles: {
        where: { project: { status: OPEN_PROJECT } },
        select: { project: { select: { id: true, title: true } } },
      },
      teamMemberships: {
        select: { role: true, team: { select: { id: true, name: true } } },
        orderBy: { team: { name: 'asc' } },
      },
      ledChapter: { select: { name: true } },
      chapterDeputyRole: { select: { chapter: { select: { name: true } } } },
      coordinatorRole: { select: { id: true } },
      globalRoles: { select: { role: true } },
      onboardingMember: { select: { role: true } },
    },
  })

  return {
    total,
    people: people.map((p) => {
      const projects = new Map<number, ProjectPart>()
      const add = (id: number, title: string, role: ProjectPart['role']) => {
        if (!projects.has(id)) projects.set(id, { id, title, role })
      }
      for (const item of p.workItemsAssigned) {
        if (item.type === WorkItemType.PROJECT) add(item.id, item.title, 'Owner')
      }
      for (const { project } of p.deputyRoles) add(project.id, project.title, 'Deputy')
      for (const { workItem } of p.workItemInterests) {
        if (workItem.type === WorkItemType.PROJECT) add(workItem.id, workItem.title, 'Member')
      }

      const roles: string[] = []
      if (p.ledChapter) roles.push(`${p.ledChapter.name} lead`)
      if (p.chapterDeputyRole) roles.push(`${p.chapterDeputyRole.chapter.name} deputy`)
      if (p.coordinatorRole) roles.push('Coordinator')
      for (const { role } of p.globalRoles) roles.push(GLOBAL_ROLE_NAMES[role])
      if (p.onboardingMember) roles.push(ONBOARDING_ROLES[p.onboardingMember.role])

      return {
        id: p.id,
        name: p.name,
        email: p.email,
        chapter: p.chapter?.name ?? null,
        joinedAt: p.createdAt,
        lastActiveAt: p.lastActiveAt,
        tasksLeading: p.workItemsAssigned.filter((i) => i.type !== WorkItemType.PROJECT).length,
        tasksHelping: p.workItemInterests.filter((i) => i.workItem.type === WorkItemType.TASK)
          .length,
        projects: [...projects.values()],
        teams: p.teamMemberships.map((m) => ({
          id: m.team.id,
          name: m.team.name,
          role: m.role,
        })),
        roles,
      }
    }),
  }
}
