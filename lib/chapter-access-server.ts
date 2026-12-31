import { Prisma, type Volunteer } from '@/generated/prisma/client'
import { ApprovalStatus, GlobalRoleKind } from '@/generated/prisma/enums'
import { adminEmails, isSuperAdmin } from './auth'
import { NO_ACCESS, canAppointDeputies, type ChapterAccess } from './chapter-access'
import { prisma } from './prisma'

type AccessSubject = Pick<Volunteer, 'id' | 'email' | 'emailConfirmed' | 'isAdmin'>

/**
 * A staff role counts only in the chapter the person belongs to; appointing and transferring
 * keep the two together, and a row that has drifted apart grants nothing.
 */
export async function loadAccess(
  volunteer: AccessSubject | null,
  db: Pick<typeof prisma, 'volunteer'> = prisma,
): Promise<ChapterAccess> {
  if (!volunteer) return NO_ACCESS
  const row = await db.volunteer.findUnique({
    where: { id: volunteer.id },
    select: {
      nationalChapterId: true,
      approvalStatus: true,
      emailConfirmed: true,
      ledChapter: { select: { id: true } },
      chapterDeputyRole: { select: { nationalChapterId: true } },
      coordinatorRole: { select: { id: true } },
      globalRoles: { select: { role: true } },
    },
  })
  const chapterId = row?.nationalChapterId ?? null
  const role =
    chapterId === null
      ? null
      : row?.ledChapter?.id === chapterId
        ? 'LEAD'
        : row?.chapterDeputyRole?.nationalChapterId === chapterId
          ? 'DEPUTY'
          : null
  return {
    globalAdmin: Boolean(volunteer.isAdmin) && isSuperAdmin(volunteer),
    chapterId,
    role,
    coordinator: Boolean(row?.coordinatorRole),
    // Held only while the account is one a global admin could still appoint: a changed address
    // proves nobody until it is confirmed.
    organiser: Boolean(
      row?.approvalStatus === ApprovalStatus.approved &&
      row.emailConfirmed &&
      row.globalRoles.some((r) => r.role === GlobalRoleKind.COMMUNITY_ORGANISER),
    ),
  }
}

/** A requested chapter: an id, the holding pool, or (undefined) every chapter. */
export type ChapterSelection = number | 'pool' | undefined

/**
 * The `nationalChapterId` a query matches. Everyone but a global admin is held to their own
 * chapter, whatever they ask for; a global admin gets what they ask for. Undefined matches all.
 * `acrossChapters` widens who gets their choice, as the directory does for coordinators.
 */
export function chapterFilter(
  access: ChapterAccess,
  requested?: ChapterSelection,
  acrossChapters = access.globalAdmin,
): number | null | undefined {
  if (!acrossChapters) return access.chapterId
  return requested === 'pool' ? null : requested
}

/**
 * A global admin's narrowing of a project list to one chapter or the pool; null when there is
 * none. Everyone else's lists are held to their own chapter by the project scope rule already.
 */
export function chapterNarrowing(
  access: ChapterAccess,
  requested: ChapterSelection,
): { nationalChapterId: number | null } | null {
  if (!access.globalAdmin || requested === undefined) return null
  return { nationalChapterId: requested === 'pool' ? null : requested }
}

/** `chapterNarrowing` as a raw SQL condition on `work_items`. */
export function chapterNarrowingSql(
  access: ChapterAccess,
  requested: ChapterSelection,
): Prisma.Sql | null {
  const narrowing = chapterNarrowing(access, requested)
  if (!narrowing) return null
  return narrowing.nationalChapterId === null
    ? Prisma.sql`national_chapter_id IS NULL`
    : Prisma.sql`national_chapter_id = ${narrowing.nationalChapterId}`
}

/** The live accounts of a chapter's lead and deputies. */
export async function chapterStaffIds(chapterId: number): Promise<number[]> {
  const chapter = await prisma.nationalChapter.findUnique({
    where: { id: chapterId },
    select: {
      lead: { select: { id: true, deletedAt: true } },
      deputies: { select: { volunteer: { select: { id: true, deletedAt: true } } } },
    },
  })
  const staff = [chapter?.lead, ...(chapter?.deputies.map((d) => d.volunteer) ?? [])]
  return staff.flatMap((s) => (s && !s.deletedAt ? [s.id] : []))
}

/**
 * Who looks after something in `chapterId`: its lead and deputies, or the global admins for the
 * holding pool and for a chapter with no staff.
 */
export async function chapterCarers(chapterId: number | null): Promise<number[]> {
  const staff = chapterId === null ? [] : await chapterStaffIds(chapterId)
  return staff.length ? staff : globalAdminIds()
}

export async function globalAdminIds(): Promise<number[]> {
  const admins = await prisma.volunteer.findMany({
    where: globalAdminWhere(),
    select: { id: true },
  })
  return admins.map((a) => a.id)
}

/** The live, confirmed accounts whose address is in ADMIN_EMAILS. */
export function globalAdminWhere(): Prisma.VolunteerWhereInput {
  return {
    deletedAt: null,
    emailConfirmed: true,
    OR: adminEmails().map((email) => ({ email: { equals: email, mode: 'insensitive' as const } })),
  }
}

/**
 * Whether `target` stands above the caller in running their chapter, so the caller may not act
 * on them: a global admin (an address in ADMIN_EMAILS) over anyone but another global admin, and
 * a chapter's lead over its deputies. Who may act on a member at all is still `canAdminChapter`.
 * Pass `chapterLeadId` when the target's chapter is already read, to save reading it again.
 */
export async function outranks(
  access: ChapterAccess,
  target: Pick<Volunteer, 'id' | 'email' | 'emailConfirmed' | 'nationalChapterId'>,
  chapterLeadId?: number | null,
): Promise<boolean> {
  if (access.globalAdmin) return false
  if (isSuperAdmin(target)) return true
  if (access.role !== 'DEPUTY' || target.nationalChapterId === null) return false
  const leadId =
    chapterLeadId !== undefined
      ? chapterLeadId
      : (
          await prisma.nationalChapter.findUnique({
            where: { id: target.nationalChapterId },
            select: { leadId: true },
          })
        )?.leadId
  return leadId === target.id
}

/** The chapter role a volunteer holds, said as a sentence, or null. */
export async function staffRoleOf(volunteerId: number): Promise<string | null> {
  const led = await prisma.nationalChapter.findUnique({ where: { leadId: volunteerId } })
  if (led) return `leads the ${led.name} chapter`
  const deputy = await prisma.chapterDeputy.findUnique({
    where: { volunteerId },
    include: { chapter: { select: { name: true } } },
  })
  return deputy ? `is a deputy of the ${deputy.chapter.name} chapter` : null
}

/**
 * Whether `access` may take someone out of the staff role they hold: a lead only by a global
 * admin, who appoints leads; a deputy by their lead or a global admin, who appoint deputies.
 * Anyone with no staff role may be moved by whoever may move them at all.
 */
export async function mayUnseat(
  access: ChapterAccess,
  member: { id: number; nationalChapterId: number | null },
): Promise<boolean> {
  if (access.globalAdmin || member.nationalChapterId === null) return true
  const chapter = await prisma.nationalChapter.findUnique({
    where: { id: member.nationalChapterId },
    select: { leadId: true, deputies: { where: { volunteerId: member.id }, select: { id: true } } },
  })
  if (chapter?.leadId === member.id) return false
  return !chapter?.deputies.length || canAppointDeputies(access, member.nationalChapterId)
}
