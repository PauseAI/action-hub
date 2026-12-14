/**
 * Team invites: a team's leader or deputy names addresses, and optionally one of the team's
 * projects. There is no token: a confirmed address is the proof.
 *
 * - Someone who signs up with an invited address, after the invite, is approved without a
 *   reviewer when they confirm it, and put on the team and the project. This runs in
 *   promoteIfEntitled (lib/auth.ts), wherever an address becomes confirmed.
 * - Someone who already had an account is asked, and joins only by accepting in the app, once
 *   their account is approved and confirmed in the usual way. An invite approves no one who
 *   applied before it.
 *
 * Whatever stands against an address (a rejected, suspended, closed or duplicate account, or an
 * address turned down and anonymised), its invite is recorded and listed like any other and never
 * acts, so the inviter learns nothing from it. An invite acts only while its inviter still may
 * invite to the team.
 */
import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from './prisma'
import { audit } from './chapter-roles'
import { hashEmail, type PromotionCandidate } from './auth'
import { clearNotifications, notifyUser } from './notify'
import { loadAccess } from './chapter-access-server'
import { canManageTeam } from './team-access'
import { chapterCarers, globalAdminIds } from './chapter-access-server'
import { sendTeamInviteEmail } from './email'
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
  TeamJoinRequestStatus,
  WorkItemType,
} from '@/generated/prisma/enums'

type Tx = Prisma.TransactionClient

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * The application an invite approves, for someone who signed up after it: one no reviewer has
 * touched. Under review or waiting on more information, it is a reviewer's to decide.
 */
const APPROVABLE: ApprovalStatus[] = [ApprovalStatus.pending]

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

/** The team and inviter of the invite that approved someone, for staff to see where they came from. */
export const approvedViaInviteSelect = {
  select: {
    team: { select: { id: true, name: true } },
    invitedBy: { select: { id: true, name: true } },
  },
} as const

/**
 * The newest invite still waiting for each of `emails`, so a reviewer knows an applicant was
 * invited to a team; keyed by lower-cased address.
 */
