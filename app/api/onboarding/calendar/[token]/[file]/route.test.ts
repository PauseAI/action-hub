import { beforeEach, describe, expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { createOnboardingCall, createOnboardingMember } from '@/test/factories'
import { GET } from './route'

const DAY = 24 * 60 * 60 * 1000
const inDays = (days: number) => new Date(Date.now() + days * DAY)

beforeEach(async () => {
  await prisma.onboardingCall.deleteMany()
  await prisma.onboardingMember.deleteMany()
})

const fetchFeed = (token: string, file: string) =>
  GET(new Request(`http://localhost/api/onboarding/calendar/${token}/${file}`), {
    params: Promise.resolve({ token, file }),
  })

/** Each event's SUMMARY, unfolded. */
const summaries = (ics: string) =>
  [...ics.replace(/\r\n /g, '').matchAll(/^SUMMARY:(.*)$/gm)].map((m) => m[1])

async function withFeed(name: string) {
  const member = await createOnboardingMember('MEMBER', { name })
  const { calendarToken } = await prisma.onboardingMember.update({
    where: { volunteerId: member.id },
    data: { calendarToken: `feed-${member.id}` },
  })
  return { member, token: calendarToken! }
}

describe('a member’s calendar feed', () => {
  it('holds the calls they host, or every live call, and none long past or cancelled', async () => {
    const { member, token } = await withFeed('Max Member')
    const { member: other } = await withFeed('Alex Other')
    await createOnboardingCall({ name: 'Mine', hostId: member.id, confirmedAt: new Date() })
    await createOnboardingCall({ name: 'Theirs', hostId: other.id, startsAt: inDays(8) })
    await createOnboardingCall({ name: 'Open', startsAt: inDays(9) })
    await createOnboardingCall({ name: 'Last week', hostId: member.id, startsAt: inDays(-7) })
    await createOnboardingCall({ name: 'Long ago', hostId: member.id, startsAt: inDays(-40) })
    await createOnboardingCall({ name: 'Off', hostId: member.id, cancelledAt: new Date() })

    const mine = await fetchFeed(token, 'mine.ics')
    expect(mine.status).toBe(200)
    expect(mine.headers.get('content-type')).toBe('text/calendar; charset=utf-8')
    expect(mine.headers.get('cache-control')).toBe('private, no-store')
    expect(summaries(await mine.text())).toEqual([
      'PauseAI welcome call (Last week)',
      'PauseAI welcome call (Mine)',
    ])

    const all = await fetchFeed(token, 'all.ics')
    expect(summaries(await all.text())).toEqual([
      'PauseAI welcome call (Last week): you host (not confirmed yet)',
      'PauseAI welcome call (Mine): you host',
      'PauseAI welcome call (Theirs): Alex Other (not confirmed yet)',
      'PauseAI welcome call (Open): needs a host',
    ])
  })

  it('is not found for an unknown token or file, or a member who left or was suspended', async () => {
    const { member, token } = await withFeed('Max Member')
    expect((await fetchFeed('nope', 'mine.ics')).status).toBe(404)
    expect((await fetchFeed(token, 'other.ics')).status).toBe(404)
    expect((await fetchFeed(token, 'constructor')).status).toBe(404)
    expect((await fetchFeed('x'.repeat(101), 'mine.ics')).status).toBe(404)
    await prisma.volunteer.update({ where: { id: member.id }, data: { suspendedAt: new Date() } })
    expect((await fetchFeed(token, 'mine.ics')).status).toBe(404)
    await prisma.volunteer.update({ where: { id: member.id }, data: { suspendedAt: null } })
    expect((await fetchFeed(token, 'mine.ics')).status).toBe(200)
    await prisma.onboardingMember.delete({ where: { volunteerId: member.id } })
    expect((await fetchFeed(token, 'mine.ics')).status).toBe(404)
  })
})
