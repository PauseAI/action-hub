import { ORPCError } from '@orpc/server'
import type { Prisma } from '@/generated/prisma/client'
import { ChapterAuditAction, TeamMembershipRole } from '@/generated/prisma/enums'
import type { ChapterAccess } from './chapter-access'
import { audit } from './chapter-roles'
import { assertActive, assertActiveById } from './suspension'
import { withdrawInvitesIfNotManaging } from './team-invites'
import {
  canAppointTeamDeputies,
  canManageTeam,
  canSetTeamLeader,
  type TeamRole,
} from './team-access'

type Tx = Prisma.TransactionClient

/** Who is making a change, and with what powers. */
export type TeamActor = { id: number; access: ChapterAccess }

/**
 * Changes to who runs a team (lib/team-access.ts), each written to the chapter audit log. Each
 * locks the team's row first and decides who may make it under that lock, so two changes at
 * once can neither leave the team with two leaders nor act on a role that has just changed.
 */
async function lockTeam(tx: Tx, teamId: number) {
  const [team] = await tx.$queryRaw<{ id: number; national_chapter_id: number | null }[]>`
    SELECT id, national_chapter_id FROM teams WHERE id = ${teamId} FOR UPDATE`
  if (!team) throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
  return { id: team.id, nationalChapterId: team.national_chapter_id }
}

async function roleIn(tx: Tx, teamId: number, volunteerId: number): Promise<TeamRole | null> {
  const membership = await tx.teamMembership.findUnique({
    where: { teamId_volunteerId: { teamId, volunteerId } },
    select: { role: true },
  })
  return membership?.role ?? null
}

/** Locks the team and refuses an actor who may not manage it; their role in it otherwise. */
async function lockForManager(tx: Tx, teamId: number, actor: TeamActor) {
  const team = await lockTeam(tx, teamId)
  const role = await roleIn(tx, teamId, actor.id)
  if (!canManageTeam(actor.access, team, role)) {
    throw new ORPCError('FORBIDDEN', { message: 'Only a team leader, deputy or admin can do this' })
  }
  return { team, role }
}

function teamAudit(
  tx: Tx,
  action: ChapterAuditAction,
  team: { id: number; nationalChapterId: number | null },
  volunteerId: number,
  actorId: number,
) {
  return audit(tx, action, {
    actorId,
    chapterId: team.nationalChapterId,
    targetVolunteerId: volunteerId,
    details: { teamId: team.id },
  })
}

/**
 * Makes `volunteerId` the team's leader, adding them to it if they are not in it, or leaves it
 * without one (null). The leader before them stays on as a member. For global admins only.
 */
export async function setTeamLeader(
  tx: Tx,
  teamId: number,
  volunteerId: number | null,
  actor: TeamActor,
) {
  if (!canSetTeamLeader(actor.access)) {
    throw new ORPCError('FORBIDDEN', { message: 'Only a global admin can change the leader' })
  }
  await installLeader(tx, await lockTeam(tx, teamId), volunteerId, actor.id)
}

/**
 * Makes the suggester of a team its first leader as the team is made from their suggestion,
 * which the chapter's staff may do as well as a global admin.
 */
export async function setFirstTeamLeader(
  tx: Tx,
  teamId: number,
  volunteerId: number,
  actorId: number,
) {
  await installLeader(tx, await lockTeam(tx, teamId), volunteerId, actorId)
}

