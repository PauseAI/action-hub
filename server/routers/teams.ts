import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import { assertActive, assertActiveById } from '@/lib/suspension'
import type { Prisma } from '@/generated/prisma/client'
import { canAdminChapter, inChapter, type ChapterAccess } from '@/lib/chapter-access'
import {
  canAppointTeamDeputies,
  canManageTeam,
  canSetTeamLeader,
  runsTeam,
  type TeamRole,
} from '@/lib/team-access'
import { removeTeamMember, setTeamDeputy } from '@/lib/team-roles'
import {
  acceptTeamInvite,
  declineTeamInvite,
  invitableProject,
  inviteFor,
  inviteToTeam,
  parseInviteEmails,
  withdrawInvite,
  withdrawInvitesBy,
} from '@/lib/team-invites'
import { checkRateLimit } from '@/lib/rate-limit'
import { TEAM_INVITE_MAX } from '@/lib/team-access'
import { clearNotifications, notifyUser } from '@/lib/notify'
import { html } from '@/lib/email'
import { TeamBodySchema } from '@/lib/schemas'
import { authedProcedure, approvedProcedure, confirmedProcedure } from '../procedures'
import { contactRelations, type ContactRelations } from '@/lib/contact'
import { ADVERTISABLE_STATUSES } from '@/lib/project-status'
import {
  TeamInviteStatus,
  TeamMembershipRole,
  TeamJoinRequestStatus,
  WorkItemType,
} from '@/generated/prisma/enums'

const runnerIds = (teams: { members: { volunteerId: number; role: TeamMembershipRole }[] }[]) =>
  teams.flatMap((t) => t.members.filter((m) => runsTeam(m.role)).map((m) => m.volunteerId))

/** The leader first, then the deputies. */
const RUNNER_ORDER: Record<TeamRole, number> = { leader: 0, deputy: 1, member: 2 }

function serializeTeam(
  team: {
    id: number
    name: string
    nationalChapterId: number | null
    description: string | null
    lumaUrl: string | null
    docUrl: string | null
    members: {
      volunteerId: number
      role: TeamMembershipRole
      volunteer: { id: number; name: string; consentMakeProfileVisibleInDirectory: boolean | null }
    }[]
    workItems?: { id: number; title: string; status: string }[]
  },
  relations: ContactRelations,
  viewerId?: number,
  viewerRequestStatus?: TeamJoinRequestStatus | null,
  viewerIsAdmin?: boolean,
) {
  const viewerMembership = viewerId
    ? team.members.find((m) => m.volunteerId === viewerId)
    : undefined
  // Meeting calendar and doc are for accepted members and admins only — not a public
  // recruitment page, and not visible while an application is merely pending.
  const isPrivy = Boolean(viewerMembership) || Boolean(viewerIsAdmin)
  return {
    id: team.id,
    name: team.name,
    nationalChapterId: team.nationalChapterId,
    description: team.description,
    lumaUrl: isPrivy ? team.lumaUrl : null,
    docUrl: isPrivy ? team.docUrl : null,
    memberCount: team.members.length,
    // Who to ask about the team: its leader and deputies.
    runners: team.members
      .filter((m) => runsTeam(m.role))
      .sort((a, b) => RUNNER_ORDER[a.role] - RUNNER_ORDER[b.role])
      .map((m) => ({
        id: m.volunteer.id,
        name: m.volunteer.name,
        role: m.role,
        canMessage: m.volunteer.id !== viewerId && relations.reachable.has(m.volunteer.id),
        canRequestContact:
          m.volunteer.id !== viewerId &&
          !relations.reachable.has(m.volunteer.id) &&
          Boolean(m.volunteer.consentMakeProfileVisibleInDirectory),
        contactRequested: relations.requested.has(m.volunteer.id),
      })),
    // Who is in the team and what it runs are for its members and admins.
    members: isPrivy
      ? team.members.map((m) => ({ id: m.volunteer.id, name: m.volunteer.name, role: m.role }))
      : [],
    projects: isPrivy ? (team.workItems ?? []) : [],
    // A global admin, or the team's chapter's staff.
    viewerCanAdmin: Boolean(viewerIsAdmin),
    viewerRole: viewerMembership?.role ?? null,
    viewerRequestStatus: viewerRequestStatus ?? null,
  }
}

