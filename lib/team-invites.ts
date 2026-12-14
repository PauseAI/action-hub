/**
 * Team invites: a team's leader or deputy names addresses, and optionally one of the team's
 * projects. Whoever proves they hold one of those addresses is approved without a reviewer, put
 * on the team, and on the project. There is no token: confirming the address is the proof, and
 * acceptance runs in promoteIfEntitled (lib/auth.ts) wherever an address becomes confirmed.
 *
 * An invite never overrides a decision against someone: a rejected, suspended, closed or
 * duplicate account, and an address turned down and anonymised, are passed over without the
 * inviter being told, so an invite can't be used to learn how an address stands.
 */
import { z } from 'zod'
import { prisma } from './prisma'
import { audit } from './chapter-roles'
import { hashEmail, type PromotionCandidate } from './auth'
import { clearNotifications, createNotification, notifyUser } from './notify'
import { randomBytes } from 'crypto'
import { chapterCarers, globalAdminIds } from './chapter-access-server'
import { confirmEmailUrl, sendApplicationApprovedEmail, sendTeamInviteEmail } from './email'
import { logger } from './logger'
import { ADVERTISABLE_STATUSES } from './project-status'
import { TEAM_INVITE_DAYS, TEAM_INVITE_MAX } from './team-access'
import type { Prisma } from '@/generated/prisma/client'
import {
  ApprovalStatus,
  ChapterAuditAction,
  InterestOrigin,
  InterestStatus,
  TeamInviteStatus,
  WorkItemType,
} from '@/generated/prisma/enums'

type Tx = Prisma.TransactionClient

const DAY_MS = 24 * 60 * 60 * 1000

/** Undecided applications, which an invite approves. */
const APPROVABLE: ApprovalStatus[] = [
  ApprovalStatus.pending,
  ApprovalStatus.under_review,
  ApprovalStatus.needs_info,
]

const isEmail = (s: string) => z.string().email().safeParse(s).success

/**
 * The addresses in pasted text, lower-cased and each once. Anything between them (commas,
 * semicolons, spaces, new lines, the angle brackets of `Name <address>`) separates them, and
 * words with no `@`, such as the names, are dropped. What has an `@` but is no address is
 * returned as `invalid`.
 */
export function parseInviteEmails(text: string): { emails: string[]; invalid: string[] } {
  const words = text.split(/[\s,;<>]+/).filter((w) => w.includes('@'))
  const emails = new Set<string>()
  const invalid: string[] = []
  for (const word of words) {
    const email = word.toLowerCase()
    if (isEmail(email)) emails.add(email)
    else invalid.push(word)
  }
  return { emails: [...emails], invalid }
}

/** The project an invite may name: one of the team's, open to helpers. */
export async function invitableProject(teamId: number, projectId: number) {
  return prisma.workItem.findFirst({
    where: {
      id: projectId,
      teamId,
      type: WorkItemType.PROJECT,
      status: { in: ADVERTISABLE_STATUSES },
    },
    select: { id: true, title: true },
  })
}

/**
 * Invites `emails` to the team, and to `project` when given. An address with a confirmed
 * account joins at once and is told; one with an account still unconfirmed joins when it is
 * confirmed; one with no account is emailed a link to sign up. Global admins hear of each batch.
 * Returns how many invite emails could not be sent.
 */
export async function inviteToTeam(args: {
  team: { id: number; name: string; nationalChapterId: number | null }
  project: { id: number; title: string } | null
  emails: string[]
  inviter: { id: number; name: string }
}): Promise<{ unsent: number }> {
  const { team, project, emails, inviter } = args
  if (emails.length > TEAM_INVITE_MAX) throw new Error('Too many addresses')
  const expiresAt = new Date(Date.now() + TEAM_INVITE_DAYS * DAY_MS)
  let unsent = 0
  for (const email of emails) {
    const account = await prisma.volunteer.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: {
        id: true,
        email: true,
        emailConfirmed: true,
        deletedAt: true,
        suspendedAt: true,
        approvalStatus: true,
        duplicateOfId: true,
      },
    })
    // Every address gets an invite, so the inviter's list looks the same whatever stands
    // against one; acceptance refuses it then.
    await upsertInvite(team.id, project?.id ?? null, email, inviter.id, expiresAt)
    if (account ? !mayJoin(account) : await turnedDown(email)) continue
    if (account?.emailConfirmed) {
      await acceptTeamInvites(account, { tell: true })
      continue
    }
    // Unconfirmed, they confirm their account's address; with none, they sign up with it.
    const sent = await sendTeamInviteEmail({
      to: email,
      invitedBy: inviter.name,
      teamName: team.name,
      projectTitle: project?.title ?? null,
      confirmUrl: account ? await freshConfirmUrl(account.id) : null,
    }).catch((e) => {
      logger.error(e, '[TEAM_INVITE] email failed')
      return false
    })
    if (!sent) unsent++
  }
  const title = `${inviter.name} invited ${emails.length} ${emails.length === 1 ? 'person' : 'people'} to ${team.name}`
  const overseers = new Set([
    ...(await globalAdminIds()),
    ...(await chapterCarers(team.nationalChapterId)),
  ])
  await Promise.all(
    [...overseers].map((id) =>
      notifyUser(id, 'team_invites_sent', title, emails.join(', '), `/admin/teams/${team.id}`),
    ),
  )
  return { unsent }
}

