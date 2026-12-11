import { beforeEach, describe, it, expect, vi } from 'vitest'
import sharp from 'sharp'
import { prisma } from '@/lib/prisma'
import { ONBOARDING_SUBJECTS } from '@/lib/onboarding-emails'
import {
  createAdmin,
  createChapter,
  createOnboardingCall,
  createOnboardingMember,
  createVolunteer,
} from '@/test/factories'
import { calendarInvites, emails, linkParam } from '@/test/fakes/email'
import { setLumaClient } from '@/lib/luma'
import { luma } from '@/test/fakes/luma'
import { rateLimit } from '@/test/fakes/rate-limit'
import { anon, clientAs } from '@/test/rpc'

const forbidden = { code: 'FORBIDDEN' }
const notFound = { code: 'NOT_FOUND' }
const conflict = { code: 'CONFLICT' }
const badRequest = { code: 'BAD_REQUEST' }

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const inDays = (days: number) => new Date(Date.now() + days * DAY)
const call = (id: number) => prisma.onboardingCall.findUniqueOrThrow({ where: { id } })

beforeEach(async () => {
  await prisma.onboardingCall.deleteMany()
  await prisma.onboardingSlot.deleteMany()
  await prisma.onboardingMember.deleteMany()
})

async function team() {
  const lead = await createOnboardingMember('LEAD', { name: 'Robin Lead' })
  const deputy = await createOnboardingMember('DEPUTY', { name: 'Dana Deputy' })
  const member = await createOnboardingMember('MEMBER', { name: 'Max Member' })
  const other = await createOnboardingMember('MEMBER', { name: 'Alex Other' })
  return { lead, deputy, member, other }
}

describe('who sees the section', () => {
  it('lets in the team and global admins, and nobody else', async () => {
    const { member } = await team()
    await createOnboardingCall()
    const seen = await clientAs(member).onboarding.overview()
    expect(seen).toMatchObject({ role: 'MEMBER', manages: false, isAdmin: false, lumaLive: false })
    expect(seen.calls).toHaveLength(1)
    expect(seen.members.map((m) => m.name)).toEqual([
      'Robin Lead',
      'Dana Deputy',
      'Max Member',
      'Alex Other',
    ])
    expect(await clientAs(await createAdmin()).onboarding.overview()).toMatchObject({
      role: null,
      manages: true,
      isAdmin: true,
    })
    await expect(clientAs(await createVolunteer()).onboarding.overview()).rejects.toMatchObject(
      forbidden,
    )
    await expect(anon().onboarding.overview()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
  })

  it('marks a call that has started, which is shown for an hour but takes no action', async () => {
    const { member } = await team()
    const started = await createOnboardingCall({ startsAt: new Date(Date.now() - HOUR / 2) })
    const coming = await createOnboardingCall()
    const { calls } = await clientAs(member).onboarding.overview()
    expect(calls.map((c) => [c.id, c.started])).toEqual([
      [started.id, true],
      [coming.id, false],
    ])
  })

  it('tells the app which members are on the team', async () => {
    const { lead } = await team()
    expect((await clientAs(lead).auth.me()).onboardingRole).toBe('LEAD')
    expect((await clientAs(await createVolunteer()).auth.me()).onboardingRole).toBeNull()
  })
})

describe('hosting', () => {
  it('lets a member take a call nobody hosts, and nobody take it from them', async () => {
    const { member, other } = await team()
    const c = await createOnboardingCall({ startsAt: inDays(10) })
    await clientAs(member).onboarding.take({ callId: c.id })
    const taken = await call(c.id)
    expect(taken).toMatchObject({ hostId: member.id, confirmedAt: null })
    expect(taken.actionToken).not.toBe(c.actionToken)
    await expect(clientAs(other).onboarding.take({ callId: c.id })).rejects.toMatchObject(conflict)
    await expect(clientAs(member).onboarding.take({ callId: c.id })).rejects.toMatchObject(conflict)
  })

  it('lets a member take a close call whose host has not said they are on', async () => {
    const { member, other } = await team()
    const quiet = await createOnboardingCall({ hostId: other.id, startsAt: inDays(1) })
    const sure = await createOnboardingCall({
      hostId: other.id,
      startsAt: inDays(1),
      confirmedAt: new Date(),
    })
    const overview = await clientAs(member).onboarding.overview()
    expect(overview.calls.find((c) => c.id === quiet.id)?.takeable).toBe(true)
    expect(overview.calls.find((c) => c.id === sure.id)?.takeable).toBe(false)
    await clientAs(member).onboarding.take({ callId: quiet.id })
    expect((await call(quiet.id)).hostId).toBe(member.id)
    await expect(clientAs(member).onboarding.take({ callId: sure.id })).rejects.toMatchObject(
      conflict,
    )
  })

  it('takes a close call as confirmed, so no reminder follows', async () => {
    const { member } = await team()
    const c = await createOnboardingCall({ startsAt: inDays(2) })
    await clientAs(member).onboarding.take({ callId: c.id })
    expect((await call(c.id)).confirmedAt).not.toBeNull()
  })

  it('lets only team members host: not a global admin off the team', async () => {
    const c = await createOnboardingCall()
    await expect(
      clientAs(await createAdmin()).onboarding.take({ callId: c.id }),
    ).rejects.toMatchObject(forbidden)
  })

  it('refuses a call that has passed or was cancelled, or someone else just took', async () => {
    const { member, other } = await team()
    const past = await createOnboardingCall({ startsAt: inDays(-1) })
    const cancelled = await createOnboardingCall({ cancelledAt: new Date() })
    await expect(clientAs(member).onboarding.take({ callId: past.id })).rejects.toMatchObject(
      notFound,
    )
    await expect(clientAs(member).onboarding.take({ callId: cancelled.id })).rejects.toMatchObject(
      notFound,
    )

    const c = await createOnboardingCall()
    const spy = vi.spyOn(prisma.onboardingCall, 'findUnique').mockImplementationOnce((async () => {
      const before = await call(c.id)
      await prisma.onboardingCall.update({ where: { id: c.id }, data: { hostId: other.id } })
      return before
    }) as never)
    await expect(clientAs(member).onboarding.take({ callId: c.id })).rejects.toMatchObject({
      code: 'CONFLICT',
      message: 'Someone else just took it',
    })
    spy.mockRestore()
  })

  it('lets the host confirm, ask for cover, then take the request back by confirming', async () => {
    const { member, other } = await team()
    const c = await createOnboardingCall({ hostId: member.id, teamAskedAt: new Date() })
    await expect(clientAs(other).onboarding.confirm({ callId: c.id })).rejects.toMatchObject(
      forbidden,
    )
    await clientAs(member).onboarding.requestCover({ callId: c.id })
    expect(await call(c.id)).toMatchObject({ confirmedAt: null, teamAskedAt: null })
    expect((await call(c.id)).coverRequestedAt).not.toBeNull()

    await clientAs(other).onboarding.take({ callId: c.id })
    expect(await call(c.id)).toMatchObject({ hostId: other.id, coverRequestedAt: null })

    await clientAs(other).onboarding.requestCover({ callId: c.id })
    await clientAs(other).onboarding.confirm({ callId: c.id })
    expect(await call(c.id)).toMatchObject({ coverRequestedAt: null })
    expect((await call(c.id)).confirmedAt).not.toBeNull()
  })

  it('lets the lead ask for cover on a host’s behalf, but not a member', async () => {
    const { lead, member, other } = await team()
    const c = await createOnboardingCall({ hostId: member.id })
    await expect(clientAs(other).onboarding.requestCover({ callId: c.id })).rejects.toMatchObject(
      forbidden,
    )
    await clientAs(lead).onboarding.requestCover({ callId: c.id })
    const open = await createOnboardingCall()
    await expect(clientAs(lead).onboarding.requestCover({ callId: open.id })).rejects.toMatchObject(
      badRequest,
    )
  })

  it('swaps two calls’ hosts and tells the other host', async () => {
    const { member, other } = await team()
    const mine = await createOnboardingCall({ hostId: member.id, confirmedAt: new Date() })
    const theirs = await createOnboardingCall({ hostId: other.id, startsAt: inDays(14) })
    await clientAs(member).onboarding.swap({ callId: mine.id, withCallId: theirs.id })
    expect(await call(mine.id)).toMatchObject({ hostId: other.id, confirmedAt: null })
    expect(await call(theirs.id)).toMatchObject({ hostId: member.id })
    expect(emails.to(other.email!)[0].subject).toBe(ONBOARDING_SUBJECTS.swapped('Max Member'))
  })

  it('counts swapping onto a close call as saying "I\'m on", so the team is not asked', async () => {
    const { member, other } = await team()
    const mine = await createOnboardingCall({ hostId: member.id, startsAt: inDays(10) })
    const theirs = await createOnboardingCall({ hostId: other.id, startsAt: inDays(1.25) })
    await clientAs(member).onboarding.swap({ callId: mine.id, withCallId: theirs.id })
    expect((await call(theirs.id)).confirmedAt).not.toBeNull()
    expect((await call(mine.id)).confirmedAt).toBeNull()
  })

  it('refuses a swap that is not the host’s, or with a call nobody else hosts', async () => {
    const { member, other } = await team()
    const mine = await createOnboardingCall({ hostId: member.id })
    const open = await createOnboardingCall()
    const theirs = await createOnboardingCall({ hostId: other.id })
    await expect(
      clientAs(other).onboarding.swap({ callId: mine.id, withCallId: theirs.id }),
    ).rejects.toMatchObject(forbidden)
    await expect(
      clientAs(member).onboarding.swap({ callId: mine.id, withCallId: open.id }),
    ).rejects.toMatchObject(badRequest)
  })

  it('refuses a swap when one of the calls changed meanwhile', async () => {
    const { member, other, deputy } = await team()
    const mine = await createOnboardingCall({ hostId: member.id })
    const theirs = await createOnboardingCall({ hostId: other.id })
    const real = prisma.onboardingCall.findUnique.bind(prisma.onboardingCall)
    const spy = vi.spyOn(prisma.onboardingCall, 'findUnique')
    spy.mockImplementationOnce(real as never).mockImplementationOnce((async (args: never) => {
      const before = await real(args)
      await prisma.onboardingCall.update({ where: { id: theirs.id }, data: { hostId: deputy.id } })
      return before
    }) as never)
    await expect(
      clientAs(member).onboarding.swap({ callId: mine.id, withCallId: theirs.id }),
    ).rejects.toMatchObject(conflict)
    spy.mockRestore()
    expect(await call(mine.id)).toMatchObject({ hostId: member.id })
  })
})

describe('times and cancelling', () => {
  it('lets the host move their call, and Luma follows', async () => {
    const { member, other } = await team()
    const c = await createOnboardingCall({ hostId: member.id, confirmedAt: new Date() })
    await prisma.onboardingCall.update({ where: { id: c.id }, data: { lumaStale: false } })
    const startsAt = inDays(8)
    await clientAs(member).onboarding.setTime({ callId: c.id, startsAt })
    expect(await call(c.id)).toMatchObject({ startsAt, lumaStale: true })
    expect((await call(c.id)).confirmedAt).not.toBeNull()
    await expect(
      clientAs(other).onboarding.setTime({ callId: c.id, startsAt }),
    ).rejects.toMatchObject(forbidden)
    await expect(
      clientAs(member).onboarding.setTime({ callId: c.id, startsAt: inDays(-1) }),
    ).rejects.toMatchObject(badRequest)
  })

  it('asks the host again when the lead moves their call', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall({ hostId: member.id, confirmedAt: new Date() })
    await prisma.onboardingCall.update({ where: { id: c.id }, data: { teamAskedAt: new Date() } })
    await clientAs(lead).onboarding.setTime({ callId: c.id, startsAt: inDays(9) })
    expect(await call(c.id)).toMatchObject({
      confirmedAt: null,
      remindedAt: null,
      teamAskedAt: null,
    })
  })

  it('lets the lead cancel any call, and a host only a close one nobody registered for', async () => {
    const { lead, member } = await team()
    const far = await createOnboardingCall({ hostId: member.id, lumaGuests: 0 })
    await expect(clientAs(member).onboarding.cancel({ callId: far.id })).rejects.toMatchObject(
      forbidden,
    )
    const empty = await createOnboardingCall({
      hostId: member.id,
      lumaGuests: 0,
      startsAt: new Date(Date.now() + 20 * HOUR),
    })
    const overview = await clientAs(member).onboarding.overview()
    expect(overview.calls.find((c) => c.id === empty.id)?.hostMayCancel).toBe(true)
    await clientAs(member).onboarding.cancel({ callId: empty.id })
    expect(await call(empty.id)).toMatchObject({ lumaStale: true })
    expect((await call(empty.id)).cancelledAt).not.toBeNull()
    await clientAs(lead).onboarding.cancel({ callId: far.id })
    expect((await call(far.id)).cancelledAt).not.toBeNull()
  })
})

