import { describe, it, expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import { createVolunteer } from '@/test/factories'
import { runEmailHousekeepingJob } from './email-housekeeping'

describe('email housekeeping', () => {
  it('drops send counts and SNS message ids over a day old, and keeps the rest', async () => {
    const hoursAgo = (n: number) => new Date(Date.now() - n * 60 * 60 * 1000)
    const [old, recent] = [hoursAgo(25), hoursAgo(1)]
    await prisma.emailSendCount.createMany({
      data: [
        { hour: old, bucket: 'bulk', count: 3 },
        { hour: recent, bucket: 'bulk', count: 4 },
      ],
    })
    await prisma.snsMessage.createMany({
      data: [
        { messageId: 'old', receivedAt: old },
        { messageId: 'recent', receivedAt: recent },
      ],
    })
    expect(await runEmailHousekeepingJob()).toEqual({
      sendCounts: 1,
      snsMessages: 1,
      claudeConnections: 0,
      claudeWarnings: 0,
    })
    expect(await prisma.emailSendCount.findMany({ select: { hour: true } })).toEqual([
      { hour: recent },
    ])
    expect(await prisma.snsMessage.findMany({ select: { messageId: true } })).toEqual([
      { messageId: 'recent' },
    ])
  })

  it('drops connections to Claude that have run out, and sign-ins never finished', async () => {
    const { id: volunteerId } = await createVolunteer()
    const inHours = (n: number) => new Date(Date.now() + n * 60 * 60 * 1000)
    const add = (codeHash: string, refreshExpiresAt: Date | null, codeExpiresAt = inHours(-1)) =>
      prisma.claudeConnection.create({
        data: {
          volunteerId,
          scopes: [],
          codeHash,
          codeChallenge: 'c',
          approvedUntil: inHours(1000),
          codeExpiresAt,
          refreshExpiresAt,
        },
      })
    await add('live', inHours(1))
    await add('run out', inHours(-1))
    await add('never finished', null)
    await add('being finished', null, inHours(1))
    expect(await runEmailHousekeepingJob()).toMatchObject({ claudeConnections: 2 })
    expect(
      (await prisma.claudeConnection.findMany({ orderBy: { id: 'asc' } })).map((c) => c.codeHash),
    ).toEqual(['live', 'being finished'])
  })
})