export async function waitingInvites(emails: (string | null)[]) {
  const addresses = [...new Set(emails.flatMap((e) => (e ? [e.toLowerCase()] : [])))]
  const invites = await prisma.teamInvite.findMany({
    where: {
      email: { in: addresses },
      status: TeamInviteStatus.pending,
      expiresAt: { gt: new Date() },
    },
    orderBy: { createdAt: 'asc' },
    select: {
      email: true,
      team: { select: { id: true, name: true } },
      invitedBy: { select: { id: true, name: true } },
    },
  })
  return new Map(invites.map((i) => [i.email, { team: i.team, invitedBy: i.invitedBy }]))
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
 * Invites `emails` to the team, and to `project` when given. An address with no account is
 * emailed a link to sign up; one with an account is asked to accept, by a notification when it is
 * confirmed and otherwise by email. Global admins and the team's chapter's staff hear of each
 * batch. Returns how many invite emails could not be sent.
 */
export async function inviteToTeam(args: {
  team: { id: number; name: string; nationalChapterId: number | null }
  project: { id: number; title: string } | null
  emails: string[]
  inviter: { id: number; name: string }
}): Promise<void> {
  const { team, project, emails, inviter } = args
  if (emails.length > TEAM_INVITE_MAX) throw new Error('Too many addresses')
  const expiresAt = new Date(Date.now() + TEAM_INVITE_DAYS * DAY_MS)
  for (const email of emails) {
    const account = await prisma.volunteer.findFirst({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: {
        id: true,
        emailConfirmed: true,
        deletedAt: true,
        suspendedAt: true,
        approvalStatus: true,
        duplicateOfId: true,
      },
    })
    const invite = await upsertInvite(team.id, project?.id ?? null, email, inviter.id, expiresAt)
    if (account ? !mayJoin(account) : await turnedDown(email)) continue
    // Each address is reached at most once a day, by notice or email, whichever team asks. What
    // reaches it is sent after the reply, so the reply takes as long whatever the address.
    if (!(await claimToday(invite))) continue
    if (account?.emailConfirmed) {
      void askToJoin(invite, account.id).catch(logError)
      continue
    }
    const message = {
      to: email,
      invitedBy: inviter.name,
      teamName: team.name,
      projectTitle: project?.title ?? null,
      hasAccount: Boolean(account),
    }
    void emailInvite(message, invite.id).catch(logError)
  }
  await tellOverseers(team, emails)
}

/**
 * Asks someone already on Action Hub to accept an invite, by a notification on the team's page;
 * once per invite, however often it is renewed.
 */
async function askToJoin(
  invite: { id: number; teamId: number; projectId: number | null; invitedById: number },
  volunteerId: number,
) {
  const asked = await prisma.notification.count({
    where: { volunteerId, type: 'team_invite', entityId: invite.id },
  })
  if (asked > 0) return
  const [inviter, team, project] = await Promise.all([
    prisma.volunteer.findUniqueOrThrow({
      where: { id: invite.invitedById },
      select: { name: true },
    }),
    prisma.team.findUniqueOrThrow({ where: { id: invite.teamId }, select: { name: true } }),
    invite.projectId
      ? prisma.workItem.findUnique({ where: { id: invite.projectId }, select: { title: true } })
      : null,
  ])
  await notifyUser(
    volunteerId,
    'team_invite',
    `${inviter.name} invited you to join ${team.name}`,
    project ? `And to work on ${project.title}.` : null,
    `/teams/${invite.teamId}`,
    undefined,
    invite.id,
  )
}

/**
 * Marks the invite as reaching its address today, unless some invite to the address already
 * did in the last day; whether it may reach it now. Under the invite's row lock, so two at once
 * cannot both pass.
 */
async function claimToday(invite: { id: number; email: string }) {
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM team_invites WHERE email = ${invite.email} FOR UPDATE`
    const recent = await tx.teamInvite.count({
      where: { email: invite.email, emailedAt: { gt: new Date(Date.now() - DAY_MS) } },
    })
    if (recent > 0) return false
    await tx.teamInvite.update({ where: { id: invite.id }, data: { emailedAt: new Date() } })
    return true
  })
}

/** For what is sent after the reply, which has no one to tell of a failure. */
const logError = logger.error.bind(logger)

/** Emails an invite; left unsent, the next invite to the address tries again. */
async function emailInvite(message: Parameters<typeof sendTeamInviteEmail>[0], inviteId: number) {
  const sent = await sendTeamInviteEmail(message).catch((e: unknown) => {
    logger.error(e, '[TEAM_INVITE] email failed')
    return false
  })
  if (!sent)
    await prisma.teamInvite.updateMany({ where: { id: inviteId }, data: { emailedAt: null } })
}

/**
 * Tells global admins and the team's chapter's staff who was invited. While one of them has not
 * read the last such notice for the team, the new addresses are added to it rather than sent anew.
 */
async function tellOverseers(
  team: { id: number; name: string; nationalChapterId: number | null },
  emails: string[],
) {
  const overseers = new Set([
    ...(await globalAdminIds()),
    ...(await chapterCarers(team.nationalChapterId)),
  ])
  for (const id of overseers) {
    // One not yet read, emailed or put in a digest, so adding to it loses no delivery.
    const unread = await prisma.notification.findFirst({
      where: {
        volunteerId: id,
        type: 'team_invites_sent',
        entityId: team.id,
        readAt: null,
        emailedAt: null,
        inDigest: false,
      },
    })
    const all = [...new Set([...(unread?.body?.split(', ') ?? []), ...emails])]
    const title = `${all.length} ${all.length === 1 ? 'person' : 'people'} invited to ${team.name}`
    if (unread) {
      await prisma.notification.update({
        where: { id: unread.id },
        data: { title, body: all.join(', '), createdAt: new Date() },
      })
    } else {
      await notifyUser(
        id,
        'team_invites_sent',
        title,
        all.join(', '),
        `/admin/teams/${team.id}`,
        undefined,
        team.id,
      )
    }
  }
}

type Account = {
  deletedAt: Date | null
  suspendedAt: Date | null
  approvalStatus: ApprovalStatus
  duplicateOfId: number | null
}

/** Whether an invite may act on this account: nothing has been decided against it. */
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
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM teams WHERE id = ${teamId} FOR UPDATE`
    // An expired invite is not renewed: a new one dates from now, as acceptance compares.
    const pending = await tx.teamInvite.findFirst({
      where: { teamId, email, status: TeamInviteStatus.pending, expiresAt: { gt: new Date() } },
    })
    const data = { projectId, invitedById, expiresAt }
    if (!pending) return tx.teamInvite.create({ data: { ...data, teamId, email } })
    // Renewed by someone else, it is their invite, dated from now.
    const reissued = pending.invitedById !== invitedById && { createdAt: new Date() }
    return tx.teamInvite.update({ where: { id: pending.id }, data: { ...data, ...reissued } })
  })
}

const pendingWhere = (email: string): Prisma.TeamInviteWhereInput => ({
  email: email.toLowerCase(),
  status: TeamInviteStatus.pending,
  expiresAt: { gt: new Date() },
})

/**
 * Whether confirming this address would let an invite act on the account. A confirmation opened
 * away from the account's own session then clears its password and sessions (auth.verifyEmail):
 * whoever set the account up need not be whoever holds the address.
 */