async function findTeam(teamId: number) {
  const team = await prisma.team.findUnique({
    where: { id: teamId },
    select: { id: true, nationalChapterId: true },
  })
  if (!team) throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
  return team
}

async function roleIn(teamId: number, volunteerId: number): Promise<TeamRole | null> {
  const membership = await prisma.teamMembership.findUnique({
    where: { teamId_volunteerId: { teamId, volunteerId } },
    select: { role: true },
  })
  return membership?.role ?? null
}

/** Refuses anyone who may not manage the team (canManageTeam); the viewer's role in it otherwise. */
async function assertCanManageTeam(
  team: { id: number; nationalChapterId: number | null },
  volunteer: { id: number },
  access: ChapterAccess,
) {
  const role = await roleIn(team.id, volunteer.id)
  if (!canManageTeam(access, team, role)) {
    throw new ORPCError('FORBIDDEN', { message: 'Only a team leader, deputy or admin can do this' })
  }
  return role
}

/** A team reaches its chapter's members, anyone already in it, and anyone invited to it. */
const visibleTeams = (
  access: ChapterAccess,
  viewer: { id: number; email: string | null; emailConfirmed: boolean | null },
): Prisma.TeamWhereInput =>
  access.globalAdmin
    ? {}
    : {
        OR: [
          { nationalChapterId: access.chapterId },
          { members: { some: { volunteerId: viewer.id } } },
          ...(viewer.emailConfirmed && viewer.email
            ? [
                {
                  invites: {
                    some: {
                      email: viewer.email.toLowerCase(),
                      status: TeamInviteStatus.pending,
                      expiresAt: { gt: new Date() },
                    },
                  },
                },
              ]
            : []),
        ],
      }