describe('a deputy', () => {
  it('manages nothing: the team and the calls are the lead’s and global admins’', async () => {
    const { deputy, member } = await team()
    const hosted = await createOnboardingCall({ hostId: member.id })
    const slot = await prisma.onboardingSlot.create({
      data: { name: 'Call A', firstDay: inDays(1), everyWeeks: 2, time: '14:00' },
    })
    const as = clientAs(deputy).onboarding
    expect(await as.overview()).toMatchObject({ role: 'DEPUTY', manages: false })
    const outsider = await createVolunteer()
    const refused = [
      () => as.people({ search: 'abc' }),
      () => as.addMember({ volunteerId: outsider.id }),
      () => as.removeMember({ volunteerId: member.id }),
      () => as.add({ name: 'Extra', startsAt: inDays(3) }),
      () => as.assign({ callId: hosted.id, hostId: deputy.id }),
      () => as.saveSlot({ name: 'Call C', firstDay: inDays(2), everyWeeks: 1, time: '10:00' }),
      () => as.removeSlot({ slotId: slot.id }),
      () => as.saveSettings({ meetLink: null, lumaTitle: null, lumaDescription: null }),
      () => as.cancel({ callId: hosted.id }),
      () => as.requestCover({ callId: hosted.id }),
      () => as.setTime({ callId: hosted.id, startsAt: inDays(5) }),
      () => as.setLumaEmail({ volunteerId: member.id, lumaEmail: null }),
      () => as.setRole({ volunteerId: member.id, role: 'DEPUTY' }),
      () => as.setLead({ volunteerId: deputy.id }),
      () => as.setLumaCover({ coverDataUrl: null }),
    ]
    for (const attempt of refused) await expect(attempt()).rejects.toMatchObject(forbidden)
    expect(await call(hosted.id)).toMatchObject({ hostId: member.id, cancelledAt: null })
  })

  it('still runs their own calls, Luma email and feed', async () => {
    const { deputy } = await team()
    const own = await createOnboardingCall({ hostId: deputy.id })
    const open = await createOnboardingCall({ startsAt: inDays(3) })
    const as = clientAs(deputy).onboarding
    await as.confirm({ callId: own.id })
    await as.setTime({ callId: own.id, startsAt: inDays(6) })
    await as.requestCover({ callId: own.id })
    await as.take({ callId: open.id })
    await as.setLumaEmail({ volunteerId: deputy.id, lumaEmail: null })
    await as.startCalendarFeed()
    expect(await call(open.id)).toMatchObject({ hostId: deputy.id })
  })
})