export async function inviteAwaitsAddress(
  volunteer: Pick<PromotionCandidate, 'id' | 'email' | 'emailConfirmed'>,
): Promise<boolean> {
  if (!volunteer.emailConfirmed || !volunteer.email) return false
  const account = await prisma.volunteer.findUniqueOrThrow({
    where: { id: volunteer.id },
    select: { deletedAt: true, suspendedAt: true, approvalStatus: true, duplicateOfId: true },
  })
  if (!mayJoin(account)) return false
  const invites = await prisma.teamInvite.findMany({ where: pendingWhere(volunteer.email) })
  for (const invite of invites) if (await inviterMayInvite(prisma, invite)) return true
  return false
}

/**
 * On confirming an address, accepts the invites to it sent before the account was made: approves
 * an undecided application and puts them on each team and project. Invites sent to an account
 * that already existed wait for it to accept them (acceptTeamInvite). `approved` says whether this
 * approved them; `landing` is where the latest invite points, for them to go next.
 */
export async function acceptTeamInvites(
  volunteer: Pick<PromotionCandidate, 'id' | 'email' | 'emailConfirmed'>,
): Promise<{ approved: boolean; landing: string | null }> {
  if (!volunteer.emailConfirmed || !volunteer.email) return { approved: false, landing: null }
  const account = await prisma.volunteer.findUniqueOrThrow({
    where: { id: volunteer.id },
    select: { createdAt: true },
  })
  const invites = await prisma.teamInvite.findMany({
    where: {
      ...pendingWhere(volunteer.email),
      createdAt: { lte: account.createdAt ?? new Date(0) },
    },
    orderBy: { id: 'asc' },
  })
  let approved = false
  let landing: string | null = null
  for (const invite of invites) {
    const result = await accept(invite, volunteer.id, true)
    if (!result) continue
    approved ||= result.approved
    landing = result.landing
  }
  if (approved) await clearNotifications('new_volunteer_signup', volunteer.id)
  // Invites sent to the account before its address was proved now ask to be answered.
  const later = await prisma.teamInvite.findMany({
    where: {
      ...pendingWhere(volunteer.email),
      createdAt: { gt: account.createdAt ?? new Date(0) },
    },
  })
  for (const invite of later) await askToJoin(invite, volunteer.id)
  return { approved, landing }
}

/**
 * The signed-in volunteer accepts an invite to their confirmed address, as someone already on
 * Action Hub when it was sent. Their account must already be approved; the invite approves no one.
 */
export async function acceptTeamInvite(
  volunteer: { id: number; email: string | null; emailConfirmed: boolean | null },
  inviteId: number,
): Promise<string> {
  const invite = await ownInvite(volunteer, inviteId)
  const result = await accept(invite, volunteer.id, false)
  if (!result)
    throw new ORPCError('BAD_REQUEST', { message: 'This invite can no longer be accepted' })
  return result.landing
}

/** The signed-in volunteer turns down an invite to their address. */
export async function declineTeamInvite(
  volunteer: { id: number; email: string | null; emailConfirmed: boolean | null },
  inviteId: number,
) {
  const invite = await ownInvite(volunteer, inviteId)
  await prisma.teamInvite.updateMany({
    where: { id: invite.id, status: TeamInviteStatus.pending },
    data: { status: TeamInviteStatus.declined },
  })
  await clearNotifications('team_invite', invite.id)
}

async function ownInvite(
  volunteer: { email: string | null; emailConfirmed: boolean | null },
  inviteId: number,
) {
  const invite = await prisma.teamInvite.findUnique({ where: { id: inviteId } })
  if (
    !invite ||
    !volunteer.emailConfirmed ||
    !volunteer.email ||
    invite.email !== volunteer.email.toLowerCase()
  ) {
    throw new ORPCError('NOT_FOUND', { message: 'Invite not found' })
  }
  return invite
}

/** The invite the signed-in volunteer may accept for `teamId`, if any, for the team's page. */
export async function inviteFor(
  volunteer: { email: string | null; emailConfirmed: boolean | null },
  teamId: number,
) {
  if (!volunteer.emailConfirmed || !volunteer.email) return null
  return prisma.teamInvite.findFirst({
    where: { ...pendingWhere(volunteer.email), teamId },
    include: {
      invitedBy: { select: { id: true, name: true } },
      project: { select: { id: true, title: true } },
    },
  })
}

/** Withdraws the pending invites `invitedById` sent, to one team or (no `teamId`) to all. */
export async function withdrawInvitesBy(tx: Tx, invitedById: number, teamId?: number) {
  const pending = await tx.teamInvite.findMany({
    where: { invitedById, status: TeamInviteStatus.pending, ...(teamId && { teamId }) },
    select: { id: true },
  })
  for (const { id } of pending) await withdrawInvite(tx, id)
}

/**
 * Withdraws the pending invites `volunteerId` sent to the team once they no longer manage it, as
 * after stepping down or leaving; through their chapter role or as a global admin they may still.
 */
