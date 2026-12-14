import { describe, it, expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import { NO_ACCESS } from '@/lib/chapter-access'
import { createTeam, createVolunteer } from '@/test/factories'
import { setTeamLeader } from './team-roles'

describe('setTeamLeader', () => {
  it('refuses anyone but a global admin, whatever called it', async () => {
    const team = await createTeam()
    const someone = await createVolunteer()
    await expect(
      prisma.$transaction((tx) =>
        setTeamLeader(tx, team.id, someone.id, { id: someone.id, access: NO_ACCESS }),
      ),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await prisma.teamMembership.count({ where: { teamId: team.id } })).toBe(0)
  })
})