describe('the lead’s tools', () => {
  it('adds a one-off call, and refuses one in the past', async () => {
    const { lead, member } = await team()
    const startsAt = inDays(12)
    await clientAs(lead).onboarding.add({ name: 'Extra call', startsAt })
    expect(await prisma.onboardingCall.findFirst({ where: { name: 'Extra call' } })).toMatchObject({
      startsAt,
    })
    await expect(
      clientAs(lead).onboarding.add({ name: 'Old', startsAt: inDays(-1) }),
    ).rejects.toMatchObject(badRequest)
    await expect(clientAs(member).onboarding.add({ name: 'Mine', startsAt })).rejects.toMatchObject(
      forbidden,
    )
  })

  it('assigns a host, who is told, or nobody', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall()
    await clientAs(lead).onboarding.assign({ callId: c.id, hostId: member.id })
    expect((await call(c.id)).hostId).toBe(member.id)
    expect(emails.lastTo(member.email!).subject).toBe(ONBOARDING_SUBJECTS.assigned(c.startsAt))
    expect(await clientAs(lead).onboarding.assign({ callId: c.id, hostId: member.id })).toEqual({
      message: 'No change',
    })
    await clientAs(lead).onboarding.assign({ callId: c.id, hostId: lead.id })
    expect(emails.lastTo(lead.email!).subject).toBe(ONBOARDING_SUBJECTS.own(c.startsAt))
    expect(await clientAs(lead).onboarding.assign({ callId: c.id, hostId: null })).toEqual({
      message: 'Nobody is hosting it',
    })
    const outsider = await createVolunteer()
    await expect(
      clientAs(lead).onboarding.assign({ callId: c.id, hostId: outsider.id }),
    ).rejects.toMatchObject(badRequest)
  })

  it('counts a host put on a close call as on, so the team is not asked', async () => {
    const { lead, member } = await team()
    const close = await createOnboardingCall({ startsAt: inDays(1.25) })
    const far = await createOnboardingCall({ startsAt: inDays(10) })
    await clientAs(lead).onboarding.assign({ callId: close.id, hostId: member.id })
    await clientAs(lead).onboarding.assign({ callId: far.id, hostId: member.id })
    expect((await call(close.id)).confirmedAt).not.toBeNull()
    expect((await call(far.id)).confirmedAt).toBeNull()
    await clientAs(lead).onboarding.assign({ callId: close.id, hostId: null })
    expect((await call(close.id)).confirmedAt).toBeNull()
  })

  it('refuses to save a regular call removed meanwhile', async () => {
    const { lead } = await team()
    const slot = await prisma.onboardingSlot.create({
      data: {
        name: 'Call C',
        firstDay: new Date(Date.UTC(2099, 0, 7)),
        everyWeeks: 1,
        time: '09:00',
      },
    })
    await clientAs(lead).onboarding.removeSlot({ slotId: slot.id })
    await expect(
      clientAs(lead).onboarding.saveSlot({
        slotId: slot.id,
        name: 'Call C',
        firstDay: slot.firstDay,
        everyWeeks: 1,
        time: '10:00',
      }),
    ).rejects.toMatchObject(notFound)
  })

  it('adds a regular call, whose calls appear at once, and removes it', async () => {
    const { lead } = await team()
    const firstDay = new Date(Date.UTC(2099, 0, 7))
    await clientAs(lead).onboarding.saveSlot({
      name: 'Call B',
      firstDay,
      everyWeeks: 2,
      time: '16:00',
    })
    const [slot] = (await clientAs(lead).onboarding.overview()).slots
    expect(slot).toMatchObject({ name: 'Call B', firstDay, everyWeeks: 2, time: '16:00' })
    await expect(
      clientAs(lead).onboarding.saveSlot({ name: 'x', firstDay, everyWeeks: 2, time: '9am' }),
    ).rejects.toMatchObject(badRequest)
    await clientAs(lead).onboarding.removeSlot({ slotId: slot.id })
    await expect(clientAs(lead).onboarding.removeSlot({ slotId: slot.id })).rejects.toMatchObject(
      notFound,
    )
    const today = new Date(new Date().toISOString().slice(0, 10))
    await clientAs(lead).onboarding.saveSlot({
      name: 'Call C',
      firstDay: today,
      everyWeeks: 1,
      time: '23:59',
    })
    expect(await prisma.onboardingCall.count({ where: { name: 'Call C' } })).toBeGreaterThan(2)
  })

  it('drops today’s open call when a change would move it into the past', async () => {
    const { lead } = await team()
    const today = new Date(new Date().toISOString().slice(0, 10))
    const slot = await prisma.onboardingSlot.create({
      data: { name: 'Call C', firstDay: today, everyWeeks: 1, time: '23:59' },
    })
    const todays = await createOnboardingCall({
      slotId: slot.id,
      slotDay: today,
      startsAt: new Date(Date.now() + HOUR),
      lumaEventId: 'evt-today',
    })
    await clientAs(lead).onboarding.saveSlot({
      slotId: slot.id,
      name: 'Call C',
      firstDay: today,
      everyWeeks: 1,
      time: '00:00',
    })
    expect(await call(todays.id)).toMatchObject({ startsAt: todays.startsAt, lumaStale: true })
    expect((await call(todays.id)).cancelledAt).not.toBeNull()
  })

  it('moves the coming calls nobody hosts when a regular call changes, and leaves hosted ones', async () => {
    const { lead, member } = await team()
    const today = new Date(new Date().toISOString().slice(0, 10))
    await clientAs(lead).onboarding.saveSlot({
      name: 'Call C',
      firstDay: new Date(today.getTime() + DAY),
      everyWeeks: 1,
      time: '09:00',
    })
    const [first, second, third] = await prisma.onboardingCall.findMany({
      orderBy: { startsAt: 'asc' },
    })
    await prisma.onboardingCall.update({ where: { id: first.id }, data: { hostId: member.id } })
    await prisma.onboardingCall.update({
      where: { id: third.id },
      data: { lumaEventId: 'evt-x', lumaStale: false },
    })
    await clientAs(lead).onboarding.saveSlot({
      slotId: first.slotId!,
      name: 'Call C',
      firstDay: new Date(today.getTime() + DAY),
      everyWeeks: 2,
      time: '10:00',
    })
    expect((await call(first.id)).startsAt).toEqual(first.startsAt)
    expect(await prisma.onboardingCall.findUnique({ where: { id: second.id } })).toBeNull()
    expect(await call(third.id)).toMatchObject({
      startsAt: new Date(third.startsAt.getTime() + HOUR),
      lumaStale: true,
      cancelledAt: null,
    })
    await clientAs(lead).onboarding.saveSlot({
      slotId: first.slotId!,
      name: 'Call C',
      firstDay: new Date(today.getTime() + 2 * DAY),
      everyWeeks: 2,
      time: '10:00',
    })
    expect(await call(third.id)).toMatchObject({ slotId: null, slotDay: null })
    expect((await call(third.id)).cancelledAt).not.toBeNull()
    // Back on that day, the slot makes it a call again.
    await clientAs(lead).onboarding.saveSlot({
      slotId: first.slotId!,
      name: 'Call C',
      firstDay: new Date(today.getTime() + DAY),
      everyWeeks: 1,
      time: '10:00',
    })
    expect(
      await prisma.onboardingCall.findFirst({
        where: { slotId: first.slotId, slotDay: third.slotDay, cancelledAt: null },
      }),
    ).not.toBeNull()
  })

  it('saves the Meet link, an https one only, and what Luma shows, for every coming call', async () => {
    const { lead } = await team()
    const c = await createOnboardingCall()
    await prisma.onboardingCall.update({ where: { id: c.id }, data: { lumaStale: false } })
    const settings = { meetLink: 'https://meet.google.com/x', lumaTitle: 'Hi', lumaDescription: '' }
    await clientAs(lead).onboarding.saveSettings(settings)
    expect((await clientAs(lead).onboarding.overview()).settings).toEqual({
      ...settings,
      lumaDescription: null,
      lumaCoverUrl: null,
    })
    expect((await call(c.id)).lumaStale).toBe(true)
    expect(await clientAs(lead).onboarding.saveSettings({ ...settings, meetLink: null })).toEqual({
      message: 'Saved; Luma is updated within the hour',
    })
    // Where events are on Luma, the lead is told the old link stays on them.
    vi.stubEnv('LUMA_API_KEY', 'key')
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    await prisma.onboardingCall.update({ where: { id: c.id }, data: { lumaEventId: 'evt-1' } })
    await clientAs(lead).onboarding.saveSettings(settings)
    expect(await clientAs(lead).onboarding.saveSettings({ ...settings, meetLink: null })).toEqual({
      message: 'Saved. Luma keeps the old Meet link: take it off each event on Luma itself',
    })
    vi.unstubAllEnvs()
    await expect(
      clientAs(lead).onboarding.saveSettings({ ...settings, meetLink: 'javascript:alert(1)' }),
    ).rejects.toMatchObject(badRequest)
  })
})

