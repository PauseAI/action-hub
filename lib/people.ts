import { prisma } from './prisma'
import { isSuperAdmin } from './auth'
import { canAdminChapter, inChapter, type ChapterAccess } from './chapter-access'
import { contactRelations, projectIdsOf, seesFullProfile } from './contact'
import { profilePictureUrl } from './profile-picture'
import { TEAM_RUNNER_ROLES } from './team-access'
import {
  ApprovalStatus,
  InterestStatus,
  TeamJoinRequestStatus,
  WorkItemType,
} from '@/generated/prisma/enums'

/** The interests that still tie a volunteer to a project. */
const LIVE_INTEREST = {
  notIn: [
    InterestStatus.declined,
    InterestStatus.withdrawn,
    InterestStatus.removed,
    InterestStatus.cancelled,
  ],
}

/**
 * Which of `targetIds` the viewer may open the profile of, in a few queries for a whole list.
 *
 * A global admin sees everyone, and a coordinator every approved volunteer. Otherwise someone in another chapter is out of
 * sight, unless the two already work together on a project from before chapters. A profile hidden
 * from the public directory is still visible to:
 *  - the volunteer themselves
 *  - the staff of the volunteer's chapter
 *  - the owner of a project the volunteer holds a task on or has a live interest in, and the
 *    leader of a team the volunteer is in or has applied to, so they can assess the volunteer's
 *    skills before accepting them
 *  - anyone who may contact them (lib/contact.ts)
 * A suspended account is seen only by its chapter's staff and global admins; an applicant not
 * yet approved, by those and themselves.
 */
export async function viewableVolunteers(
  viewer: { id: number },
  access: ChapterAccess,
  targetIds: number[],
): Promise<Set<number>> {
  const ids = [...new Set(targetIds)]
  const found = await prisma.volunteer.findMany({
    where: { id: { in: ids }, deletedAt: null },
    select: {
      id: true,
      nationalChapterId: true,
      consentMakeProfileVisibleInDirectory: true,
      approvalStatus: true,
      suspendedAt: true,
    },
  })
  const rows = found.filter(
    (v) =>
      canAdminChapter(access, v.nationalChapterId) ||
      (!v.suspendedAt && (v.id === viewer.id || v.approvalStatus === ApprovalStatus.approved)),
  )
  const viewable = new Set<number>()
  const others = rows.filter((v) => {
    if (v.id === viewer.id || seesFullProfile(access, v)) viewable.add(v.id)
    return !viewable.has(v.id)
  })
  if (others.length === 0) return viewable

  const outside = others.filter((v) => !inChapter(access, v.nationalChapterId)).map((v) => v.id)
  const projects = outside.length > 0 ? await projectIdsOf([viewer.id, ...outside]) : null
  const inSight = others.filter((v) => {
    if (inChapter(access, v.nationalChapterId)) return true
    const mine = projects?.get(viewer.id) as Set<number>
    return [...(projects?.get(v.id) as Set<number>)].some((p) => mine.has(p))
  })

  const hidden: number[] = []
  for (const v of inSight) {
    if (v.consentMakeProfileVisibleInDirectory || canAdminChapter(access, v.nationalChapterId)) {
      viewable.add(v.id)
    } else hidden.push(v.id)
  }
  if (hidden.length === 0) return viewable

  const ownedProject = { type: WorkItemType.PROJECT, assigneeId: viewer.id }
  const runTeam = {
    members: { some: { volunteerId: viewer.id, role: { in: TEAM_RUNNER_ROLES } } },
  }
  const [tasks, interests, memberships, joinRequests, relations] = await Promise.all([
    prisma.workItem.findMany({
      where: { type: WorkItemType.TASK, assigneeId: { in: hidden }, parent: ownedProject },
      select: { assigneeId: true },
    }),
    prisma.workItemInterest.findMany({
      where: { volunteerId: { in: hidden }, status: LIVE_INTEREST, workItem: ownedProject },
      select: { volunteerId: true },
    }),
    prisma.teamMembership.findMany({
      where: { volunteerId: { in: hidden }, team: runTeam },
      select: { volunteerId: true },
    }),
    prisma.teamJoinRequest.findMany({
      where: {
        volunteerId: { in: hidden },
        status: { not: TeamJoinRequestStatus.declined },
        team: runTeam,
      },
      select: { volunteerId: true },
    }),
    contactRelations(viewer, access, hidden),
  ])
  for (const t of tasks) viewable.add(t.assigneeId as number)
  for (const row of [...interests, ...memberships, ...joinRequests]) viewable.add(row.volunteerId)
  for (const id of hidden) if (relations.reachable.has(id)) viewable.add(id)
  return viewable
}

/** The badge a person carries for running something: the whole platform, or a chapter. */
export type StaffRole = 'admin' | 'lead' | 'deputy'

export type PersonInfo = {
  id: number
  canView: boolean
  role: StaffRole | null
  /** The chapter a lead or deputy runs, and its country as the Country table stores it. */
  chapter: { name: string; country: string } | null
  /** Where their profile picture is served, or null to show initials. */
  picture: string | null
  /** Suspended, said only as "inactive" so whoever works with them knows to reassign. */
  inactive: boolean
}

/** What a name shown to the viewer links to and is badged with, for each of `targetIds`. */
export async function peopleInfo(
  viewer: { id: number },
  access: ChapterAccess,
  targetIds: number[],
): Promise<PersonInfo[]> {
  const ids = [...new Set(targetIds)]
  const [viewable, rows] = await Promise.all([
    viewableVolunteers(viewer, access, ids),
    prisma.volunteer.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: {
        id: true,
        email: true,
        emailConfirmed: true,
        isAdmin: true,
        nationalChapterId: true,
        ledChapter: { select: { id: true, name: true, country: true } },
        chapterDeputyRole: {
          select: { chapter: { select: { id: true, name: true, country: true } } },
        },
        profilePicture: { select: { publicId: true } },
        suspendedAt: true,
      },
    }),
  ])
  const byId = new Map(rows.map((v) => [v.id, v]))
  return ids.map((id) => {
    const v = byId.get(id)
    const info: PersonInfo = {
      id,
      canView: viewable.has(id),
      role: null,
      chapter: null,
      picture: null,
      inactive: false,
    }
    if (!v) return info
    info.inactive = v.suspendedAt !== null
    // A face is shown only to whoever may open the profile it belongs to.
    if (v.profilePicture && info.canView)
      info.picture = profilePictureUrl(v.profilePicture.publicId)
    // As in loadAccess, a staff role counts only in the chapter the person belongs to.
    const deputyOf = v.chapterDeputyRole?.chapter
    if (v.isAdmin && isSuperAdmin(v)) info.role = 'admin'
    else if (v.ledChapter && v.ledChapter.id === v.nationalChapterId) {
      info.role = 'lead'
      info.chapter = { name: v.ledChapter.name, country: v.ledChapter.country }
    } else if (deputyOf && deputyOf.id === v.nationalChapterId) {
      info.role = 'deputy'
      info.chapter = { name: deputyOf.name, country: deputyOf.country }
    }
    return info
  })
}
