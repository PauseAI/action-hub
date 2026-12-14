import { ORPCError } from '@orpc/server'
import type { Prisma } from '@/generated/prisma/client'
import { TeamMembershipRole } from '@/generated/prisma/enums'
import { assertActive, assertActiveById } from './suspension'

type Tx = Prisma.TransactionClient

/**
 * Changes to who runs a team (lib/team-access.ts). Each locks the team's row first, so two
 * changes at once cannot leave it with two leaders.
 */
async function lockTeam(tx: Tx, teamId: number) {
  const [team] = await tx.$queryRaw<{ id: number }[]>`
    SELECT id FROM teams WHERE id = ${teamId} FOR UPDATE`
  if (!team) throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
}

/**
 * Makes `volunteerId` the team's leader, adding them to it if they are not in it, or leaves it
 * without one (null). The leader before them stays on as a member.
 */
export async function setTeamLeader(tx: Tx, teamId: number, volunteerId: number | null) {
  await lockTeam(tx, teamId)
  if (volunteerId !== null) {
    const volunteer = await tx.volunteer.findFirst({
      where: { id: volunteerId, deletedAt: null },
      select: { id: true, name: true, suspendedAt: true },
    })
    if (!volunteer) throw new ORPCError('NOT_FOUND', { message: 'Volunteer not found' })
    assertActive(volunteer)
  }
  await tx.teamMembership.updateMany({
    where: {
      teamId,
      role: TeamMembershipRole.leader,
      ...(volunteerId !== null && { volunteerId: { not: volunteerId } }),
    },
    data: { role: TeamMembershipRole.member },
  })
  if (volunteerId === null) return
  await tx.teamMembership.upsert({
    where: { teamId_volunteerId: { teamId, volunteerId } },
    create: { teamId, volunteerId, role: TeamMembershipRole.leader },
    update: { role: TeamMembershipRole.leader },
  })
}

/** Makes a member a deputy, or a deputy a member. The leader's role is changed by setTeamLeader. */
export async function setTeamDeputy(tx: Tx, teamId: number, volunteerId: number, deputy: boolean) {
  await lockTeam(tx, teamId)
  const membership = await tx.teamMembership.findUnique({
    where: { teamId_volunteerId: { teamId, volunteerId } },
  })
  if (!membership) throw new ORPCError('NOT_FOUND', { message: 'Not a team member' })
  if (membership.role === TeamMembershipRole.leader) {
    throw new ORPCError('BAD_REQUEST', { message: 'Only a global admin can change the leader' })
  }
  if (deputy) await assertActiveById(volunteerId, tx)
  await tx.teamMembership.update({
    where: { id: membership.id },
    data: { role: deputy ? TeamMembershipRole.deputy : TeamMembershipRole.member },
  })
}