describe('the Luma cover', () => {
  beforeEach(async () => {
    await prisma.onboardingSettings.deleteMany()
  })

  const image = async (format: 'png' | 'jpeg' | 'webp', width = 1200, height = 1200) => {
    const bytes = await sharp({ create: { width, height, channels: 3, background: '#c33' } })
      .withExif({ IFD0: { Copyright: 'secret' } })
      [format]()
      .toBuffer()
    return `data:image/${format};base64,${bytes.toString('base64')}`
  }

  it('uploads a JPEG or PNG to Luma, re-encoded, and marks every coming event to take it', async () => {
    const { lead } = await team()
    const coming = await createOnboardingCall()
    const past = await createOnboardingCall({ startsAt: new Date(Date.now() - DAY) })
    const cancelled = await createOnboardingCall({ cancelledAt: new Date() })
    await prisma.onboardingCall.updateMany({ data: { lumaStale: false } })

    expect(
      await clientAs(lead).onboarding.setLumaCover({ coverDataUrl: await image('jpeg') }),
    ).toEqual({ message: 'Cover saved; Luma is updated within the hour' })
    const [[url, uploaded]] = [...luma.images]
    expect(uploaded.contentType).toBe('image/jpeg')
    const meta = await sharp(uploaded.bytes).metadata()
    expect(meta).toMatchObject({ format: 'jpeg', width: 1200, height: 1200 })
    expect(meta.exif).toBeUndefined()
    expect((await clientAs(lead).onboarding.overview()).settings.lumaCoverUrl).toBe(url)
    expect(await call(coming.id)).toMatchObject({ lumaStale: true })
    expect(await call(past.id)).toMatchObject({ lumaStale: false })
    expect(await call(cancelled.id)).toMatchObject({ lumaStale: false })

    // A large one is shrunk to fit Luma, keeping its shape.
    await clientAs(lead).onboarding.setLumaCover({ coverDataUrl: await image('png', 4800, 2400) })
    const [, [pngUrl, png]] = [...luma.images]
    expect(png.contentType).toBe('image/png')
    expect(await sharp(png.bytes).metadata()).toMatchObject({ width: 2400, height: 1200 })
    expect((await prisma.onboardingSettings.findUnique({ where: { id: 1 } }))?.lumaCoverUrl).toBe(
      pngUrl,
    )
  })

  it('sends as a JPEG a PNG that would come out larger than the limit', async () => {
    const { lead } = await team()
    // Noise in a 256-colour palette is small, and triples once written out in full colour.
    const side = 2400
    const raw = Buffer.alloc(side * side * 3)
    let seed = 1
    for (let i = 0; i < raw.length; i++) {
      // mulberry32, so the noise is the same every run
      let t = (seed = (seed + 0x6d2b79f5) | 0)
      t = Math.imul(t ^ (t >>> 15), t | 1)
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
      raw[i] = (t ^ (t >>> 14)) >>> 24
    }
    const png = await sharp(raw, { raw: { width: side, height: side, channels: 3 } })
      .png({ palette: true, colours: 256, effort: 1, dither: 0 })
      .toBuffer()
    await clientAs(lead).onboarding.setLumaCover({
      coverDataUrl: `data:image/png;base64,${png.toString('base64')}`,
    })
    const [[, uploaded]] = [...luma.images]
    expect(uploaded.contentType).toBe('image/jpeg')
    expect(await sharp(uploaded.bytes).metadata()).toMatchObject({ format: 'jpeg', width: side })
  })

  it('goes back to the usual cover', async () => {
    const { lead } = await team()
    await clientAs(lead).onboarding.setLumaCover({ coverDataUrl: await image('png') })
    const c = await createOnboardingCall()
    await prisma.onboardingCall.update({ where: { id: c.id }, data: { lumaStale: false } })
    expect(await clientAs(lead).onboarding.setLumaCover({ coverDataUrl: null })).toEqual({
      message: 'Back to the usual cover; Luma is updated within the hour',
    })
    expect((await clientAs(lead).onboarding.overview()).settings.lumaCoverUrl).toBeNull()
    expect(await call(c.id)).toMatchObject({ lumaStale: true })
  })

  it('is for those who manage the team, and takes only an image Luma can show', async () => {
    const { lead, member } = await team()
    const jpeg = await image('jpeg')
    await expect(
      clientAs(member).onboarding.setLumaCover({ coverDataUrl: jpeg }),
    ).rejects.toMatchObject(forbidden)
    await expect(
      clientAs(await createVolunteer()).onboarding.setLumaCover({ coverDataUrl: null }),
    ).rejects.toMatchObject(forbidden)
    await expect(
      clientAs(lead).onboarding.setLumaCover({
        coverDataUrl: (await image('webp')).replace('image/webp', 'image/png'),
      }),
    ).rejects.toMatchObject({ message: 'Upload a JPEG or PNG image' })
    await expect(
      clientAs(lead).onboarding.setLumaCover({ coverDataUrl: 'https://example.com/x.png' }),
    ).rejects.toMatchObject({ message: 'Upload a JPEG or PNG image' })
    await expect(
      clientAs(lead).onboarding.setLumaCover({ coverDataUrl: 'data:image/png;base64,bm9wZQ==' }),
    ).rejects.toMatchObject({ message: 'Upload a JPEG or PNG image' })
    const huge = `data:image/png;base64,${Buffer.alloc(10 * 1024 * 1024 + 1).toString('base64')}`
    await expect(
      clientAs(lead).onboarding.setLumaCover({ coverDataUrl: huge }),
    ).rejects.toMatchObject({ message: 'Covers must be 10 MB or smaller' })
    await expect(
      clientAs(lead).onboarding.setLumaCover({ coverDataUrl: await image('png', 8000, 6000) }),
    ).rejects.toMatchObject({ message: 'Covers must be 40 megapixels or smaller' })
    // A JPEG cut off halfway passes the format check and fails to decode.
    const whole = Buffer.from(jpeg.split(',')[1], 'base64')
    const cut = `data:image/jpeg;base64,${whole.subarray(0, whole.length / 2).toString('base64')}`
    await expect(
      clientAs(lead).onboarding.setLumaCover({ coverDataUrl: cut }),
    ).rejects.toMatchObject({ message: 'That image could not be read' })
    expect(luma.images.size).toBe(0)
  })

  it('refuses a burst of uploads, or one Luma fails, and saves nothing', async () => {
    const { lead } = await team()
    const png = await image('png')
    rateLimit.denyNext()
    await expect(
      clientAs(lead).onboarding.setLumaCover({ coverDataUrl: png }),
    ).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
    luma.failNext()
    await expect(
      clientAs(lead).onboarding.setLumaCover({ coverDataUrl: png }),
    ).rejects.toMatchObject({ message: "Luma didn't take the cover. Try again in a few minutes" })
    expect(await prisma.onboardingSettings.findUnique({ where: { id: 1 } })).toBeNull()
  })

  it('takes no cover where Action Hub does not talk to Luma', async () => {
    const { lead } = await team()
    setLumaClient(null)
    try {
      await expect(
        clientAs(lead).onboarding.setLumaCover({ coverDataUrl: await image('png') }),
      ).rejects.toMatchObject({
        message: "This copy of Action Hub doesn't talk to Luma, so it can't take a cover",
      })
    } finally {
      setLumaClient(luma)
    }
  })
})

