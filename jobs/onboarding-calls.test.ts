import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { setLumaClient } from '@/lib/luma'
import {
  DEFAULT_LUMA_COVER_URL,
  DEFAULT_LUMA_DESCRIPTION,
  DEFAULT_LUMA_TITLE,
} from '@/lib/onboarding'
import { ONBOARDING_SUBJECTS } from '@/lib/onboarding-emails'
import { createOnboardingCall, createOnboardingMember } from '@/test/factories'
import { calendarInvites, emails, linkParam } from '@/test/fakes/email'
import { luma } from '@/test/fakes/luma'
import { anon } from '@/test/rpc'
import { runOnboardingCallsJob } from './onboarding-calls'

const DAY = 24 * 60 * 60 * 1000
// The slots are checked against a fixed month; everything else runs from the real now, since
// a reminder's link stops working once its call has started.
const december = new Date('2026-12-01T09:00:00Z')
const now = new Date()
const inDays = (days: number) => new Date(now.getTime() + days * DAY)
const MEET = 'https://meet.google.com/abc-defg-hij'

beforeEach(async () => {
  await prisma.onboardingCall.deleteMany()
  await prisma.onboardingSlot.deleteMany()
  await prisma.onboardingMember.deleteMany()
  await prisma.onboardingSettings.upsert({
    where: { id: 1 },
    create: { id: 1, meetLink: MEET },
    update: { meetLink: MEET, lumaLeaseUntil: null },
  })
})

describe('making calls from the regular slots', () => {
  it('makes each slot’s calls for the next four weeks, once', async () => {
    // The fortnight: Call C and Call B in its first week, Call A in its second.
    const slot = (name: string, firstDay: string, time: string) =>
      prisma.onboardingSlot.create({
        data: { name, firstDay: new Date(firstDay), everyWeeks: 2, time },
      })
    await slot('Call C', '2026-12-01', '09:00')
    await slot('Call B', '2026-12-03', '16:00')
    await slot('Call A', '2026-12-09', '14:00')
    expect(await runOnboardingCallsJob(december)).toMatchObject({ made: 5 })
    const calls = await prisma.onboardingCall.findMany({ orderBy: { startsAt: 'asc' } })
    expect(calls.map((c) => [c.name, c.startsAt.toISOString()])).toEqual([
      ['Call B', '2026-12-03T16:00:00.000Z'],
      ['Call A', '2026-12-09T14:00:00.000Z'],
      ['Call C', '2026-12-15T09:00:00.000Z'],
      ['Call B', '2026-12-17T16:00:00.000Z'],
      ['Call A', '2026-12-23T14:00:00.000Z'],
    ])
    expect((await runOnboardingCallsJob(december)).made).toBe(0)
  })

  it('makes no call for a time already past today, nor again on a day whose call was moved', async () => {
    const slot = await prisma.onboardingSlot.create({
      data: { name: 'Call A', firstDay: new Date('2026-12-01'), everyWeeks: 1, time: '08:00' },
    })
    await runOnboardingCallsJob(new Date('2026-12-15T09:00:00Z'))
    const calls = await prisma.onboardingCall.findMany({ orderBy: { startsAt: 'asc' } })
    expect(calls.map((c) => c.startsAt.toISOString())).toEqual([
      '2026-12-22T08:00:00.000Z',
      '2026-12-29T08:00:00.000Z',
      '2027-01-05T08:00:00.000Z',
    ])
    await prisma.onboardingCall.update({
      where: { id: calls[0].id },
      data: { startsAt: new Date('2026-12-22T15:00:00Z') },
    })
    await prisma.onboardingSlot.update({ where: { id: slot.id }, data: { time: '09:00' } })
    expect((await runOnboardingCallsJob(new Date('2026-12-15T09:00:00Z'))).made).toBe(0)
  })
})