type Account = {
  deletedAt: Date | null
  suspendedAt: Date | null
  approvalStatus: ApprovalStatus
  duplicateOfId: number | null
}

/** Whether an invite may approve or add this account: nothing has been decided against it. */
const mayJoin = (a: Account) =>
  !a.deletedAt &&
  !a.suspendedAt &&
  a.approvalStatus !== ApprovalStatus.rejected &&
  a.duplicateOfId === null

/** An address whose account was turned down and anonymised, and not let back in since. */
async function turnedDown(email: string) {
  const anonymised = await prisma.anonymisedEmail.findUnique({
    where: { emailHash: hashEmail(email) },
    select: { reapplyAllowedAt: true },
  })
  return Boolean(anonymised && !anonymised.reapplyAllowedAt)
}

/** The team's pending invite to `email`, renewed and pointed at `projectId`, or a new one. */
async function upsertInvite(
  teamId: number,
  projectId: number | null,
  email: string,
  invitedById: number,
  expiresAt: Date,
) {
  // Under the team's lock, so two invites at once make one row.
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM teams WHERE id = ${teamId} FOR UPDATE`
    const pending = await tx.teamInvite.findFirst({
      where: { teamId, email, status: TeamInviteStatus.pending },
    })
    const data = { projectId, invitedById, expiresAt }
    if (pending) await tx.teamInvite.update({ where: { id: pending.id }, data })
    else await tx.teamInvite.create({ data: { ...data, teamId, email } })
  })
}

/** The pending, unexpired invites to a confirmed address. */
function pendingInvitesFor(volunteer: Pick<PromotionCandidate, 'email' | 'emailConfirmed'>) {
  if (!volunteer.emailConfirmed || !volunteer.email) return Promise.resolve([])
  return prisma.teamInvite.findMany({
    where: {
      email: volunteer.email.toLowerCase(),
      status: TeamInviteStatus.pending,
      expiresAt: { gt: new Date() },
    },
    orderBy: { id: 'asc' },
  })
}

/** Whether confirming this address would have a team invite approve the account. */
export async function wouldApproveByInvite(
  volunteer: Pick<PromotionCandidate, 'id' | 'email' | 'emailConfirmed'>,
): Promise<boolean> {
  if ((await pendingInvitesFor(volunteer)).length === 0) return false
  const account = await prisma.volunteer.findUniqueOrThrow({
    where: { id: volunteer.id },
    select: { deletedAt: true, suspendedAt: true, approvalStatus: true, duplicateOfId: true },
  })
  return mayJoin(account) && APPROVABLE.includes(account.approvalStatus)
}

/** A new link to confirm the account's address, the ones before it void. */
async function freshConfirmUrl(volunteerId: number) {
  await prisma.emailVerificationToken.updateMany({
    where: { volunteerId, usedAt: null },
    data: { usedAt: new Date() },
  })
  const { token } = await prisma.emailVerificationToken.create({
    data: {
      volunteerId,
      token: randomBytes(32).toString('hex'),
      expiresAt: new Date(Date.now() + DAY_MS),
    },
  })
  return confirmEmailUrl(token)
}

/**
 * Accepts every pending invite to the volunteer's confirmed address: approves them if their
 * application is undecided, and puts them on each team and project. `approved` says whether
 * this approved them; `landing` is where the latest invite points, for them to go next. With
 * `tell`, they are notified of each, as someone added while away from the app.
 */
export async function acceptTeamInvites(
  volunteer: Pick<PromotionCandidate, 'id' | 'email' | 'emailConfirmed'>,
  { tell = false } = {},
): Promise<{ approved: boolean; landing: string | null }> {
  const invites = await pendingInvitesFor(volunteer)
  if (invites.length === 0) return { approved: false, landing: null }
  const account = await prisma.volunteer.findUniqueOrThrow({
    where: { id: volunteer.id },
    select: {
      name: true,
      deletedAt: true,
      suspendedAt: true,
      approvalStatus: true,
      duplicateOfId: true,
      nationalChapterId: true,
    },
  })
  if (!mayJoin(account)) return { approved: false, landing: null }

  let approved = false
  let landing: string | null = null
  for (const invite of invites) {
    const result = await prisma.$transaction((tx) => accept(tx, invite, volunteer.id))
    if (!result) continue
    approved ||= result.approved
    landing = result.projectId ? `/projects/${result.projectId}` : `/teams/${invite.teamId}`
    // Already in the team, and on the project if it named one: nothing to tell anyone.
    if (!result.joined) continue
    await notifyUser(
      invite.invitedById,
      'team_invite_accepted',
      `${account.name} joined ${result.teamName} from your invite`,
      null,
      `/teams/${invite.teamId}`,
    )
    if (tell) {
      await notifyUser(
        volunteer.id,
        'team_invite_added',
        `You've been added to ${result.teamName}`,
        result.projectTitle ? `And to its project ${result.projectTitle}.` : null,
        landing,
      )
    }
  }
  if (approved) {
    await clearNotifications('new_volunteer_signup', volunteer.id)
    // Confirming an address sends its own welcome (auth.verifyEmail); added from the team page,
    // they hear of the approval as from a reviewer.
    if (tell) await tellApproved(volunteer.id)
  }
  return { approved, landing }
}