describe('the team', () => {
  it('adds anyone with an approved account, from any chapter, hidden profiles too', async () => {
    const { lead } = await team()
    const joining = await createVolunteer({
      name: 'Lee New',
      nationalChapterId: (await createChapter()).id,
      consentMakeProfileVisibleInDirectory: false,
    })
    expect(await clientAs(lead).onboarding.addMember({ volunteerId: joining.id })).toEqual({
      message: 'Lee New is on the team',
    })
    expect(
      await prisma.onboardingMember.findUnique({ where: { volunteerId: joining.id } }),
    ).toMatchObject({ role: 'MEMBER' })
    await clientAs(lead).onboarding.addMember({ volunteerId: joining.id })
    const pending = await createVolunteer({ approvalStatus: 'pending' })
    await expect(
      clientAs(lead).onboarding.addMember({ volunteerId: pending.id }),
    ).rejects.toMatchObject(notFound)
  })

  it('finds people by name across chapters, giving the lead only name and place', async () => {
    const { lead } = await team()
    const chapter = await createChapter()
    const hidden = await createVolunteer({
      name: 'Zoë Faraway',
      country: 'Germany',
      nationalChapterId: chapter.id,
      consentMakeProfileVisibleInDirectory: false,
    })
    await createVolunteer({ name: 'Zoe Pending', approvalStatus: 'pending' })
    await createVolunteer({ name: 'Zoe Suspended', suspendedAt: new Date() })
    expect(await clientAs(lead).onboarding.people({ search: 'zoe' })).toEqual([
      { id: hidden.id, name: 'Zoë Faraway', country: 'Germany', chapter: chapter.name },
    ])
    for (let i = 0; i < 21; i++) await createVolunteer({ name: `Many Person ${i}` })
    expect(await clientAs(lead).onboarding.people({ search: 'Many Person' })).toHaveLength(20)
    expect(await clientAs(lead).onboarding.people({ search: '%%%' })).toEqual([])
    const onTeam = await createOnboardingMember('MEMBER', { name: 'Quill Onteam' })
    const ids = async (notOnTeam: boolean) =>
      (await clientAs(lead).onboarding.people({ search: 'Quill Onteam', notOnTeam })).map(
        (p) => p.id,
      )
    expect(await ids(false)).toEqual([onTeam.id])
    expect(await ids(true)).toEqual([])
    for (const search of ['zo', ' zo ', 'z'.repeat(101)]) {
      await expect(clientAs(lead).onboarding.people({ search })).rejects.toMatchObject(badRequest)
    }
    expect(rateLimit.configFor(`onboarding-people:${lead.id}`)).toEqual({
      limit: 20,
      windowMs: 60 * 1000,
    })
    rateLimit.denyNext(1000)
    await expect(clientAs(lead).onboarding.people({ search: 'zoe' })).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    })
  })

  it('removes a member and frees the calls they were hosting, leaving cancelled ones be', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall({ hostId: member.id, confirmedAt: new Date() })
    const cancelled = await createOnboardingCall({ hostId: member.id, cancelledAt: new Date() })
    await prisma.onboardingCall.update({
      where: { id: cancelled.id },
      data: { lumaStale: false },
    })
    await clientAs(lead).onboarding.removeMember({ volunteerId: member.id })
    expect(await call(c.id)).toMatchObject({ hostId: null, confirmedAt: null })
    expect(await call(cancelled.id)).toMatchObject({ hostId: member.id, lumaStale: false })
    await expect(
      clientAs(lead).onboarding.removeMember({ volunteerId: member.id }),
    ).rejects.toMatchObject(notFound)
  })

  it('lets only a global admin remove the lead', async () => {
    const { lead, deputy } = await team()
    await expect(
      clientAs(lead).onboarding.removeMember({ volunteerId: lead.id }),
    ).rejects.toMatchObject(forbidden)
    await clientAs(lead).onboarding.removeMember({ volunteerId: deputy.id })
    await clientAs(await createAdmin()).onboarding.removeMember({ volunteerId: lead.id })
  })

  it('uses a Luma email only once someone follows the link emailed to it', async () => {
    const { member } = await team()
    expect(
      await clientAs(member).onboarding.setLumaEmail({
        volunteerId: member.id,
        lumaEmail: 'Max@Personal.test',
      }),
    ).toEqual({ message: "We've emailed max@personal.test a link to confirm it" })
    const row = () =>
      prisma.onboardingMember.findUniqueOrThrow({ where: { volunteerId: member.id } })
    expect(await row()).toMatchObject({ lumaEmail: null, pendingLumaEmail: 'max@personal.test' })

    const sent = emails.lastTo('max@personal.test')
    expect(sent.subject).toBe(ONBOARDING_SUBJECTS.lumaEmail)
    // Capped per recipient, so nobody can flood a stranger's inbox with these.
    expect(sent.essential).toBe(true)
    expect(sent.html).toContain('Max Member')
    const token = linkParam(sent, 'token')!
    // The page asks first, so a mail scanner following the link confirms nothing.
    expect(await anon().onboarding.lumaEmailByToken({ token })).toEqual({
      name: 'Max Member',
      lumaEmail: 'max@personal.test',
    })
    expect((await row()).lumaEmail).toBeNull()
    await anon().onboarding.confirmLumaEmail({ token })
    expect(await row()).toMatchObject({
      lumaEmail: 'max@personal.test',
      pendingLumaEmail: null,
      lumaEmailToken: null,
    })
    await expect(anon().onboarding.confirmLumaEmail({ token })).rejects.toMatchObject(notFound)

    // Given again, it is already theirs: no link, and nothing left waiting.
    expect(
      await clientAs(member).onboarding.setLumaEmail({
        volunteerId: member.id,
        lumaEmail: 'max@personal.test',
      }),
    ).toEqual({ message: 'max@personal.test is already their Luma email' })
    expect(emails.to('max@personal.test')).toHaveLength(1)
  })

  it('keeps an unconfirmed Luma email until its link expires or a newer one is sent', async () => {
    const { member } = await team()
    const give = (lumaEmail: string) =>
      clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail })
    await give('first@luma.test')
    const first = linkParam(emails.lastTo('first@luma.test'), 'token')!
    await give('second@luma.test')
    await expect(anon().onboarding.lumaEmailByToken({ token: first })).rejects.toMatchObject(
      notFound,
    )
    const second = linkParam(emails.lastTo('second@luma.test'), 'token')!
    await prisma.onboardingMember.update({
      where: { volunteerId: member.id },
      data: { lumaEmailRequestedAt: inDays(-8) },
    })
    await expect(anon().onboarding.confirmLumaEmail({ token: second })).rejects.toMatchObject(
      notFound,
    )
  })

  it('confirms nothing from a link replaced while it was being confirmed', async () => {
    const { member } = await team()
    const give = (lumaEmail: string) =>
      clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail })
    await give('old@luma.test')
    const old = linkParam(emails.lastTo('old@luma.test'), 'token')!
    const real = prisma.onboardingMember.findFirst.bind(prisma.onboardingMember)
    const spy = vi.spyOn(prisma.onboardingMember, 'findFirst')
    spy.mockImplementationOnce((async (args: never) => {
      const before = await real(args)
      await give('new@luma.test')
      return before
    }) as never)
    await expect(anon().onboarding.confirmLumaEmail({ token: old })).rejects.toMatchObject(notFound)
    spy.mockRestore()
    expect(
      await prisma.onboardingMember.findUniqueOrThrow({ where: { volunteerId: member.id } }),
    ).toMatchObject({ lumaEmail: null, pendingLumaEmail: 'new@luma.test' })
  })

  it('goes back to the Action Hub email when cleared or given it, with no link', async () => {
    const { member } = await team()
    await prisma.onboardingMember.update({
      where: { volunteerId: member.id },
      data: { lumaEmail: 'own@luma.test', pendingLumaEmail: 'new@luma.test', lumaEmailToken: 't' },
    })
    expect(
      await clientAs(member).onboarding.setLumaEmail({
        volunteerId: member.id,
        lumaEmail: member.email!.toUpperCase(),
      }),
    ).toEqual({ message: 'Their Action Hub email is used on Luma' })
    expect(
      await prisma.onboardingMember.findUniqueOrThrow({ where: { volunteerId: member.id } }),
    ).toMatchObject({ lumaEmail: null, pendingLumaEmail: null, lumaEmailToken: null })
    await prisma.volunteer.update({ where: { id: member.id }, data: { emailConfirmed: false } })
    expect(
      await clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail: null }),
    ).toEqual({ message: 'Their Action Hub email is used on Luma once they confirm it' })
    expect(emails.sent).toHaveLength(0)
  })

  it('lets only the lead give someone else’s Luma email, and see it', async () => {
    const { lead, deputy, member, other } = await team()
    await expect(
      clientAs(deputy).onboarding.setLumaEmail({
        volunteerId: member.id,
        lumaEmail: 'x@luma.test',
      }),
    ).rejects.toMatchObject(forbidden)
    await expect(
      clientAs(other).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail: null }),
    ).rejects.toMatchObject(forbidden)
    await clientAs(lead).onboarding.setLumaEmail({
      volunteerId: member.id,
      lumaEmail: 'x@luma.test',
    })
    expect(emails.lastTo('x@luma.test').html).toContain('Max Member')
    const seen = async (viewer: typeof member) =>
      (await clientAs(viewer).onboarding.overview()).members.find((m) => m.id === member.id)
    expect(await seen(member)).toMatchObject({ pendingLumaEmail: 'x@luma.test' })
    expect(await seen(lead)).toMatchObject({ pendingLumaEmail: 'x@luma.test' })
    expect(await seen(deputy)).toMatchObject({ lumaEmail: null, pendingLumaEmail: null })
    expect(await seen(other)).toMatchObject({ lumaEmail: null, pendingLumaEmail: null })
    await clientAs(await createAdmin()).onboarding.setLumaEmail({
      volunteerId: member.id,
      lumaEmail: null,
    })

    await expect(
      clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail: 'nope' }),
    ).rejects.toMatchObject(badRequest)
    const outsider = await createVolunteer()
    await expect(
      clientAs(lead).onboarding.setLumaEmail({ volunteerId: outsider.id, lumaEmail: null }),
    ).rejects.toMatchObject(notFound)
  })

  it('leaves an earlier link working when a new one cannot be emailed', async () => {
    const { member } = await team()
    const give = (lumaEmail: string) =>
      clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail })
    await give('first@luma.test')
    const first = linkParam(emails.lastTo('first@luma.test'), 'token')!
    emails.failNext()
    await expect(give('second@luma.test')).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' })
    expect(await anon().onboarding.lumaEmailByToken({ token: first })).toMatchObject({
      lumaEmail: 'first@luma.test',
    })
  })

  it('keeps the newer of two links given at once', async () => {
    const { member } = await team()
    const give = (lumaEmail: string) =>
      clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail })
    const send = emails.send.bind(emails)
    emails.send = async (email) => {
      emails.send = send
      await give('newer@luma.test')
      return send(email)
    }
    await expect(give('older@luma.test')).rejects.toMatchObject(conflict)
    expect(
      await prisma.onboardingMember.findUniqueOrThrow({ where: { volunteerId: member.id } }),
    ).toMatchObject({ pendingLumaEmail: 'newer@luma.test' })
  })

  it('limits how many links are sent, for each member and in all', async () => {
    const { member } = await team()
    const give = () =>
      clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail: 'x@luma.test' })
    rateLimit.denyNext(60_000)
    await expect(give()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
    rateLimit.allowNext()
    rateLimit.denyNext(60_000)
    await expect(give()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
    expect(emails.sent).toHaveLength(0)
  })

  it('saves no link from a request overtaken by clearing the address', async () => {
    const { member } = await team()
    const give = (lumaEmail: string | null) =>
      clientAs(member).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail })
    const send = emails.send.bind(emails)
    emails.send = async (email) => {
      emails.send = send
      await give(null)
      return send(email)
    }
    await expect(give('slow@luma.test')).rejects.toMatchObject(conflict)
    expect(
      await prisma.onboardingMember.findUniqueOrThrow({ where: { volunteerId: member.id } }),
    ).toMatchObject({ pendingLumaEmail: null, lumaEmailToken: null })
  })

  it('says so when the member left the team while their link was sent', async () => {
    const { lead, member } = await team()
    const send = emails.send.bind(emails)
    emails.send = async (email) => {
      emails.send = send
      await prisma.onboardingMember.delete({ where: { volunteerId: member.id } })
      return send(email)
    }
    await expect(
      clientAs(lead).onboarding.setLumaEmail({ volunteerId: member.id, lumaEmail: 'x@luma.test' }),
    ).rejects.toMatchObject(notFound)
  })

  it('stops a Luma email link working for someone no longer able to sign in', async () => {
    const { member } = await team()
    await clientAs(member).onboarding.setLumaEmail({
      volunteerId: member.id,
      lumaEmail: 'x@luma.test',
    })
    const token = linkParam(emails.lastTo('x@luma.test'), 'token')!
    await prisma.volunteer.update({ where: { id: member.id }, data: { suspendedAt: new Date() } })
    await expect(anon().onboarding.confirmLumaEmail({ token })).rejects.toMatchObject(notFound)
  })

  it('lets only the lead name deputies, and never changes the lead that way', async () => {
    const { lead, deputy, member } = await team()
    await expect(
      clientAs(deputy).onboarding.setRole({ volunteerId: member.id, role: 'DEPUTY' }),
    ).rejects.toMatchObject(forbidden)
    expect(
      await clientAs(lead).onboarding.setRole({ volunteerId: member.id, role: 'DEPUTY' }),
    ).toEqual({ message: 'Now a deputy' })
    expect(
      await clientAs(lead).onboarding.setRole({ volunteerId: deputy.id, role: 'MEMBER' }),
    ).toEqual({ message: 'No longer a deputy' })
    await expect(
      clientAs(lead).onboarding.setRole({ volunteerId: lead.id, role: 'MEMBER' }),
    ).rejects.toMatchObject(notFound)
  })

  it('lets a global admin name the lead, who replaces the last', async () => {
    const { lead, member } = await team()
    const admin = clientAs(await createAdmin())
    await admin.onboarding.setLead({ volunteerId: member.id })
    const roles = await prisma.onboardingMember.findMany({
      where: { volunteerId: { in: [lead.id, member.id] } },
    })
    expect(Object.fromEntries(roles.map((r) => [r.volunteerId, r.role]))).toEqual({
      [lead.id]: 'MEMBER',
      [member.id]: 'LEAD',
    })
    const outsider = await createVolunteer()
    await admin.onboarding.setLead({ volunteerId: outsider.id })
    expect(
      await prisma.onboardingMember.findUnique({ where: { volunteerId: outsider.id } }),
    ).toMatchObject({ role: 'LEAD' })
    const pending = await createVolunteer({ approvalStatus: 'pending' })
    await expect(admin.onboarding.setLead({ volunteerId: pending.id })).rejects.toMatchObject(
      notFound,
    )
    for (const viewer of [lead, member]) {
      await expect(
        clientAs(viewer).onboarding.setLead({ volunteerId: viewer.id }),
      ).rejects.toMatchObject(forbidden)
    }
  })
})