describe('reminding hosts', () => {
  it('asks the host four days before, once, with links that need no sign-in', async () => {
    const host = await createOnboardingMember()
    const later = await createOnboardingCall({ hostId: host.id, startsAt: inDays(10) })
    const call = await createOnboardingCall({ hostId: host.id, startsAt: inDays(3) })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ reminded: 1 })
    const email = emails.lastTo(host.email!)
    expect(email.subject).toBe(ONBOARDING_SUBJECTS.reminder(call.startsAt))
    expect(email.html).toContain(MEET)
    expect(email.html).toContain('I need cover')
    expect(linkParam(email, 'token')).toBe(call.actionToken)
    expect(calendarInvites(email)).toEqual([
      expect.objectContaining({ method: 'REQUEST', uid: expect.stringContaining(`-${call.id}@`) }),
    ])

    expect((await runOnboardingCallsJob(now)).reminded).toBe(0)
    await anon().onboarding.respond({ token: linkParam(email, 'token'), answer: 'on' })
    const confirmed = await prisma.onboardingCall.findUniqueOrThrow({ where: { id: call.id } })
    expect(confirmed.confirmedAt).not.toBeNull()
    expect(
      (await prisma.onboardingCall.findUniqueOrThrow({ where: { id: later.id } })).remindedAt,
    ).toBeNull()
  })

  it('sends nothing to a host with no address', async () => {
    const host = await createOnboardingMember('MEMBER', { email: null })
    await createOnboardingCall({ hostId: host.id, startsAt: inDays(3) })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ reminded: 0 })
    expect(emails.sent).toHaveLength(0)
  })

  it('carries on when a reminder cannot be sent, and sends it next run', async () => {
    const host = await createOnboardingMember()
    await createOnboardingCall({ hostId: host.id, startsAt: inDays(3) })
    emails.failNext()
    expect(await runOnboardingCallsJob(now)).toMatchObject({ reminded: 0 })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ reminded: 1 })
    expect(emails.lastTo(host.email!).subject).toContain('Are you on')
  })
})

describe('asking the team for cover', () => {
  it('emails everyone else on the team when the host asks for cover, until someone takes it', async () => {
    const host = await createOnboardingMember('MEMBER', { name: 'Jo Host' })
    const other = await createOnboardingMember()
    const suspended = await createOnboardingMember('MEMBER', { suspendedAt: now })
    const call = await createOnboardingCall({
      hostId: host.id,
      startsAt: inDays(9),
      coverRequestedAt: now,
    })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ asked: 1 })
    expect(emails.to(host.email!)).toHaveLength(0)
    expect(emails.to(suspended.email!)).toHaveLength(0)
    const asked = emails.lastTo(other.email!)
    expect(asked.subject).toBe(ONBOARDING_SUBJECTS.cover(call.startsAt))
    expect(asked.html).toContain('Jo Host can&#x27;t make it and has asked for cover')
    expect((await runOnboardingCallsJob(now)).asked).toBe(0)
  })

  it('asks when a host has not confirmed two days before, and when nobody hosts a close call', async () => {
    const host = await createOnboardingMember('MEMBER', { name: 'Pat Quiet' })
    const other = await createOnboardingMember()
    await createOnboardingCall({ hostId: host.id, startsAt: inDays(1.5), remindedAt: now })
    await createOnboardingCall({ startsAt: inDays(3) })
    await createOnboardingCall({ hostId: host.id, startsAt: inDays(1), confirmedAt: now })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ asked: 2 })
    const html = emails.to(other.email!).map((e) => e.html)
    expect(html.some((h) => h.includes('Pat Quiet hasn&#x27;t said they&#x27;re on yet'))).toBe(
      true,
    )
    expect(html.some((h) => h.includes('Nobody is hosting it yet'))).toBe(true)
  })

  it('asks again next run when nobody on the team could be emailed', async () => {
    const other = await createOnboardingMember()
    await createOnboardingCall({ startsAt: inDays(3) })
    emails.failNext()
    expect(await runOnboardingCallsJob(now)).toMatchObject({ asked: 0 })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ asked: 1 })
    expect(emails.to(other.email!)).toHaveLength(1)
  })
})

