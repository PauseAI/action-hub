import { prisma } from '@/lib/prisma'
import { hashPassword } from '@/lib/auth'
import { ApprovalStatus, WorkItemType, ProjectStatus } from '@/generated/prisma/enums'
import type { Prisma } from '@/generated/prisma/client'
import { globalAdminEmail } from './admin-emails'
import { requestsProjectFor } from '@/lib/requests'
import { UNAPPROVED_STATUSES } from '@/lib/project-status'

let seq = 0
export const nextSeq = () => ++seq

export const TEST_PASSWORD = 'correct-horse-battery'
// PBKDF2 is deliberately slow, and every volunteer shares the password, so hash it once per file.
let testPasswordHash: string | undefined
const hashedTestPassword = () => (testPasswordHash ??= hashPassword(TEST_PASSWORD))

/** An approved, email-confirmed volunteer. Pass overrides to make an admin, a pending one, etc. */
export async function createVolunteer(
  overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {},
) {
  const n = nextSeq()
  return prisma.volunteer.create({
    data: {
      name: `Volunteer ${n}`,
      email: `volunteer${n}@example.com`,
      bio: 'A test volunteer with a bio long enough to pass validation.',
      passwordHash: hashedTestPassword(),
      approvalStatus: ApprovalStatus.approved,
      emailConfirmed: true,
      consentMakeProfileVisibleInDirectory: true,
      consentContactableByProjectOwners: true,
      ...overrides,
    },
  })
}

let adminSeq = 0
/** A global admin: an address listed in ADMIN_EMAILS (see test/setup-db.ts). */
export const createAdmin = (overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {}) =>
  createVolunteer({ isAdmin: true, email: globalAdminEmail(adminSeq++), ...overrides })

let superSeq = 0
/** A global admin at admin@example.com, admin1@example.com and so on. */
export const createSuperAdmin = (overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {}) =>
  createAdmin({ email: `admin${superSeq++ || ''}@example.com`, ...overrides })

export async function createProject(overrides: Partial<Prisma.WorkItemUncheckedCreateInput> = {}) {
  const n = nextSeq()
  const status = overrides.status ?? ProjectStatus.ready
  return prisma.workItem.create({
    data: {
      type: WorkItemType.PROJECT,
      status,
      title: `Project ${n}`,
      description: 'A test project',
      // An approved project is planned unless the test puts it in Planning (`plannedAt: null`).
      plannedAt: UNAPPROVED_STATUSES.includes(status) ? null : new Date(),
      ...overrides,
    },
  })
}

export async function createTask(
  parentId: number,
  overrides: Partial<Prisma.WorkItemUncheckedCreateInput> = {},
) {
  const n = nextSeq()
  return prisma.workItem.create({
    data: {
      type: WorkItemType.TASK,
      status: 'not_started',
      title: `Task ${n}`,
      parentId,
      ...overrides,
    },
  })
}

/** A request for help in `chapterId`'s standing project (null: Global requests). */
export async function createRequest(
  chapterId: number | null,
  overrides: Partial<Prisma.WorkItemUncheckedCreateInput> = {},
) {
  const project = await prisma.$transaction((tx) => requestsProjectFor(tx, chapterId))
  return createTask(project.id, overrides)
}

export async function createQuickTask(
  overrides: Partial<Prisma.WorkItemUncheckedCreateInput> = {},
) {
  const n = nextSeq()
  return prisma.workItem.create({
    data: {
      type: WorkItemType.QUICK_TASK,
      status: 'open',
      title: `Quick task ${n}`,
      description: 'A quick task',
      ...overrides,
    },
  })
}

export async function createSkill(overrides: Partial<Prisma.SkillUncheckedCreateInput> = {}) {
  const n = nextSeq()
  const category =
    overrides.categoryId !== undefined
      ? null
      : await prisma.skillCategory.create({ data: { name: `Category ${n}` } })
  return prisma.skill.create({
    data: { name: `Skill ${n}`, categoryId: category?.id ?? overrides.categoryId!, ...overrides },
  })
}

export async function createTeam(overrides: Partial<Prisma.TeamUncheckedCreateInput> = {}) {
  const n = nextSeq()
  return prisma.team.create({ data: { name: `Team ${n}`, ...overrides } })
}

export function createMeeting(
  teamId: number,
  overrides: Partial<Prisma.MeetingUncheckedCreateInput> = {},
) {
  const n = nextSeq()
  return prisma.meeting.create({
    data: { teamId, title: `Meeting ${n}`, startsAt: new Date(), ...overrides },
  })
}

/** A local group, by default in the UK chapter, which is made if it does not exist. */
export async function createLocalGroup(
  overrides: Partial<Prisma.LocalGroupUncheckedCreateInput> = {},
) {
  const n = nextSeq()
  const country = overrides.country ?? 'UK'
  const nationalChapterId = overrides.nationalChapterId ?? (await chapterFor(country)).id
  return prisma.localGroup.create({
    data: { name: `Group ${n}`, ...overrides, country, nationalChapterId },
  })
}