describe('reminder links', () => {
  it('shows the call and takes the host’s answer, signed out', async () => {
    const { member } = await team()
    const c = await createOnboardingCall({ hostId: member.id })
    expect(await anon().onboarding.byToken({ token: c.actionToken })).toMatchObject({
      name: 'Call B',
      hostName: 'Max Member',
      confirmed: false,
      coverRequested: false,
    })
    await anon().onboarding.respond({ token: c.actionToken, answer: 'cover' })
    expect((await call(c.id)).coverRequestedAt).not.toBeNull()
    await anon().onboarding.respond({ token: c.actionToken, answer: 'on' })
    expect(await call(c.id)).toMatchObject({ coverRequestedAt: null })
  })

  it('stops working once the call has a new host, has passed or was cancelled', async () => {
    const { member, other } = await team()
    const c = await createOnboardingCall({ hostId: member.id, coverRequestedAt: new Date() })
    await clientAs(other).onboarding.take({ callId: c.id })
    await expect(anon().onboarding.byToken({ token: c.actionToken })).rejects.toMatchObject(
      notFound,
    )
    const past = await createOnboardingCall({ hostId: member.id, startsAt: inDays(-1) })
    await expect(
      anon().onboarding.respond({ token: past.actionToken, answer: 'on' }),
    ).rejects.toMatchObject(notFound)
    const open = await createOnboardingCall()
    await expect(anon().onboarding.byToken({ token: open.actionToken })).rejects.toMatchObject(
      notFound,
    )
  })
})

