import { prisma } from '@/lib/prisma'
import {
  ApprovalStatus,
  InterestStatus,
  ProjectStatus,
  TaskStatus,
  WorkItemType,
} from '@/generated/prisma/enums'

/** Projects still under way: what someone is part of, as opposed to done or put away. */
const OPEN_PROJECT = { notIn: [ProjectStatus.completed, ProjectStatus.archived] }
const OPEN_TASK = { not: TaskStatus.completed }

export type ProjectPart = { id: number; title: string; role: 'Owner' | 'Deputy' | 'Member' }

export type UnconfirmedAccount = {
  id: number
  name: string
  email: string | null
  chapter: string | null
  joinedAt: Date | null
  lastActiveAt: Date | null
  lastSignInAt: Date | null
  tasksLeading: number
  tasksHelping: number
  projects: ProjectPart[]
  teams: { id: number; name: string; leader: boolean }[]
  /** Chapter lead or deputy, coordinator, Global Onboarding. */
  roles: string[]
}

const ONBOARDING_ROLES = {
  LEAD: 'Onboarding lead',
  DEPUTY: 'Onboarding deputy',
  MEMBER: 'Onboarding member',
}

/**
 * Approved, live accounts whose email is not confirmed, and what they are part of: who a
 * confirmed-email requirement would stop. Most recently active first. Read only.
 */
export async function unconfirmedAccounts(): Promise<UnconfirmedAccount[]> {
  const people = await prisma.volunteer.findMany({
    where: {
      approvalStatus: ApprovalStatus.approved,
      emailConfirmed: false,
      deletedAt: null,
      suspendedAt: null,
      mergedIntoId: null,
    },
    orderBy: [{ lastActiveAt: { sort: 'desc', nulls: 'last' } }, { id: 'asc' }],
    select: {
      id: true,
      name: true,
      email: true,
      createdAt: true,
      lastActiveAt: true,
      chapter: { select: { name: true } },
      sessions: { select: { createdAt: true }, orderBy: { createdAt: 'desc' }, take: 1 },
      workItemsAssigned: {
        where: {
          OR: [
            { type: WorkItemType.TASK, status: OPEN_TASK },
            { type: WorkItemType.PROJECT, status: OPEN_PROJECT },
          ],
        },
        select: { id: true, type: true, title: true },
      },
      workItemInterests: {
        where: {
          status: InterestStatus.accepted,
          OR: [
            { workItem: { type: WorkItemType.TASK, status: OPEN_TASK } },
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
      onboardingMember: { select: { role: true } },
    },
  })

  return people.map((p) => {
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
    if (p.onboardingMember) roles.push(ONBOARDING_ROLES[p.onboardingMember.role])

    return {
      id: p.id,
      name: p.name,
      email: p.email,
      chapter: p.chapter?.name ?? null,
      joinedAt: p.createdAt,
      lastActiveAt: p.lastActiveAt,
      lastSignInAt: p.sessions[0]?.createdAt ?? null,
      tasksLeading: p.workItemsAssigned.filter((i) => i.type === WorkItemType.TASK).length,
      tasksHelping: p.workItemInterests.filter((i) => i.workItem.type === WorkItemType.TASK).length,
      projects: [...projects.values()],
      teams: p.teamMemberships.map((m) => ({
        id: m.team.id,
        name: m.team.name,
        leader: m.role === 'leader',
      })),
      roles,
    }
  })
}