async function installLeader(
  tx: Tx,
  team: { id: number; nationalChapterId: number | null },
  volunteerId: number | null,
  actorId: number,
) {
  if (volunteerId !== null) {
    const volunteer = await tx.volunteer.findFirst({
      where: { id: volunteerId, deletedAt: null },
      select: { id: true, name: true, suspendedAt: true },
    })
    if (!volunteer) throw new ORPCError('NOT_FOUND', { message: 'Volunteer not found' })
    assertActive(volunteer)
  }
  const current = await tx.teamMembership.findFirst({
    where: { teamId: team.id, role: TeamMembershipRole.leader },
    select: { id: true, volunteerId: true },
  })
  if (current?.volunteerId === volunteerId) return
  if (current) {
    await tx.teamMembership.update({
      where: { id: current.id },
      data: { role: TeamMembershipRole.member },
    })
    await teamAudit(tx, ChapterAuditAction.TEAM_LEADER_REMOVED, team, current.volunteerId, actorId)
    await withdrawInvitesIfNotManaging(tx, current.volunteerId, team.id)
  }
  if (volunteerId === null) return
  await tx.teamMembership.upsert({
    where: { teamId_volunteerId: { teamId: team.id, volunteerId } },
    create: { teamId: team.id, volunteerId, role: TeamMembershipRole.leader },
    update: { role: TeamMembershipRole.leader },
  })
  await teamAudit(tx, ChapterAuditAction.TEAM_LEADER_APPOINTED, team, volunteerId, actorId)
}

/** Makes a member a deputy, or a deputy a member. The leader's role is changed by setTeamLeader. */
export async function setTeamDeputy(
  tx: Tx,
  teamId: number,
  volunteerId: number,
  deputy: boolean,
  actor: TeamActor,
) {
  const { team, role } = await lockForManager(tx, teamId, actor)
  if (!canAppointTeamDeputies(actor.access, team, role)) {
    throw new ORPCError('FORBIDDEN', { message: 'Only the team leader can appoint deputies' })
  }
  const membership = await tx.teamMembership.findUnique({
    where: { teamId_volunteerId: { teamId, volunteerId } },
  })
  if (!membership) throw new ORPCError('NOT_FOUND', { message: 'Not a team member' })
  if (membership.role === TeamMembershipRole.leader) {
    throw new ORPCError('BAD_REQUEST', { message: 'Only a global admin can change the leader' })
  }
  const target = deputy ? TeamMembershipRole.deputy : TeamMembershipRole.member
  if (membership.role === target) return
  if (deputy) await assertActiveById(volunteerId, tx)
  await tx.teamMembership.update({ where: { id: membership.id }, data: { role: target } })
  if (!deputy) await withdrawInvitesIfNotManaging(tx, volunteerId, team.id)
  await teamAudit(
    tx,
    deputy ? ChapterAuditAction.TEAM_DEPUTY_APPOINTED : ChapterAuditAction.TEAM_DEPUTY_REMOVED,
    team,
    volunteerId,
    actor.id,
  )
}

/**
 * Takes a member off the team. Taking off a deputy is for whoever appoints them, and taking off
 * the leader for a global admin; either is recorded as their losing the role.
 */
export async function removeTeamMember(
  tx: Tx,
  teamId: number,
  volunteerId: number,
  actor: TeamActor,
) {
  const { team, role } = await lockForManager(tx, teamId, actor)
  const target = await roleIn(tx, teamId, volunteerId)
  if (target === TeamMembershipRole.leader && !canSetTeamLeader(actor.access)) {
    throw new ORPCError('FORBIDDEN', { message: 'Only a global admin can remove the leader' })
  }
  if (target === TeamMembershipRole.deputy && !canAppointTeamDeputies(actor.access, team, role)) {
    throw new ORPCError('FORBIDDEN', { message: 'Only the team leader can remove a deputy' })
  }
  await tx.teamMembership.deleteMany({ where: { teamId, volunteerId } })
  await withdrawInvitesIfNotManaging(tx, volunteerId, teamId)
  if (target === TeamMembershipRole.leader || target === TeamMembershipRole.deputy) {
    await teamAudit(
      tx,
      target === TeamMembershipRole.leader
        ? ChapterAuditAction.TEAM_LEADER_REMOVED
        : ChapterAuditAction.TEAM_DEPUTY_REMOVED,
      team,
      volunteerId,
      actor.id,
    )
  }
}