describe('calendar invites', () => {
  const invites = (address: string) => calendarInvites(emails.lastTo(address))
  const uid = (id: number) => expect.stringMatching(new RegExp(`^onboarding-call-${id}@`))
  const subjects = (address: string) => emails.to(address).map((e) => e.subject)

  it('invites a host the lead puts on a call, and cancels it for the host taken off', async () => {
    const { lead, member, other } = await team()
    const c = await createOnboardingCall({ startsAt: inDays(10) })
    await clientAs(lead).onboarding.assign({ callId: c.id, hostId: member.id })
    expect(invites(member.email!)).toEqual([
      expect.objectContaining({ method: 'REQUEST', uid: uid(c.id), sequence: 1 }),
    ])
    expect(invites(member.email!)[0].attendee).toBe(`mailto:${member.email}`)
    await clientAs(lead).onboarding.assign({ callId: c.id, hostId: other.id })
    expect(emails.lastTo(member.email!).subject).toBe(ONBOARDING_SUBJECTS.movedOff(c.startsAt))
    expect(emails.lastTo(member.email!).html).toContain('Alex Other is hosting it now')
    expect(invites(member.email!)).toEqual([
      expect.objectContaining({ method: 'CANCEL', uid: uid(c.id), sequence: 2 }),
    ])
    expect(invites(other.email!)).toEqual([
      expect.objectContaining({ method: 'REQUEST', uid: uid(c.id), sequence: 2 }),
    ])
    await clientAs(lead).onboarding.assign({ callId: c.id, hostId: null })
    expect(emails.lastTo(other.email!).html).toContain('taken off it')
    expect(invites(other.email!)).toEqual([expect.objectContaining({ method: 'CANCEL' })])
  })

  it('keeps the lead’s own calendar in step when they put themselves on or off a call', async () => {
    const { lead } = await team()
    const c = await createOnboardingCall()
    await clientAs(lead).onboarding.assign({ callId: c.id, hostId: lead.id })
    expect(invites(lead.email!)).toEqual([expect.objectContaining({ method: 'REQUEST' })])
    await clientAs(lead).onboarding.assign({ callId: c.id, hostId: null })
    expect(emails.lastTo(lead.email!).subject).toBe(ONBOARDING_SUBJECTS.ownOff(c.startsAt))
    expect(invites(lead.email!)).toEqual([expect.objectContaining({ method: 'CANCEL' })])
  })

  it('updates both sides of a swap, one invite an email', async () => {
    const { member, other } = await team()
    const mine = await createOnboardingCall({ hostId: member.id, startsAt: inDays(10) })
    const theirs = await createOnboardingCall({ hostId: other.id, startsAt: inDays(14) })
    await clientAs(member).onboarding.swap({ callId: mine.id, withCallId: theirs.id })
    const sent = (address: string) => emails.to(address).map((e) => [e.subject, calendarInvites(e)])
    expect(sent(other.email!)).toEqual([
      [
        ONBOARDING_SUBJECTS.swapped('Max Member'),
        [expect.objectContaining({ method: 'REQUEST', uid: uid(mine.id), sequence: 1 })],
      ],
      [
        ONBOARDING_SUBJECTS.movedOff(theirs.startsAt),
        [expect.objectContaining({ method: 'CANCEL', uid: uid(theirs.id), sequence: 1 })],
      ],
    ])
    expect(sent(member.email!)).toEqual([
      [
        ONBOARDING_SUBJECTS.own(theirs.startsAt),
        [expect.objectContaining({ method: 'REQUEST', uid: uid(theirs.id) })],
      ],
      [
        ONBOARDING_SUBJECTS.ownOff(mine.startsAt),
        [expect.objectContaining({ method: 'CANCEL', uid: uid(mine.id) })],
      ],
    ])
  })

  it('invites whoever takes a call, and cancels it for the host they cover', async () => {
    const { member, other } = await team()
    const open = await createOnboardingCall({ startsAt: inDays(10) })
    await clientAs(member).onboarding.take({ callId: open.id })
    expect(subjects(member.email!)).toEqual([ONBOARDING_SUBJECTS.own(open.startsAt)])
    expect(invites(member.email!)).toEqual([
      expect.objectContaining({ method: 'REQUEST', uid: uid(open.id), sequence: 1 }),
    ])
    const covered = await createOnboardingCall({
      hostId: other.id,
      coverRequestedAt: new Date(),
      startsAt: inDays(10),
    })
    await clientAs(member).onboarding.take({ callId: covered.id })
    expect(emails.lastTo(other.email!).subject).toBe(ONBOARDING_SUBJECTS.movedOff(covered.startsAt))
    expect(emails.lastTo(other.email!).html).toContain('Max Member is hosting it now')
    expect(invites(other.email!)).toEqual([
      expect.objectContaining({ method: 'CANCEL', uid: uid(covered.id), sequence: 1 }),
    ])
  })

  it('sends the host the moved call, whoever moves it', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall({ hostId: member.id, startsAt: inDays(10) })
    await clientAs(member).onboarding.setTime({ callId: c.id, startsAt: inDays(9) })
    expect(subjects(member.email!)).toHaveLength(1)
    expect(invites(member.email!)).toEqual([
      expect.objectContaining({ method: 'REQUEST', sequence: 1 }),
    ])
    const startsAt = new Date(Math.floor(inDays(11).getTime() / 60000) * 60000)
    await clientAs(lead).onboarding.setTime({ callId: c.id, startsAt })
    const email = emails.lastTo(member.email!)
    expect(email.subject).toBe(ONBOARDING_SUBJECTS.moved(startsAt))
    expect(email.html).toContain('Robin Lead moved the call you host')
    const stamp = startsAt.toISOString().replace(/[-:]/g, '').replace('.000', '')
    expect(calendarInvites(email)).toEqual([
      expect.objectContaining({ method: 'REQUEST', uid: uid(c.id), sequence: 2, start: stamp }),
    ])
  })

  it('cancels the call for its host, whoever cancels it', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall({ hostId: member.id })
    await clientAs(lead).onboarding.cancel({ callId: c.id })
    expect(emails.lastTo(member.email!).subject).toBe(ONBOARDING_SUBJECTS.cancelled(c.startsAt))
    expect(invites(member.email!)).toEqual([
      expect.objectContaining({ method: 'CANCEL', uid: uid(c.id), sequence: 1 }),
    ])
    const own = await createOnboardingCall({ hostId: lead.id })
    await clientAs(lead).onboarding.cancel({ callId: own.id })
    expect(emails.lastTo(lead.email!).subject).toBe(ONBOARDING_SUBJECTS.ownOff(own.startsAt))
    expect(invites(lead.email!)).toEqual([expect.objectContaining({ method: 'CANCEL' })])
  })

  it('cancels a removed member’s calls in their calendar', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall({ hostId: member.id })
    await clientAs(lead).onboarding.removeMember({ volunteerId: member.id })
    expect(emails.lastTo(member.email!).subject).toBe(ONBOARDING_SUBJECTS.movedOff(c.startsAt))
    expect(invites(member.email!)).toEqual([
      expect.objectContaining({ method: 'CANCEL', uid: uid(c.id), sequence: 1 }),
    ])
  })

  it('sends each host a new invite when the Meet link changes, and none when it does not', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall({ hostId: member.id })
    await createOnboardingCall()
    const settings = { lumaTitle: null, lumaDescription: null }
    await clientAs(lead).onboarding.saveSettings({
      meetLink: 'https://meet.google.com/new',
      ...settings,
    })
    expect(emails.sent.map((e) => e.to)).toEqual([member.email])
    expect(emails.last.subject).toBe(ONBOARDING_SUBJECTS.meetLink(c.startsAt))
    expect(emails.last.html).toContain('https://meet.google.com/new')
    expect(emails.last.attachments![0].content).toContain('LOCATION:https://meet.google.com/new')
    expect(invites(member.email!)).toEqual([expect.objectContaining({ sequence: 1 })])
    await clientAs(lead).onboarding.saveSettings({
      meetLink: 'https://meet.google.com/new',
      ...settings,
    })
    expect(emails.sent).toHaveLength(1)
    await clientAs(lead).onboarding.saveSettings({ meetLink: null, ...settings })
    expect(emails.last.html).toContain('no longer has a Meet link')
  })

  it('refuses a Meet link that runs over more than one line', async () => {
    const { lead } = await team()
    for (const meetLink of [
      'https://meet.google.com/a\r\nX-A:1',
      'https://meet.google.com/a\u0000',
    ]) {
      await expect(
        clientAs(lead).onboarding.saveSettings({
          meetLink,
          lumaTitle: null,
          lumaDescription: null,
        }),
      ).rejects.toMatchObject(badRequest)
    }
  })

  it('raises the sequence when a host says they’re on or asks for cover', async () => {
    const { member } = await team()
    const c = await createOnboardingCall({ hostId: member.id })
    await clientAs(member).onboarding.confirm({ callId: c.id })
    await clientAs(member).onboarding.requestCover({ callId: c.id })
    expect((await call(c.id)).icsSequence).toBe(2)
  })

  it('emails no host whose account was suspended', async () => {
    const { lead, member } = await team()
    const c = await createOnboardingCall({ hostId: member.id })
    await prisma.volunteer.update({ where: { id: member.id }, data: { suspendedAt: new Date() } })
    await clientAs(lead).onboarding.cancel({ callId: c.id })
    expect(emails.sent).toHaveLength(0)
  })
})

