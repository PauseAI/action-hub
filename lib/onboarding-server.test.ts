import { describe, it, expect } from 'vitest'
import { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { createVolunteer } from '@/test/factories'
import { ELIGIBLE, ELIGIBLE_SQL } from './onboarding-server'

describe('ELIGIBLE_SQL', () => {
  it('matches exactly the accounts ELIGIBLE does, one condition broken at a time', async () => {
    const broken: Record<keyof typeof ELIGIBLE, Partial<Prisma.VolunteerUncheckedCreateInput>> = {
      deletedAt: { deletedAt: new Date() },
      suspendedAt: { suspendedAt: new Date() },
      duplicateOfId: { duplicateOfId: (await createVolunteer()).id },
      approvalStatus: { approvalStatus: 'pending' },
      emailConfirmed: { emailConfirmed: false },
    }
    // A condition added to ELIGIBLE fails the type of `broken` until it is covered here too.
    expect(Object.keys(broken).sort()).toEqual(Object.keys(ELIGIBLE).sort())
    const ids = [
      (await createVolunteer()).id,
      ...(await Promise.all(Object.values(broken).map((o) => createVolunteer(o)))).map((v) => v.id),
    ]
    const bySql = await prisma.$queryRaw<{ id: number }[]>`
      SELECT id FROM volunteers WHERE ${ELIGIBLE_SQL} AND id IN (${Prisma.join(ids)})`
    const byPrisma = await prisma.volunteer.findMany({
      where: { ...ELIGIBLE, id: { in: ids } },
      select: { id: true },
    })
    expect(bySql.map((r) => r.id)).toEqual([ids[0]])
    expect(byPrisma.map((r) => r.id)).toEqual([ids[0]])
  })
})