/** The chapter for a country, made if it does not exist yet, as is a country not listed. */
export async function chapterFor(country: string) {
  const { name } = await prisma.country.upsert({
    where: { code: country },
    update: {},
    create: { code: country, name: country },
  })
  return prisma.nationalChapter.upsert({
    where: { country },
    update: {},
    create: { country, name },
  })
}

/** A national chapter for a listed country that has none yet. */
export async function createChapter(
  overrides: Partial<Prisma.NationalChapterUncheckedCreateInput> = {},
) {
  const taken = new Set(
    (await prisma.nationalChapter.findMany({ select: { country: true } })).map((c) => c.country),
  )
  const listed = (
    await prisma.country.findMany({ where: { enabled: true }, orderBy: { name: 'asc' } })
  ).find((c) => !taken.has(c.code))
  if (!listed) throw new Error('createChapter: every enabled country already has a chapter')
  return prisma.nationalChapter.create({
    data: { country: listed.code, name: listed.name, ...overrides },
  })
}

/** A volunteer who belongs to `chapter`, with their country set to match. */
export const createMember = (
  chapter: { id: number; country: string },
  overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {},
) => createVolunteer({ nationalChapterId: chapter.id, country: chapter.country, ...overrides })

/** A member made the chapter's lead. */
export async function createChapterLead(
  chapter: { id: number; country: string },
  overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {},
) {
  const lead = await createMember(chapter, overrides)
  await prisma.nationalChapter.update({ where: { id: chapter.id }, data: { leadId: lead.id } })
  return lead
}

/** A member made one of the chapter's deputies. */
export async function createChapterDeputy(
  chapter: { id: number; country: string },
  overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {},
) {
  const deputy = await createMember(chapter, overrides)
  await prisma.chapterDeputy.create({
    data: { nationalChapterId: chapter.id, volunteerId: deputy.id },
  })
  return deputy
}

/** A pending invite to be a deputy of a new chapter, unless the overrides say otherwise. */
export async function createStaffInvite(
  overrides: Partial<Prisma.AdminInviteUncheckedCreateInput> &
    Pick<Prisma.AdminInviteUncheckedCreateInput, 'email' | 'invitedById'>,
) {
  const n = nextSeq()
  const nationalChapterId =
    overrides.nationalChapterId === undefined
      ? (await createChapter()).id
      : overrides.nationalChapterId
  return prisma.adminInvite.create({
    data: {
      inviteToken: `invite-token-${n}`,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      role: 'DEPUTY',
      ...overrides,
      nationalChapterId,
    },
  })
}

/** Two volunteers who have accepted a contact request, so they may message each other. */
export function connect(a: { id: number }, b: { id: number }) {
  return prisma.contactRequest.create({
    data: {
      fromVolunteerId: a.id,
      toVolunteerId: b.id,
      message: 'We met at a meeting and would like to talk.',
      status: 'accepted',
      respondedAt: new Date(),
    },
  })
}

/** A volunteer made a coordinator, in `chapter` when one is given and the pool otherwise. */
export async function createCoordinator(
  chapter?: { id: number; country: string },
  overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {},
) {
  const coordinator = chapter
    ? await createMember(chapter, overrides)
    : await createVolunteer(overrides)
  await prisma.coordinator.create({ data: { volunteerId: coordinator.id, remit: 'Media' } })
  return coordinator
}

/** A volunteer made a Global community organiser, in `chapter` when given and the pool otherwise. */
export async function createOrganiser(
  chapter?: { id: number; country: string },
  overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {},
) {
  const organiser = chapter
    ? await createMember(chapter, overrides)
    : await createVolunteer(overrides)
  await prisma.globalRole.create({
    data: { volunteerId: organiser.id, role: 'COMMUNITY_ORGANISER' },
  })
  return organiser
}

/** A volunteer on the Global Onboarding team. */
export async function createOnboardingMember(
  role: 'LEAD' | 'DEPUTY' | 'MEMBER' = 'MEMBER',
  overrides: Partial<Prisma.VolunteerUncheckedCreateInput> = {},
) {
  const volunteer = await createVolunteer(overrides)
  await prisma.onboardingMember.create({ data: { volunteerId: volunteer.id, role } })
  return volunteer
}

/** An onboarding call, a week from now unless `startsAt` says otherwise. */
export function createOnboardingCall(
  overrides: Partial<Prisma.OnboardingCallUncheckedCreateInput> = {},
) {
  return prisma.onboardingCall.create({
    data: {
      name: 'Call B',
      startsAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
      actionToken: `token-${nextSeq()}-${Math.random().toString(36).slice(2)}`,
      ...overrides,
    },
  })
}

/** A made-up opportunity for every chapter, with no dates. */
export function createOpportunity(overrides: Partial<Prisma.OpportunityUncheckedCreateInput> = {}) {
  return prisma.opportunity.create({
    data: {
      title: `Opportunity ${nextSeq()}`,
      summary: 'A made-up consultation.',
      type: 'CONSULTATION',
      importance: 'MEDIUM',
      level: 'COUNTRY',
      allChapters: true,
      source: 'PERSON',
      ...overrides,
    },
  })
}