describe('hosts who have gone', () => {
  it('frees the calls of a host who left the team or whose account was suspended', async () => {
    const suspended = await createOnboardingMember()
    const gone = await createOnboardingMember()
    const staying = await createOnboardingMember()
    const a = await createOnboardingCall({ hostId: suspended.id, startsAt: inDays(9) })
    const b = await createOnboardingCall({ hostId: gone.id, startsAt: inDays(9) })
    const c = await createOnboardingCall({ hostId: staying.id, startsAt: inDays(9) })
    await prisma.volunteer.update({ where: { id: suspended.id }, data: { suspendedAt: now } })
    await prisma.onboardingMember.delete({ where: { volunteerId: gone.id } })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ freed: 2 })
    const hosts = await prisma.onboardingCall.findMany({
      where: { id: { in: [a.id, b.id, c.id] } },
      orderBy: { id: 'asc' },
    })
    expect(hosts.map((h) => h.hostId)).toEqual([null, null, staying.id])
    expect(hosts[0].actionToken).not.toBe(a.actionToken)
  })
})

describe('keeping Luma in step', () => {
  afterEach(() => {
    setLumaClient(luma)
  })

  it('puts each call on Luma with the Meet link, and reads its page and registrations', async () => {
    const call = await createOnboardingCall({ startsAt: inDays(5) })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ created: 1 })
    const [event] = luma.live
    expect(event).toMatchObject({
      name: DEFAULT_LUMA_TITLE,
      descriptionMd: DEFAULT_LUMA_DESCRIPTION,
      startAt: call.startsAt,
      endAt: new Date(call.startsAt.getTime() + 60 * 60 * 1000),
      meetingUrl: MEET,
      coverUrl: DEFAULT_LUMA_COVER_URL,
    })
    luma.setGuests(event.id, 2)
    expect(await runOnboardingCallsJob(now)).toMatchObject({ created: 0, updated: 0 })
    expect(await prisma.onboardingCall.findUniqueOrThrow({ where: { id: call.id } })).toMatchObject(
      { lumaEventId: event.id, lumaUrl: `https://luma.com/${event.id}`, lumaGuests: 2 },
    )
  })

  it('sends the cover saved while a run is under way to the calls it has yet to reach', async () => {
    await createOnboardingCall({ startsAt: inDays(5) })
    await createOnboardingCall({ startsAt: inDays(6) })
    const newCover = 'https://images.lumacdn.com/uploads/new.png'
    const create = luma.createEvent.bind(luma)
    const spy = vi.spyOn(luma, 'createEvent').mockImplementationOnce(async (event) => {
      await prisma.onboardingSettings.update({ where: { id: 1 }, data: { lumaCoverUrl: newCover } })
      return create(event)
    })
    try {
      await runOnboardingCallsJob(now)
    } finally {
      spy.mockRestore()
    }
    expect(luma.live.map((e) => e.coverUrl)).toEqual([DEFAULT_LUMA_COVER_URL, newCover])
  })

  it('uses the lead’s title, description and cover, and makes the call’s host a host of the event', async () => {
    await prisma.onboardingSettings.update({
      where: { id: 1 },
      data: {
        lumaTitle: 'Welcome!',
        lumaDescription: 'Come along',
        lumaCoverUrl: 'https://images.lumacdn.com/uploads/ours.png',
      },
    })
    const first = await createOnboardingMember()
    const second = await createOnboardingMember()
    const call = await createOnboardingCall({ startsAt: inDays(5), hostId: first.id })
    await runOnboardingCallsJob(now)
    const [event] = luma.live
    expect(event).toMatchObject({
      name: 'Welcome!',
      descriptionMd: 'Come along',
      coverUrl: 'https://images.lumacdn.com/uploads/ours.png',
      hosts: [first.email],
    })
    await prisma.onboardingCall.update({
      where: { id: call.id },
      data: { hostId: second.id, lumaStale: true },
    })
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual([second.email])
    await prisma.onboardingMember.update({
      where: { volunteerId: second.id },
      data: { lumaEmail: 'own@luma.test' },
    })
    await prisma.onboardingCall.update({ where: { id: call.id }, data: { lumaStale: true } })
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual(['own@luma.test'])
    // An Action Hub address that was never confirmed is not made a host.
    await prisma.onboardingMember.update({
      where: { volunteerId: second.id },
      data: { lumaEmail: null },
    })
    await prisma.volunteer.update({ where: { id: second.id }, data: { emailConfirmed: false } })
    await prisma.onboardingCall.update({ where: { id: call.id }, data: { lumaStale: true } })
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual([])
    await prisma.volunteer.update({ where: { id: second.id }, data: { emailConfirmed: true } })
    await prisma.onboardingCall.update({
      where: { id: call.id },
      data: { hostId: null, lumaStale: true },
    })
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual([])
  })

  it('moves an event whose call moved, and cancels one whose call was cancelled', async () => {
    const call = await createOnboardingCall({ startsAt: inDays(5) })
    await runOnboardingCallsJob(now)
    await prisma.onboardingCall.update({
      where: { id: call.id },
      data: { startsAt: inDays(6), lumaStale: true },
    })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ updated: 1 })
    expect(luma.live[0].startAt).toEqual(inDays(6))
    await prisma.onboardingCall.update({
      where: { id: call.id },
      data: { cancelledAt: now, lumaStale: true },
    })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ cancelled: 1 })
    expect(luma.live).toHaveLength(0)
    // Touched again, as by a change of host, it does not ask Luma to cancel it twice.
    await prisma.onboardingCall.update({ where: { id: call.id }, data: { lumaStale: true } })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ cancelled: 0 })
  })

  it('cancels an event whose call was cancelled as it started, and moves one moved far ahead', async () => {
    const late = await createOnboardingCall({ startsAt: inDays(1) })
    const moved = await createOnboardingCall({ startsAt: inDays(2) })
    await runOnboardingCallsJob(now)
    const [lateEvent, movedEvent] = luma.live
    await prisma.onboardingCall.update({
      where: { id: late.id },
      data: {
        startsAt: new Date(now.getTime() - 10 * 60 * 1000),
        cancelledAt: now,
        lumaStale: true,
      },
    })
    await prisma.onboardingCall.update({
      where: { id: moved.id },
      data: { startsAt: inDays(42), lumaStale: true },
    })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ cancelled: 1, updated: 1 })
    expect(lateEvent.cancelled).toBe(true)
    expect(movedEvent.startAt).toEqual(inDays(42))
  })

  /** Holds the next createEvent until the returned `release` is called. */
  function holdNextCreate() {
    const create = luma.createEvent.bind(luma)
    let release!: () => void
    const held = new Promise<void>((resolve) => (release = resolve))
    let entered!: () => void
    const inLuma = new Promise<void>((resolve) => (entered = resolve))
    luma.createEvent = async (event) => {
      luma.createEvent = create
      entered()
      await held
      return create(event)
    }
    return { inLuma, release }
  }

  it('leaves Luma to the run already talking to it, so no call gets two events', async () => {
    await createOnboardingCall({ startsAt: inDays(5) })
    await createOnboardingCall({ startsAt: inDays(6) })
    const { inLuma, release } = holdNextCreate()
    const first = runOnboardingCallsJob(now)
    await inLuma
    expect(await runOnboardingCallsJob(now)).toMatchObject({ luma: 'busy' })
    release()
    expect(await first).toMatchObject({ created: 2 })
    expect(luma.events.size).toBe(2)
  })

  it('skips a call deleted between being claimed and read', async () => {
    await createOnboardingCall({ startsAt: inDays(5) })
    const later = await createOnboardingCall({ startsAt: inDays(6) })
    const real = prisma.onboardingCall.updateMany.bind(prisma.onboardingCall)
    const spy = vi.spyOn(prisma.onboardingCall, 'updateMany')
    spy.mockImplementation((async (args: {
      where: { id?: number }
      data: { lumaStale?: boolean }
    }) => {
      const result = await real(args as never)
      if (args.where.id === later.id && args.data.lumaStale === false) {
        await prisma.onboardingCall.delete({ where: { id: later.id } })
      }
      return result
    }) as never)
    try {
      expect(await runOnboardingCallsJob(now)).toMatchObject({ created: 1 })
    } finally {
      spy.mockRestore()
    }
  })

  it('stops when another run took Luma over after its lease ran out, and takes a dead one’s', async () => {
    await createOnboardingCall({ startsAt: inDays(5) })
    await createOnboardingCall({ startsAt: inDays(6) })
    const { inLuma, release } = holdNextCreate()
    const run = runOnboardingCallsJob(now)
    await inLuma
    const takenOver = new Date(Date.now() + 60_000)
    await prisma.onboardingSettings.update({
      where: { id: 1 },
      data: { lumaLeaseUntil: takenOver },
    })
    release()
    await expect(run).rejects.toThrow('another run took over Luma')
    expect(luma.events.size).toBe(1)
    // Its lease, the other run's, is left alone.
    expect(
      (await prisma.onboardingSettings.findUniqueOrThrow({ where: { id: 1 } })).lumaLeaseUntil,
    ).toEqual(takenOver)
    await prisma.onboardingSettings.update({
      where: { id: 1 },
      data: { lumaLeaseUntil: new Date(Date.now() - 1000) },
    })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ created: 1 })
  })

  it('takes a host off an event however long after the call they come off it', async () => {
    const host = await createOnboardingMember()
    const call = await createOnboardingCall({ startsAt: inDays(5), hostId: host.id })
    await runOnboardingCallsJob(now)
    const [event] = luma.live
    await prisma.onboardingCall.update({
      where: { id: call.id },
      data: { startsAt: inDays(-1), hostId: null, lumaStale: true },
    })
    const updateEvent = luma.updateEvent.bind(luma)
    luma.updateEvent = async () => {
      throw new Error('Luma refuses to change a past event')
    }
    try {
      await runOnboardingCallsJob(now)
    } finally {
      luma.updateEvent = updateEvent
    }
    expect(event.hosts).toEqual([])
    const after = await prisma.onboardingCall.findUniqueOrThrow({ where: { id: call.id } })
    expect(after.lumaHostEmail).toBeNull()
  })

  it('takes a host who has gone off past events, without touching the events themselves', async () => {
    const suspended = await createOnboardingMember()
    const removed = await createOnboardingMember()
    const deleted = await createOnboardingMember()
    const stays = await createOnboardingMember()
    const calls = []
    for (const [i, host] of [suspended, removed, deleted, stays].entries()) {
      calls.push(await createOnboardingCall({ startsAt: inDays(5 + i), hostId: host.id }))
    }
    await runOnboardingCallsJob(now)
    const events = [...luma.live]
    for (const c of calls) {
      await prisma.onboardingCall.update({
        where: { id: c.id },
        data: { startsAt: inDays(-3), lumaStale: false },
      })
    }
    await prisma.volunteer.update({ where: { id: suspended.id }, data: { suspendedAt: now } })
    await prisma.onboardingMember.delete({ where: { volunteerId: removed.id } })
    await prisma.volunteer.update({ where: { id: deleted.id }, data: { deletedAt: now } })
    const updateEvent = luma.updateEvent.bind(luma)
    luma.updateEvent = async () => {
      throw new Error('Luma refuses to change a past event')
    }
    try {
      await runOnboardingCallsJob(now)
    } finally {
      luma.updateEvent = updateEvent
    }
    expect(events.map((e) => e.hosts)).toEqual([[], [], [], [stays.email]])
    const after = await prisma.onboardingCall.findMany({ orderBy: { id: 'asc' } })
    expect(after.map((c) => c.lumaHostEmail)).toEqual([null, null, null, stays.email])
    expect(after.map((c) => c.hostId)).toEqual(calls.map((c) => c.hostId))
  })

  it('reports Luma’s failure, not the lease’s, when both fail', async () => {
    await createOnboardingCall({ startsAt: inDays(5) })
    luma.failNext()
    const real = prisma.onboardingSettings.updateMany.bind(prisma.onboardingSettings)
    const spy = vi.spyOn(prisma.onboardingSettings, 'updateMany')
    spy.mockImplementation((async (args: { data: { lumaLeaseUntil?: Date | null } }) => {
      if (args.data.lumaLeaseUntil === null) throw new Error('database gone')
      return real(args as never)
    }) as never)
    try {
      await expect(runOnboardingCallsJob(now)).rejects.toThrow('Luma is down')
    } finally {
      spy.mockRestore()
    }
    await prisma.onboardingSettings.update({ where: { id: 1 }, data: { lumaLeaseUntil: null } })
  })

  it('sends a call as it is when Luma gets to it, not as the run found it', async () => {
    await createOnboardingCall({ startsAt: inDays(5) })
    const later = await createOnboardingCall({ startsAt: inDays(6) })
    const { inLuma, release } = holdNextCreate()
    const run = runOnboardingCallsJob(now)
    await inLuma
    await prisma.onboardingCall.update({
      where: { id: later.id },
      data: { startsAt: inDays(8), lumaStale: true },
    })
    release()
    await run
    expect(luma.live.map((e) => e.startAt)).toEqual([inDays(5), inDays(8)])
  })

  it('puts a host’s new address on their events once it is confirmed', async () => {
    const host = await createOnboardingMember()
    await createOnboardingCall({ startsAt: inDays(5), hostId: host.id })
    await runOnboardingCallsJob(now)
    const [event] = luma.live
    expect(event.hosts).toEqual([host.email])
    await prisma.volunteer.update({
      where: { id: host.id },
      data: { email: `new-${host.email}`, emailConfirmed: false },
    })
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual([])
    await prisma.volunteer.update({ where: { id: host.id }, data: { emailConfirmed: true } })
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual([`new-${host.email}`])
    await prisma.onboardingMember.update({
      where: { volunteerId: host.id },
      data: { lumaEmail: 'own@luma.test' },
    })
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual(['own@luma.test'])
  })

  it('leaves Luma alone for a call cancelled before it got there, and for one too far ahead', async () => {
    await createOnboardingCall({ startsAt: inDays(5), cancelledAt: now })
    await createOnboardingCall({ startsAt: inDays(40) })
    expect(await runOnboardingCallsJob(now)).toMatchObject({ created: 0, cancelled: 0 })
    expect(luma.events.size).toBe(0)
  })

  it('does not lose track of the event’s host when Luma fails between taking one off and adding the next', async () => {
    const first = await createOnboardingMember()
    const second = await createOnboardingMember()
    const call = await createOnboardingCall({ startsAt: inDays(5), hostId: first.id })
    await runOnboardingCallsJob(now)
    await prisma.onboardingCall.update({
      where: { id: call.id },
      data: { hostId: second.id, lumaStale: true },
    })
    const event = luma.live[0]
    const addHost = luma.addHost.bind(luma)
    luma.addHost = async () => {
      throw new Error('Luma is down')
    }
    await expect(runOnboardingCallsJob(now)).rejects.toThrow('Luma is down')
    luma.addHost = addHost
    expect(event.hosts).toEqual([])
    await runOnboardingCallsJob(now)
    expect(event.hosts).toEqual([second.email])
  })

  it('reads the event’s page on a later run when it could not right after creating it', async () => {
    const call = await createOnboardingCall({ startsAt: inDays(20) })
    const getEvent = luma.getEvent.bind(luma)
    luma.getEvent = async () => {
      throw new Error('Luma is down')
    }
    await expect(runOnboardingCallsJob(now)).rejects.toThrow('Luma is down')
    luma.getEvent = getEvent
    await runOnboardingCallsJob(now)
    expect(
      (await prisma.onboardingCall.findUniqueOrThrow({ where: { id: call.id } })).lumaUrl,
    ).toBe(`https://luma.com/${luma.live[0].id}`)
    expect(luma.live).toHaveLength(1)
  })

  it('tries again next run when Luma fails, and fails the run so it shows', async () => {
    const call = await createOnboardingCall({ startsAt: inDays(5) })
    luma.failNext()
    await expect(runOnboardingCallsJob(now)).rejects.toThrow(`Luma: call ${call.id}: Luma is down`)
    expect(await runOnboardingCallsJob(now)).toMatchObject({ created: 1 })
    luma.failNext()
    await expect(runOnboardingCallsJob(now)).rejects.toThrow(
      `Luma: guests of call ${call.id}: Luma is down`,
    )
  })

  it('does nothing with Luma where it is off', async () => {
    setLumaClient(null)
    await createOnboardingCall({ startsAt: inDays(5) })
    expect(await runOnboardingCallsJob(now)).toEqual({
      freed: 0,
      made: 0,
      reminded: 0,
      asked: 0,
      luma: 'off',
    })
  })
})