export const teamsRouter = {
  list: authedProcedure.handler(async ({ context }) => {
    const teams = await prisma.team.findMany({
      where: visibleTeams(context.access, context.volunteer),
      orderBy: { name: 'asc' },
      include: {
        members: {
          include: {
            volunteer: {
              select: { id: true, name: true, consentMakeProfileVisibleInDirectory: true },
            },
          },
        },
      },
    })
    const viewerId = context.volunteer?.id
    const pendingRequests = viewerId
      ? await prisma.teamJoinRequest.findMany({
          where: { volunteerId: viewerId, status: TeamJoinRequestStatus.pending },
          select: { teamId: true, status: true },
        })
      : []
    const pendingByTeam = new Map(pendingRequests.map((r) => [r.teamId, r.status]))
    const relations = await contactRelations(context.volunteer, context.access, runnerIds(teams))
    return {
      teams: teams.map((t) =>
        serializeTeam(
          t,
          relations,
          viewerId,
          pendingByTeam.get(t.id) ?? null,
          canAdminChapter(context.access, t.nationalChapterId),
        ),
      ),
    }
  }),

  getById: authedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const team = await prisma.team.findFirst({
        where: { id: input.id, ...visibleTeams(context.access, context.volunteer) },
        include: {
          members: {
            include: {
              volunteer: {
                select: { id: true, name: true, consentMakeProfileVisibleInDirectory: true },
              },
            },
          },
          workItems: {
            where: { type: WorkItemType.PROJECT, status: { in: ADVERTISABLE_STATUSES } },
            select: { id: true, title: true, status: true },
            orderBy: { title: 'asc' },
          },
        },
      })
      if (!team) throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
      const viewerId = context.volunteer?.id
      const pending = viewerId
        ? await prisma.teamJoinRequest.findFirst({
            where: {
              teamId: input.id,
              volunteerId: viewerId,
              status: TeamJoinRequestStatus.pending,
            },
          })
        : null
      const invite = await inviteFor(context.volunteer, team.id)
      return {
        ...serializeTeam(
          team,
          await contactRelations(context.volunteer, context.access, runnerIds([team])),
          viewerId,
          pending?.status ?? null,
          canAdminChapter(context.access, team.nationalChapterId),
        ),
        // An invite to the viewer's address, for them to accept or decline.
        viewerInvite: invite && {
          id: invite.id,
          invitedBy: invite.invitedBy,
          project: invite.project,
        },
      }
    }),

  /** Full team detail for whoever may manage it (canManageTeam). */
  getManageable: approvedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const team = await prisma.team.findUnique({
        where: { id: input.id },
        include: {
          members: { include: { volunteer: { select: { id: true, name: true, email: true } } } },
          workItems: {
            where: { type: WorkItemType.PROJECT, status: { in: ADVERTISABLE_STATUSES } },
            select: { id: true, title: true },
            orderBy: { title: 'asc' },
          },
        },
      })
      if (!team) throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
      const role = await assertCanManageTeam(team, context.volunteer, context.access)
      return {
        id: team.id,
        name: team.name,
        description: team.description,
        lumaUrl: team.lumaUrl,
        docUrl: team.docUrl,
        nationalChapterId: team.nationalChapterId,
        viewerCanAdmin: canAdminChapter(context.access, team.nationalChapterId),
        viewerRole: role,
        viewerCanAppointDeputies: canAppointTeamDeputies(context.access, team, role),
        viewerCanSetLeader: canSetTeamLeader(context.access),
        members: team.members.map((m) => ({
          id: m.volunteer.id,
          name: m.volunteer.name,
          email: m.volunteer.email,
          role: m.role,
        })),
        // The projects an invite may name (lib/team-invites.ts).
        projects: team.workItems,
      }
    }),

  /** Edit team details (canManageTeam). Deleting a team stays admin-only. */
  update: approvedProcedure
    .input(z.object({ id: z.number().int() }).merge(TeamBodySchema))
    .handler(async ({ input, context }) => {
      await assertCanManageTeam(await findTeam(input.id), context.volunteer, context.access)

      const team = await prisma.team.update({
        where: { id: input.id },
        data: {
          name: input.name,
          description: input.description ?? null,
          lumaUrl: input.lumaUrl ?? null,
          docUrl: input.docUrl ?? null,
        },
      })
      return { id: team.id, name: team.name }
    }),

  apply: approvedProcedure
    .input(z.object({ id: z.number().int(), message: z.string().optional() }))
    .handler(async ({ input, context }) => {
      const team = await prisma.team.findUnique({ where: { id: input.id } })
      if (!team || !inChapter(context.access, team.nationalChapterId)) {
        throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
      }

      const existingMembership = await prisma.teamMembership.findUnique({
        where: { teamId_volunteerId: { teamId: input.id, volunteerId: context.volunteer.id } },
      })
      if (existingMembership) {
        throw new ORPCError('BAD_REQUEST', { message: 'Already a member of this team' })
      }

      const existingRequest = await prisma.teamJoinRequest.findFirst({
        where: {
          teamId: input.id,
          volunteerId: context.volunteer.id,
          status: TeamJoinRequestStatus.pending,
        },
      })
      if (existingRequest) {
        throw new ORPCError('BAD_REQUEST', { message: 'Already applied, awaiting review' })
      }

      const joinRequest = await prisma.teamJoinRequest.create({
        data: {
          teamId: input.id,
          volunteerId: context.volunteer.id,
          message: input.message?.trim() || null,
        },
      })

      const runners = await prisma.teamMembership.findMany({
        where: {
          teamId: input.id,
          role: { in: [TeamMembershipRole.leader, TeamMembershipRole.deputy] },
        },
        select: { volunteerId: true },
      })
      const recipientIds = runners.length > 0 ? runners.map((l) => l.volunteerId) : null
      if (recipientIds) {
        const title = `${context.volunteer.name} applied to join ${team.name}`
        await Promise.all(
          recipientIds.map((id) =>
            notifyUser(
              id,
              'team_join_request',
              title,
              null,
              `/admin/teams/${input.id}`,
              {
                subject: title,
                message: input.message
                  ? html`${context.volunteer.name} applied to join <strong>${team.name}</strong>:
                      "${input.message.trim()}"`
                  : html`${context.volunteer.name} applied to join <strong>${team.name}</strong>.`,
                ctaLabel: 'Review Application',
                ctaUrl: `/admin/teams/${input.id}`,
              },
              joinRequest.id,
            ),
          ),
        )
      }

      return { message: 'Application submitted' }
    }),

  leave: approvedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      await prisma.$transaction(async (tx) => {
        await tx.teamMembership.deleteMany({
          where: { teamId: input.id, volunteerId: context.volunteer.id },
        })
        // Leaving, they no longer invite anyone to it.
        await withdrawInvitesBy(tx, context.volunteer.id, input.id)
      })
      return { message: 'Left team' }
    }),

  listJoinRequests: approvedProcedure
    .input(z.object({ teamId: z.number().int() }))
    .handler(async ({ input, context }) => {
      await assertCanManageTeam(await findTeam(input.teamId), context.volunteer, context.access)
      const requests = await prisma.teamJoinRequest.findMany({
        where: { teamId: input.teamId, status: TeamJoinRequestStatus.pending },
        orderBy: { createdAt: 'asc' },
        include: { volunteer: { select: { id: true, name: true, email: true } } },
      })
      return {
        requests: requests.map((r) => ({
          id: r.id,
          message: r.message,
          createdAt: r.createdAt,
          volunteer: { id: r.volunteer.id, name: r.volunteer.name, email: r.volunteer.email },
        })),
      }
    }),

  reviewJoinRequest: approvedProcedure
    .input(z.object({ id: z.number().int(), action: z.enum(['accept', 'decline']) }))
    .handler(async ({ input, context }) => {
      const request = await prisma.teamJoinRequest.findUnique({ where: { id: input.id } })
      if (!request) throw new ORPCError('NOT_FOUND', { message: 'Request not found' })
      await assertCanManageTeam(await findTeam(request.teamId), context.volunteer, context.access)

      if (request.status !== TeamJoinRequestStatus.pending) {
        throw new ORPCError('BAD_REQUEST', { message: 'Request already reviewed' })
      }
      if (input.action === 'accept') await assertActiveById(request.volunteerId)

      await prisma.$transaction([
        prisma.teamJoinRequest.update({
          where: { id: input.id },
          data: {
            status:
              input.action === 'accept'
                ? TeamJoinRequestStatus.accepted
                : TeamJoinRequestStatus.declined,
            reviewedById: context.volunteer.id,
            reviewedAt: new Date(),
          },
        }),
        ...(input.action === 'accept'
          ? [
              prisma.teamMembership.upsert({
                where: {
                  teamId_volunteerId: { teamId: request.teamId, volunteerId: request.volunteerId },
                },
                create: { teamId: request.teamId, volunteerId: request.volunteerId },
                update: {},
              }),
            ]
          : []),
      ])

      // The leader and deputies were all told; once one answers, it leaves each of their inboxes.
      await clearNotifications('team_join_request', request.id)
      const team = await prisma.team.findUnique({ where: { id: request.teamId } })
      await notifyUser(
        request.volunteerId,
        'team_join_request_reviewed',
        input.action === 'accept'
          ? `Approved: you've joined ${team?.name ?? 'the team'}`
          : `Declined: your request to join ${team?.name ?? 'the team'}`,
        null,
        `/teams/${request.teamId}`,
      )

      return { message: `Request ${input.action === 'accept' ? 'accepted' : 'declined'}` }
    }),

  /** Whoever manages the team adds a volunteer directly, skipping the apply/review flow. */
  assignMember: approvedProcedure
    .input(z.object({ teamId: z.number().int(), volunteerId: z.number().int() }))
    .handler(async ({ input, context }) => {
      await assertCanManageTeam(await findTeam(input.teamId), context.volunteer, context.access)
      const volunteer = await prisma.volunteer.findUnique({ where: { id: input.volunteerId } })
      if (!volunteer) throw new ORPCError('NOT_FOUND', { message: 'Volunteer not found' })
      assertActive(volunteer)
      const team = await prisma.team.findUniqueOrThrow({ where: { id: input.teamId } })
      if (!context.access.globalAdmin && volunteer.nationalChapterId !== team.nationalChapterId) {
        throw new ORPCError('BAD_REQUEST', { message: 'They are in another national chapter' })
      }
      await prisma.teamMembership.createMany({
        data: { teamId: input.teamId, volunteerId: input.volunteerId },
        skipDuplicates: true,
      })
      return { message: 'Volunteer added to team' }
    }),

  /** Makes a member a deputy or a deputy a member (canAppointTeamDeputies). */
  setMemberRole: approvedProcedure
    .input(
      z.object({
        teamId: z.number().int(),
        volunteerId: z.number().int(),
        role: z.enum([TeamMembershipRole.member, TeamMembershipRole.deputy]),
      }),
    )
    .handler(async ({ input, context }) => {
      const actor = { id: context.volunteer.id, access: context.access }
      const deputy = input.role === TeamMembershipRole.deputy
      await prisma.$transaction((tx) =>
        setTeamDeputy(tx, input.teamId, input.volunteerId, deputy, actor),
      )
      return { message: 'Role updated' }
    }),

  removeMember: approvedProcedure
    .input(z.object({ teamId: z.number().int(), volunteerId: z.number().int() }))
    .handler(async ({ input, context }) => {
      const actor = { id: context.volunteer.id, access: context.access }
      await prisma.$transaction((tx) =>
        removeTeamMember(tx, input.teamId, input.volunteerId, actor),
      )
      return { message: 'Member removed' }
    }),

  /**
   * Invites pasted addresses to the team, and to one of its projects if named
   * (lib/team-invites.ts). Says only how many were invited, whatever became of each.
   */
  invite: approvedProcedure
    .input(
      z.object({
        teamId: z.number().int(),
        projectId: z.number().int().nullable().optional(),
        emails: z.string().max(20_000),
      }),
    )
    .handler(async ({ input, context }) => {
      const team = await prisma.team.findUnique({ where: { id: input.teamId } })
      if (!team) throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
      await assertCanManageTeam(team, context.volunteer, context.access)
      const { emails, invalid } = parseInviteEmails(input.emails)
      if (invalid.length > 0) {
        throw new ORPCError('BAD_REQUEST', {
          message: `Not email addresses: ${invalid.join(', ')}`,
        })
      }
      if (emails.length === 0) {
        throw new ORPCError('BAD_REQUEST', { message: 'Paste at least one email address' })
      }
      if (emails.length > TEAM_INVITE_MAX) {
        throw new ORPCError('BAD_REQUEST', {
          message: `Invite at most ${TEAM_INVITE_MAX} addresses at a time`,
        })
      }
      const project = input.projectId ? await invitableProject(team.id, input.projectId) : null
      if (input.projectId && !project) {
        throw new ORPCError('BAD_REQUEST', { message: "Choose one of the team's open projects" })
      }
      const { allowed } = checkRateLimit(context.request, `team-invite:${context.volunteer.id}`, {
        limit: 10,
        windowMs: 60 * 60 * 1000,
      })
      if (!allowed) {
        throw new ORPCError('TOO_MANY_REQUESTS', { message: 'Too many invites; try again later' })
      }
      const { unsent, heldBack } = await inviteToTeam({
        team,
        project,
        emails,
        inviter: context.volunteer,
      })
      const invited = `Invited ${emails.length} ${emails.length === 1 ? 'address' : 'addresses'}`
      const notes = [
        unsent > 0 && `${unsent} could not be emailed, try them again later`,
        heldBack > 0 &&
          `${heldBack} had an invite email in the last day, so get no second one; they join when they sign up`,
      ].filter(Boolean)
      return { message: [invited, ...notes].join('; ') }
    }),

  /** The team's invites still waiting for someone to confirm their address. */
  listInvites: approvedProcedure
    .input(z.object({ teamId: z.number().int() }))
    .handler(async ({ input, context }) => {
      await assertCanManageTeam(await findTeam(input.teamId), context.volunteer, context.access)
      const invites = await prisma.teamInvite.findMany({
        where: {
          teamId: input.teamId,
          status: TeamInviteStatus.pending,
          expiresAt: { gt: new Date() },
        },
        orderBy: { createdAt: 'desc' },
        include: {
          project: { select: { id: true, title: true } },
          invitedBy: { select: { id: true, name: true } },
        },
      })
      return {
        invites: invites.map((i) => ({
          id: i.id,
          email: i.email,
          expiresAt: i.expiresAt,
          project: i.project,
          invitedBy: i.invitedBy,
        })),
      }
    }),

  withdrawInvite: approvedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const invite = await prisma.teamInvite.findUnique({ where: { id: input.id } })
      if (!invite) throw new ORPCError('NOT_FOUND', { message: 'Invite not found' })
      await assertCanManageTeam(await findTeam(invite.teamId), context.volunteer, context.access)
      const withdrawn = await prisma.$transaction((tx) => withdrawInvite(tx, invite.id))
      if (!withdrawn)
        throw new ORPCError('BAD_REQUEST', { message: 'That invite was already used' })
      return { message: `Invite to ${invite.email} withdrawn` }
    }),

  /** The signed-in volunteer accepts an invite to their address (lib/team-invites.ts). */
  acceptInvite: confirmedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const landing = await acceptTeamInvite(context.volunteer, input.id)
      return { message: "You've joined the team", landing }
    }),

  declineInvite: authedProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      await declineTeamInvite(context.volunteer, input.id)
      return { message: 'Invite declined' }
    }),
}
