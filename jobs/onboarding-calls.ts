import { logger } from '@/lib/logger'
import type { Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { lumaClient, type LumaClient } from '@/lib/luma'
import {
  CALL_MINUTES,
  GUEST_COUNT_DAYS,
  DEFAULT_LUMA_COVER_URL,
  DEFAULT_LUMA_DESCRIPTION,
  DEFAULT_LUMA_TITLE,
  REMIND_DAYS,
  WEEKS_AHEAD,
  atTime,
  hostDueReminder,
  slotDays,
  teamShouldBeAsked,
} from '@/lib/onboarding'
import { coverEmail, reminderEmail, type CoverReason } from '@/lib/onboarding-emails'
import {
  emailMember,
  freshHost,
  newActionToken,
  onboardingSettings,
  reachableTeam,
} from '@/lib/onboarding-server'

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Takes the host off each coming call whose host has left the team or whose account is suspended
 * or deleted, so the call needs a host again and their reminder link stops working.
 */
async function freeLostHosts(now: Date): Promise<number> {
  const calls = await prisma.onboardingCall.findMany({
    where: {
      cancelledAt: null,
      startsAt: { gt: now },
      host: LOST_HOST,
    },
    select: { id: true },
  })
  for (const call of calls) {
    await prisma.onboardingCall.update({ where: { id: call.id }, data: freshHost(null) })
  }
  return calls.length
}

/** Makes a call for each day a regular slot falls on, up to WEEKS_AHEAD; never twice a day. */
export async function makeCallsFromSlots(now: Date): Promise<number> {
  const slots = await prisma.onboardingSlot.findMany()
  const data = slots.flatMap((slot) =>
    slotDays(slot, now)
      .map((day) => ({ day, startsAt: atTime(day, slot.time) }))
      .filter(({ startsAt }) => startsAt > now)
      .map(({ day, startsAt }) => ({
        name: slot.name,
        startsAt,
        slotId: slot.id,
        slotDay: day,
        actionToken: newActionToken(),
      })),
  )
  if (data.length === 0) return 0
  const { count } = await prisma.onboardingCall.createMany({ data, skipDuplicates: true })
  return count
}

const upcoming = (now: Date, days: number) => ({
  cancelledAt: null,
  startsAt: { gt: now, lte: new Date(now.getTime() + days * DAY_MS) },
})

/** Asks each host due a reminder whether they're on. Claimed first, so it goes once. */
async function remindHosts(now: Date, link: string | null): Promise<number> {
  const calls = await prisma.onboardingCall.findMany({
    where: { ...upcoming(now, REMIND_DAYS), hostId: { not: null }, remindedAt: null },
    include: { host: true },
  })
  let sent = 0
  for (const call of calls.filter((c) => hostDueReminder(c, now))) {
    const { count } = await prisma.onboardingCall.updateMany({
      where: { id: call.id, remindedAt: null, hostId: call.hostId },
      data: { remindedAt: now },
    })
    if (count === 0) continue
    if (await emailMember(call.host!, reminderEmail(call, call.host!, link))) {
      sent++
    } else {
      // Released, so the next run tries again.
      await prisma.onboardingCall.updateMany({
        where: { id: call.id, remindedAt: now },
        data: { remindedAt: null },
      })
    }
  }
  return sent
}

/** Asks the rest of the team to host each call that needs it, once until someone takes it. */
async function askTeam(now: Date): Promise<number> {
  const calls = await prisma.onboardingCall.findMany({
    where: { cancelledAt: null, startsAt: { gt: now }, teamAskedAt: null },
    include: { host: { select: { name: true } } },
  })
  let asked = 0
  for (const call of calls.filter((c) => teamShouldBeAsked(c, now))) {
    const { count } = await prisma.onboardingCall.updateMany({
      where: { id: call.id, teamAskedAt: null },
      data: { teamAskedAt: now },
    })
    if (count === 0) continue
    const reason: CoverReason = !call.host
      ? { kind: 'none' }
      : { kind: call.coverRequestedAt ? 'cover' : 'unconfirmed', hostName: call.host.name }
    let reached = 0
    for (const member of await reachableTeam(call.hostId)) {
      if (await emailMember(member, coverEmail(call, reason))) reached++
    }
    if (reached > 0) {
      asked++
    } else {
      // Nobody was reached, so the next run asks again.
      await prisma.onboardingCall.updateMany({
        where: { id: call.id, teamAskedAt: now },
        data: { teamAskedAt: null },
      })
    }
  }
  return asked
}

type LumaTally = { created: number; updated: number; cancelled: number; errors: string[] }

type Settings = Awaited<ReturnType<typeof onboardingSettings>>

const HOST_SELECT = {
  select: {
    name: true,
    email: true,
    emailConfirmed: true,
    deletedAt: true,
    suspendedAt: true,
    onboardingMember: { select: { lumaEmail: true } },
  },
} as const

type Host = {
  name: string
  email: string | null
  emailConfirmed: boolean
  deletedAt: Date | null
  suspendedAt: Date | null
  onboardingMember: { lumaEmail: string | null } | null
} | null

/** A host whose account is deleted or suspended, or who left the team (freeLostHosts). */
const LOST_HOST = {
  OR: [{ deletedAt: { not: null } }, { suspendedAt: { not: null } }, { onboardingMember: null }],
} satisfies Prisma.VolunteerWhereInput

/**
 * The address a call's host is made a host of its Luma event under: their confirmed Luma address,
 * or else their Action Hub one while it is confirmed. A Luma host manages the event and sees who
 * registered, so no unconfirmed address is used, and nobody who has left keeps one.
 */
function lumaHostEmail(host: Host): string | null {
  if (!host || host.deletedAt || host.suspendedAt || !host.onboardingMember) return null
  return host.onboardingMember.lumaEmail ?? (host.emailConfirmed ? host.email : null)
}

/**
 * Marks each call, however long past, whose event still has a host who has left, so pushToLuma
 * takes them off it: freeLostHosts frees only coming calls.
 */
async function markLostHosts(): Promise<void> {
  await prisma.onboardingCall.updateMany({
    where: {
      lumaStale: false,
      lumaEventId: { not: null },
      lumaHostEmail: { not: null },
      cancelledAt: null,
      host: LOST_HOST,
    },
    data: { lumaStale: true },
  })
}

/**
 * Marks each coming call whose event shows its host under an address that is no longer theirs,
 * as after a change of Luma or Action Hub email, so pushToLuma puts the right one on.
 */
async function markHostChanges(now: Date): Promise<void> {
  const calls = await prisma.onboardingCall.findMany({
    where: {
      lumaStale: false,
      lumaEventId: { not: null },
      cancelledAt: null,
      startsAt: { gt: now },
    },
    select: { id: true, lumaHostEmail: true, host: HOST_SELECT },
  })
  const changed = calls.filter((c) => lumaHostEmail(c.host) !== c.lumaHostEmail).map((c) => c.id)
  if (changed.length === 0) return
  await prisma.onboardingCall.updateMany({
    where: { id: { in: changed } },
    data: { lumaStale: true },
  })
}

/** Makes the event's API-added host the call's host (lumaHostEmail). */
async function syncHost(
  client: LumaClient,
  eventId: string,
  call: { id: number; lumaHostEmail: string | null; host: Host },
) {
  const email = lumaHostEmail(call.host)
  if (email === call.lumaHostEmail) return
  if (call.lumaHostEmail) {
    await client.removeHost(eventId, call.lumaHostEmail)
    await prisma.onboardingCall.update({ where: { id: call.id }, data: { lumaHostEmail: null } })
  }
  if (email) {
    await client.addHost(eventId, { email, name: call.host!.name })
    await prisma.onboardingCall.update({ where: { id: call.id }, data: { lumaHostEmail: email } })
  }
}

/**
 * Sends Luma each call it is out of date on: those up to WEEKS_AHEAD, and any further or just
 * started that already has an event, so a move or a late cancellation reaches it. Each call's
 * stale mark is cleared before it is read and Luma is called, so an edit made meanwhile marks it
 * again for the next run.
 */
async function pushToLuma(
  now: Date,
  client: LumaClient,
  settings: Settings,
  lease: LumaLease,
): Promise<LumaTally> {
  const tally: LumaTally = { created: 0, updated: 0, cancelled: 0, errors: [] }
  await markHostChanges(now)
  await markLostHosts()
  const stale = await prisma.onboardingCall.findMany({
    where: {
      lumaStale: true,
      OR: [
        { startsAt: { gt: now, lte: new Date(now.getTime() + WEEKS_AHEAD * 7 * DAY_MS) } },
        {
          lumaEventId: { not: null },
          startsAt: { gt: new Date(now.getTime() - CALL_MINUTES * 60 * 1000) },
        },
        // A host who is off the call or has left comes off its event however late.
        { lumaEventId: { not: null }, cancelledAt: null, lumaHostEmail: { not: null } },
      ],
    },
    select: { id: true },
    orderBy: { startsAt: 'asc' },
  })
  for (const { id } of stale) {
    if (!(await lease.renew())) break
    const { count } = await prisma.onboardingCall.updateMany({
      where: { id, lumaStale: true },
      data: { lumaStale: false },
    })
    if (count === 0) continue
    // Deleted meanwhile, as a slot change deletes a call with no event.
    const call = await prisma.onboardingCall.findUnique({
      where: { id },
      include: { host: HOST_SELECT },
    })
    if (!call) continue
    try {
      if (call.cancelledAt) {
        if (call.lumaEventId) {
          await client.cancelEvent(call.lumaEventId)
          // Luma has deleted it, so there is nothing left to send.
          await prisma.onboardingCall.update({
            where: { id: call.id },
            data: { lumaEventId: null },
          })
          tally.cancelled++
        }
        continue
      }
      // An event that is over is left as it is, but for who hosts it.
      if (call.lumaEventId && call.startsAt.getTime() + CALL_MINUTES * 60 * 1000 <= now.getTime()) {
        await syncHost(client, call.lumaEventId, call)
        continue
      }
      const event = {
        name: settings.lumaTitle ?? DEFAULT_LUMA_TITLE,
        startAt: call.startsAt,
        endAt: new Date(call.startsAt.getTime() + CALL_MINUTES * 60 * 1000),
        descriptionMd: settings.lumaDescription ?? DEFAULT_LUMA_DESCRIPTION,
        meetingUrl: settings.meetLink,
        coverUrl: settings.lumaCoverUrl ?? DEFAULT_LUMA_COVER_URL,
      }
      let eventId = call.lumaEventId
      if (eventId) {
        await client.updateEvent(eventId, event)
        tally.updated++
      } else {
        eventId = await client.createEvent(event)
        await prisma.onboardingCall.update({
          where: { id: call.id },
          data: { lumaEventId: eventId },
        })
        tally.created++
      }
      if (!call.lumaUrl) {
        const { url } = await client.getEvent(eventId)
        await prisma.onboardingCall.update({ where: { id: call.id }, data: { lumaUrl: url } })
      }
      await syncHost(client, eventId, call)
    } catch (err) {
      await prisma.onboardingCall.update({ where: { id: call.id }, data: { lumaStale: true } })
      tally.errors.push(`call ${call.id}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
  return tally
}

/** Reads how many have registered for each call in the next GUEST_COUNT_DAYS, and its page. */
async function readGuests(
  now: Date,
  client: LumaClient,
  errors: string[],
  lease: LumaLease,
): Promise<void> {
  const calls = await prisma.onboardingCall.findMany({
    where: { ...upcoming(now, GUEST_COUNT_DAYS), lumaEventId: { not: null } },
    select: { id: true, lumaEventId: true },
  })
  for (const call of calls) {
    if (!(await lease.renew())) break
    try {
      const { url, approvedGuests } = await client.getEvent(call.lumaEventId!)
      await prisma.onboardingCall.update({
        where: { id: call.id },
        data: { lumaGuests: approvedGuests, ...(url && { lumaUrl: url }) },
      })
    } catch (err) {
      errors.push(`guests of call ${call.id}: ${err instanceof Error ? err.message : String(err)}`)
    }
  }
}

/** How long a run holds Luma without renewing its lease, which it does before each call. */
const LUMA_LEASE_MS = 10 * 60 * 1000

/**
 * Leave to talk to Luma: one run at a time, such as the hourly trigger and an admin's Run now,
 * since two at once could each make an event for the same new call. The lease is the time it
 * runs out, held in the settings row; a run that dies leaves it to run out.
 */
class LumaLease {
  private until: Date | null = null
  /** Another run took the lease after this one's ran out, so this one stopped. */
  lost = false

  /** Takes the lease unless another run holds it. */
  async take(): Promise<boolean> {
    await prisma.onboardingSettings.upsert({ where: { id: 1 }, create: { id: 1 }, update: {} })
    const until = new Date(Date.now() + LUMA_LEASE_MS)
    const { count } = await prisma.onboardingSettings.updateMany({
      where: { id: 1, OR: [{ lumaLeaseUntil: null }, { lumaLeaseUntil: { lt: new Date() } }] },
      data: { lumaLeaseUntil: until },
    })
    if (count === 1) this.until = until
    return count === 1
  }

  /** Extends the lease; false once another run has taken it after it ran out. */
  async renew(): Promise<boolean> {
    const until = new Date(Date.now() + LUMA_LEASE_MS)
    const { count } = await prisma.onboardingSettings.updateMany({
      where: { id: 1, lumaLeaseUntil: this.until },
      data: { lumaLeaseUntil: until },
    })
    if (count === 1) this.until = until
    else this.lost = true
    return count === 1
  }

  async release(): Promise<void> {
    await prisma.onboardingSettings.updateMany({
      where: { id: 1, lumaLeaseUntil: this.until },
      data: { lumaLeaseUntil: null },
    })
  }
}

/**
 * Global Onboarding's hourly run (lib/onboarding.ts): makes calls from the regular slots, reminds
 * hosts, asks the team for cover and keeps Luma in step. A Luma failure is retried next hour, and
 * fails the run once everything else is done, so the cron healthcheck shows it.
 */
export async function runOnboardingCallsJob(now: Date = new Date()) {
  const freed = await freeLostHosts(now)
  const made = await makeCallsFromSlots(now)
  const settings = await onboardingSettings()
  const reminded = await remindHosts(now, settings.meetLink)
  const asked = await askTeam(now)
  const client = lumaClient()
  if (!client) return { freed, made, reminded, asked, luma: 'off' as const }
  const lease = new LumaLease()
  if (!(await lease.take())) return { freed, made, reminded, asked, luma: 'busy' as const }
  let tally: LumaTally
  try {
    tally = await pushToLuma(now, client, settings, lease)
    await readGuests(now, client, tally.errors, lease)
  } finally {
    // Left to run out if this fails, so the failure that matters is the one reported.
    await lease.release().catch((err: unknown) => logger.error({ err }, 'Luma lease not released'))
  }
  if (lease.lost) tally.errors.push('another run took over Luma')
  if (tally.errors.length > 0) throw new Error(`Luma: ${tally.errors.join('; ')}`)
  const { created, updated, cancelled } = tally
  return { freed, made, reminded, asked, created, updated, cancelled }
}