export async function withdrawInvitesIfNotManaging(tx: Tx, volunteerId: number, teamId: number) {
  if (await inviterMayInvite(tx, { teamId, invitedById: volunteerId })) return
  await withdrawInvitesBy(tx, volunteerId, teamId)
}

/** Withdraws a pending invite, and the notice that asked its invitee to answer it. */
export async function withdrawInvite(tx: Tx, id: number) {
  const { count } = await tx.teamInvite.updateMany({
    where: { id, status: TeamInviteStatus.pending },
    data: { status: TeamInviteStatus.withdrawn },
  })
  await tx.notification.deleteMany({ where: { type: 'team_invite', entityId: id } })
  return count > 0
}

/** Whether the inviter may still invite to the team: a live account that manages it. */
async function inviterMayInvite(
  tx: Tx | typeof prisma,
  invite: { teamId: number; invitedById: number },
) {
  const inviter = await tx.volunteer.findUnique({
    where: { id: invite.invitedById },
    select: {
      id: true,
      email: true,
      emailConfirmed: true,
      isAdmin: true,
      deletedAt: true,
      suspendedAt: true,
    },
  })
  if (!inviter || inviter.deletedAt || inviter.suspendedAt) return false
  const team = await tx.team.findUniqueOrThrow({ where: { id: invite.teamId } })
  const membership = await tx.teamMembership.findUnique({
    where: { teamId_volunteerId: { teamId: team.id, volunteerId: inviter.id } },
  })
  return canManageTeam(await loadAccess(inviter, tx), team, membership?.role ?? null)
}

/**
 * Accepts one invite for the volunteer, approving them first when `approve` and their application
 * is undecided; null when it can no longer be accepted: taken by another request first, withdrawn,
 * its inviter no longer able to invite, or the account not one an invite may act on.
 */
async function accept(
  invite: { id: number; teamId: number; projectId: number | null; invitedById: number },
  volunteerId: number,
  approve: boolean,
) {
  const result = await prisma.$transaction(async (tx) => {
    const volunteer = await tx.volunteer.findUniqueOrThrow({
      where: { id: volunteerId },
      select: {
        name: true,
        deletedAt: true,
        suspendedAt: true,
        approvalStatus: true,
        duplicateOfId: true,
        nationalChapterId: true,
      },
    })
    // Decided against since the invite: it is settled, so it never acts later.
    // Decided against: the invite stays listed as any other, and never acts.
    if (!mayJoin(volunteer)) return null
    const approvable = approve && APPROVABLE.includes(volunteer.approvalStatus)
    if (!approvable && volunteer.approvalStatus !== ApprovalStatus.approved) {
      // A reviewer has their application: the invite waits for them to approve it.
      if (approve) return null
      throw new ORPCError('BAD_REQUEST', {
        message: 'You can join once your application is approved',
      })
    }
    if (!(await inviterMayInvite(tx, invite))) {
      await withdrawInvite(tx, invite.id)
      return null
    }
    const claimed = await tx.teamInvite.updateMany({
      where: { id: invite.id, status: TeamInviteStatus.pending, expiresAt: { gt: new Date() } },
      data: {
        status: TeamInviteStatus.accepted,
        acceptedById: volunteerId,
        acceptedAt: new Date(),
      },
    })
    if (claimed.count === 0) return null
    const team = await tx.team.findUniqueOrThrow({ where: { id: invite.teamId } })

    let approved = false
    if (approvable) {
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

    await tx.teamMembership.createMany({
      data: { teamId: team.id, volunteerId },
      skipDuplicates: true,
    })
    // An application to join the team is answered by joining it.
    const asked = await tx.teamJoinRequest.findMany({
      where: { teamId: team.id, volunteerId, status: TeamJoinRequestStatus.pending },
      select: { id: true },
    })
    await tx.teamJoinRequest.updateMany({
      where: { id: { in: asked.map((r) => r.id) } },
      data: {
        status: TeamJoinRequestStatus.accepted,
        reviewedById: invite.invitedById,
        reviewedAt: new Date(),
      },
    })
    await tx.notification.deleteMany({
      where: { type: 'team_join_request', entityId: { in: asked.map((r) => r.id) } },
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
          select: { id: true },
        })
      : null
    if (project) await joinProject(tx, project.id, volunteerId, invite.invitedById)
    return {
      approved,
      name: volunteer.name,
      teamName: team.name,
      landing: project ? `/projects/${project.id}` : `/teams/${team.id}`,
    }
  })
  if (!result) return null
  await clearNotifications('team_invite', invite.id)
  await notifyUser(
    invite.invitedById,
    'team_invite_accepted',
    `${result.name} joined ${result.teamName} from your invite`,
    null,
    `/teams/${invite.teamId}`,
  )
  return result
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