/** Accepts one invite; null when another request accepted it first. */
async function accept(
  tx: Tx,
  invite: { id: number; teamId: number; projectId: number | null; invitedById: number },
  volunteerId: number,
) {
  const claimed = await tx.teamInvite.updateMany({
    where: { id: invite.id, status: TeamInviteStatus.pending },
    data: { status: TeamInviteStatus.accepted, acceptedById: volunteerId, acceptedAt: new Date() },
  })
  if (claimed.count === 0) return null
  const team = await tx.team.findUniqueOrThrow({ where: { id: invite.teamId } })

  const volunteer = await tx.volunteer.findUniqueOrThrow({
    where: { id: volunteerId },
    select: { approvalStatus: true, nationalChapterId: true },
  })
  let approved = false
  if (APPROVABLE.includes(volunteer.approvalStatus)) {
    const { count } = await tx.volunteer.updateMany({
      where: { id: volunteerId, approvalStatus: volunteer.approvalStatus },
      data: { approvalStatus: ApprovalStatus.approved, approvedViaInviteId: invite.id },
    })
    approved = count > 0
    if (approved) {
      await audit(tx, ChapterAuditAction.APPLICATION_APPROVED, {
        actorId: invite.invitedById,
        chapterId: volunteer.nationalChapterId,
        targetVolunteerId: volunteerId,
        details: { from: volunteer.approvalStatus, teamInviteId: invite.id, teamId: team.id },
      })
    }
  }

  const { count: added } = await tx.teamMembership.createMany({
    data: { teamId: team.id, volunteerId },
    skipDuplicates: true,
  })

  // The project may have closed, or left the team, since the invite was sent.
  const project = invite.projectId
    ? await tx.workItem.findFirst({
        where: {
          id: invite.projectId,
          teamId: team.id,
          type: WorkItemType.PROJECT,
          status: { in: ADVERTISABLE_STATUSES },
        },
        select: { id: true, title: true },
      })
    : null
  const onProject = project
    ? await joinProject(tx, project.id, volunteerId, invite.invitedById)
    : false
  return {
    approved,
    joined: added > 0 || onProject,
    teamName: team.name,
    projectId: project?.id ?? null,
    projectTitle: project?.title ?? null,
  }
}

/** What the project's owner decided against, which a team's invite does not undo. */
const OWNER_REFUSED: InterestStatus[] = [InterestStatus.declined, InterestStatus.removed]

/**
 * Puts the volunteer on the project as a helper; whether this did. Someone already on it, or
 * whom its owner turned down or took off, is left as they are.
 */
async function joinProject(tx: Tx, projectId: number, volunteerId: number, invitedById: number) {
  const existing = await tx.workItemInterest.findUnique({
    where: { volunteerId_workItemId: { volunteerId, workItemId: projectId } },
  })
  if (existing?.status === InterestStatus.accepted) return false
  if (existing && OWNER_REFUSED.includes(existing.status)) return false
  const data = {
    status: InterestStatus.accepted,
    origin: InterestOrigin.added,
    respondedAt: new Date(),
    invitedById,
  }
  if (existing) {
    await tx.workItemInterest.update({ where: { id: existing.id }, data })
    // An invite or application waiting on someone is answered by this.
    await tx.notification.deleteMany({
      where: { type: { in: ['project_invite', 'new_interest'] }, entityId: existing.id },
    })
  } else {
    await tx.workItemInterest.create({
      data: { ...data, volunteerId, workItemId: projectId, interestType: 'want_to_contribute' },
    })
  }
  return true
}

/** Tells someone approved from a team's page, as a reviewer's approval would (applications.ts). */
async function tellApproved(volunteerId: number) {
  const v = await prisma.volunteer.findUniqueOrThrow({
    where: { id: volunteerId },
    select: { name: true, email: true },
  })
  await createNotification(
    volunteerId,
    'application_approved',
    'Approved: welcome to Action Hub',
    'Next: pick a first task.',
    '/projects',
  )
  if (v.email) {
    sendApplicationApprovedEmail({ to: v.email, name: v.name }).catch((e) =>
      logger.error(e, '[TEAM_INVITE] approved email failed'),
    )
  }
}