describe('calendar feeds', () => {
  it('makes, replaces and stops a member’s own feed, and shows it only to them', async () => {
    const { member, other } = await team()
    expect((await clientAs(member).onboarding.overview()).calendarFeed).toBeNull()
    expect(await clientAs(member).onboarding.startCalendarFeed()).toEqual({
      message: 'Your calendar feed is ready',
    })
    const first = (await clientAs(member).onboarding.overview()).calendarFeed!
    expect(first.mine).toMatch(/\/api\/onboarding\/calendar\/[\w-]{43}\/mine\.ics$/)
    expect(first.all).toBe(first.mine.replace('mine.ics', 'all.ics'))
    expect((await clientAs(other).onboarding.overview()).calendarFeed).toBeNull()
    expect(await clientAs(member).onboarding.startCalendarFeed()).toEqual({
      message: 'New feed address made; the old one has stopped working',
    })
    const second = (await clientAs(member).onboarding.overview()).calendarFeed!
    expect(second.mine).not.toBe(first.mine)
    await clientAs(member).onboarding.stopCalendarFeed()
    expect((await clientAs(member).onboarding.overview()).calendarFeed).toBeNull()
  })

  it('gives no feed to a global admin off the team', async () => {
    const admin = await createAdmin()
    await expect(clientAs(admin).onboarding.startCalendarFeed()).rejects.toMatchObject(forbidden)
    expect(await clientAs(admin).onboarding.stopCalendarFeed()).toEqual({
      message: 'Calendar feed turned off',
    })
  })
})
