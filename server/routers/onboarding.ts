import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import { lumaClient, lumaIsLive } from '@/lib/luma'
import { toLumaCover } from '@/lib/luma-cover-server'
import { logger } from '@/lib/logger'
import { checkRateLimit } from '@/lib/rate-limit'
import {
  MAX_COVER_DATA_URL_LENGTH,
  SEARCH_MAX,
  SEARCH_MIN,
  TIME_PATTERN,
  atTime,
  canManageTeam,
  hostMayCancel,
  needsHost,
  slotFallsOn,
  takenIsConfirmed,
} from '@/lib/onboarding'
import {
  assignedEmail,
  cancelledEmail,
  lumaEmailConfirmEmail,
  meetLinkEmail,
  movedEmail,
  movedOffEmail,
  ownCallEmail,
  swappedEmail,
} from '@/lib/onboarding-emails'
import {
  ELIGIBLE,
  ELIGIBLE_SQL,
  calendarFeedUrls,
  emailMember,
  freshHost,
  meetLink,
  newActionToken,
  onboardingSettings,
} from '@/lib/onboarding-server'
import { makeCallsFromSlots } from '@/jobs/onboarding-calls'
import { OnboardingRole } from '@/generated/prisma/enums'
import { adminProcedure, authedProcedure, publicProcedure } from '../procedures'

const callId = z.object({ callId: z.number().int() })
const volunteerId = z.object({ volunteerId: z.number().int() })
const name = z.string().trim().min(1).max(100)
const future = z.date()

/** How many people one search of `people` returns. */
const PEOPLE_LIMIT = 20

const DAY_MS = 24 * 60 * 60 * 1000
/** How long the link confirming a Luma email works. */
const LUMA_EMAIL_LINK_DAYS = 7

/** A team member, or a global admin, who sees everything a lead does. */
const memberProcedure = authedProcedure.use(async ({ context, next }) => {
  const member = await prisma.onboardingMember.findUnique({
    where: { volunteerId: context.volunteer.id },
    select: { role: true, calendarToken: true },
  })
  const globalAdmin = context.access.globalAdmin
  if (!member && !globalAdmin) throw new ORPCError('FORBIDDEN')
  const role = member?.role ?? null
  return next({
    context: {
      role,
      manages: canManageTeam(role, globalAdmin),
      calendarToken: member?.calendarToken ?? null,
    },
  })
})

/** The lead, or a global admin. */
const managerProcedure = memberProcedure.use(({ context, next }) => {
  if (!context.manages) throw new ORPCError('FORBIDDEN')
  return next()
})

async function upcomingCall(id: number, now = new Date()) {
  const call = await prisma.onboardingCall.findUnique({ where: { id } })
  if (!call || call.cancelledAt || call.startsAt <= now) {
    throw new ORPCError('NOT_FOUND', { message: 'That call has passed or was cancelled' })
  }
  return call
}

async function isMember(volunteerId: number) {
  return Boolean(await prisma.onboardingMember.findUnique({ where: { volunteerId } }))
}

const notEligible = () =>
  new ORPCError('NOT_FOUND', { message: 'No approved Action Hub account found for them' })

/** Someone who may join the team: an approved, confirmed, live account. */
async function eligible(id: number) {
  const volunteer = await prisma.volunteer.findFirst({
    where: { ...ELIGIBLE, id },
    select: { id: true, name: true },
  })
  if (!volunteer) throw notEligible()
  return volunteer
}

const notHost = () => new ORPCError('FORBIDDEN', { message: 'Only its host can do that' })

/** The host's "I'm on", which also takes back a request for cover. */
async function confirm(id: number) {
  await prisma.onboardingCall.update({
    where: { id },
    data: {
      confirmedAt: new Date(),
      coverRequestedAt: null,
      teamAskedAt: null,
      icsSequence: { increment: 1 },
    },
  })
}

/** The team is asked by the next hourly run. */
async function requestCover(id: number) {
  await prisma.onboardingCall.update({
    where: { id },
    data: {
      coverRequestedAt: new Date(),
      confirmedAt: null,
      teamAskedAt: null,
      icsSequence: { increment: 1 },
    },
  })
}

async function liveCallByToken(token: string) {
  const call = await prisma.onboardingCall.findUnique({
    where: { actionToken: token },
    include: { host: { select: { name: true } } },
  })
  if (!call || !call.host || call.cancelledAt || call.startsAt <= new Date()) {
    throw new ORPCError('NOT_FOUND', {
      message: 'This link no longer works: the call has passed, was cancelled or has a new host',
    })
  }
  return call
}

/** No link waiting. The change is still stamped, so a link request begun before it saves nothing. */
const noPendingLumaEmail = () => ({
  pendingLumaEmail: null,
  lumaEmailToken: null,
  lumaEmailRequestedAt: new Date(),
})

const linkGone = () =>
  new ORPCError('NOT_FOUND', {
    message: 'This link no longer works: it has expired or a newer one was sent',
  })

async function memberByLumaToken(token: string) {
  const member = await prisma.onboardingMember.findFirst({
    where: {
      lumaEmailToken: token,
      lumaEmailRequestedAt: { gt: new Date(Date.now() - LUMA_EMAIL_LINK_DAYS * DAY_MS) },
      volunteer: { deletedAt: null, suspendedAt: null },
    },
    select: {
      volunteerId: true,
      pendingLumaEmail: true,
      volunteer: { select: { name: true } },
    },
  })
  if (!member?.pendingLumaEmail) throw linkGone()
  return { ...member, pendingLumaEmail: member.pendingLumaEmail }
}

export const onboardingRouter = {
  /** Everything the section shows: calls from an hour ago on, the team and the regular slots. */
  overview: memberProcedure.handler(async ({ context }) => {
    const since = new Date(Date.now() - 60 * 60 * 1000)
    const [calls, members, slots, settings] = await Promise.all([
      prisma.onboardingCall.findMany({
        where: { startsAt: { gte: since } },
        orderBy: { startsAt: 'asc' },
        take: 100,
        include: { host: { select: { id: true, name: true } } },
      }),
      prisma.onboardingMember.findMany({
        where: { volunteer: { deletedAt: null } },
        orderBy: [{ role: 'asc' }, { createdAt: 'asc' }],
        select: {
          role: true,
          lumaEmail: true,
          pendingLumaEmail: true,
          volunteer: { select: { id: true, name: true } },
        },
      }),
      prisma.onboardingSlot.findMany({ orderBy: [{ time: 'asc' }, { createdAt: 'asc' }] }),
      onboardingSettings(),
    ])
    const now = new Date()
    return {
      me: context.volunteer.id,
      role: context.role,
      manages: context.manages,
      isAdmin: context.access.globalAdmin,
      settings,
      lumaLive: lumaIsLive(),
      calendarFeed: context.calendarToken ? calendarFeedUrls(context.calendarToken) : null,
      calls: calls.map((c) => ({
        id: c.id,
        name: c.name,
        startsAt: c.startsAt,
        host: c.host,
        confirmed: c.confirmedAt !== null,
        coverRequested: c.coverRequestedAt !== null,
        cancelled: c.cancelledAt !== null,
        started: c.startsAt <= now,
        lumaUrl: c.lumaUrl,
        lumaGuests: c.lumaGuests,
        hostMayCancel: hostMayCancel(c, now),
        takeable: needsHost(c, now),
      })),
      // A member's Luma address is theirs to see, and the lead's, who gives it for them.
      members: members.map((m) => {
        const shown = context.manages || m.volunteer.id === context.volunteer.id
        return {
          ...m.volunteer,
          role: m.role,
          lumaEmail: shown ? m.lumaEmail : null,
          pendingLumaEmail: shown ? m.pendingLumaEmail : null,
        }
      }),
      slots: slots.map((s) => ({
        id: s.id,
        name: s.name,
        firstDay: s.firstDay,
        everyWeeks: s.everyWeeks,
        time: s.time,
      })),
    }
  }),

  /**
   * Gives the member a private calendar feed, or a new address for it, which stops the old one
   * working. Anyone holding the address sees the calls in it, as the team page shows them.
   */
  startCalendarFeed: memberProcedure.handler(async ({ context }) => {
    if (!context.role) throw new ORPCError('FORBIDDEN', { message: 'Only the team has a feed' })
    await prisma.onboardingMember.update({
      where: { volunteerId: context.volunteer.id },
      data: { calendarToken: newActionToken() },
    })
    return {
      message: context.calendarToken
        ? 'New feed address made; the old one has stopped working'
        : 'Your calendar feed is ready',
    }
  }),

  /** Stops the member's calendar feed; a calendar subscribed to it keeps what it last fetched. */
  stopCalendarFeed: memberProcedure.handler(async ({ context }) => {
    await prisma.onboardingMember.updateMany({
      where: { volunteerId: context.volunteer.id },
      data: { calendarToken: null },
    })
    return { message: 'Calendar feed turned off' }
  }),

  /** "I'll host": a call with no host, or whose host asked for cover. */
  take: memberProcedure.input(callId).handler(async ({ input, context }) => {
    if (!context.role) throw new ORPCError('FORBIDDEN', { message: 'Only the team hosts calls' })
    const call = await upcomingCall(input.callId)
    if (!needsHost(call, new Date()) || call.hostId === context.volunteer.id) {
      throw new ORPCError('CONFLICT', { message: 'Someone is already hosting that call' })
    }
    const confirmedAt = takenIsConfirmed(call.startsAt, new Date()) ? new Date() : null
    const { count } = await prisma.onboardingCall.updateMany({
      where: {
        id: call.id,
        hostId: call.hostId,
        coverRequestedAt: call.coverRequestedAt,
        confirmedAt: call.confirmedAt,
      },
      data: freshHost(context.volunteer.id, confirmedAt),
    })
    if (count === 0) throw new ORPCError('CONFLICT', { message: 'Someone else just took it' })
    const [taken, link] = await Promise.all([
      prisma.onboardingCall.findUniqueOrThrow({ where: { id: call.id } }),
      meetLink(),
    ])
    await emailMember(context.volunteer, ownCallEmail(context.volunteer, taken, true, link))
    if (call.hostId !== null) {
      // Covering for them: the call comes off the calendar of the host it was taken from.
      const before = await prisma.volunteer.findUniqueOrThrow({ where: { id: call.hostId } })
      await emailMember(before, movedOffEmail(before, taken, context.volunteer.name, link))
    }
    return { message: "You're hosting it" }
  }),

  confirm: memberProcedure.input(callId).handler(async ({ input, context }) => {
    const call = await upcomingCall(input.callId)
    if (call.hostId !== context.volunteer.id) throw notHost()
    await confirm(call.id)
    return { message: "Thanks, you're on" }
  }),

  requestCover: memberProcedure.input(callId).handler(async ({ input, context }) => {
    const call = await upcomingCall(input.callId)
    if (call.hostId !== context.volunteer.id && !context.manages) throw notHost()
    if (!call.hostId) throw new ORPCError('BAD_REQUEST', { message: 'Nobody is hosting it yet' })
    await requestCover(call.id)
    return { message: 'The rest of the team will be asked to cover it within the hour' }
  }),

  /** Swaps hosts with another member's call; that member is told. */
  swap: memberProcedure
    .input(z.object({ callId: z.number().int(), withCallId: z.number().int() }))
    .handler(async ({ input, context }) => {
      const mine = await upcomingCall(input.callId)
      const theirs = await upcomingCall(input.withCallId)
      if (mine.hostId !== context.volunteer.id) throw notHost()
      if (!theirs.hostId || theirs.hostId === context.volunteer.id) {
        throw new ORPCError('BAD_REQUEST', { message: 'Pick a call someone else is hosting' })
      }
      const other = theirs.hostId
      // Choosing a call this close is saying "I'm on", as taking one is.
      const chosen = takenIsConfirmed(theirs.startsAt, new Date()) ? new Date() : null
      await prisma.$transaction(async (tx) => {
        const a = await tx.onboardingCall.updateMany({
          where: { id: mine.id, hostId: mine.hostId },
          data: freshHost(other),
        })
        const b = await tx.onboardingCall.updateMany({
          where: { id: theirs.id, hostId: other },
          data: freshHost(context.volunteer.id, chosen),
        })
        if (a.count + b.count !== 2) {
          throw new ORPCError('CONFLICT', { message: 'One of those calls just changed' })
        }
      })
      const [them, nowTheirs, noLongerTheirs] = await Promise.all([
        prisma.volunteer.findUniqueOrThrow({ where: { id: other } }),
        prisma.onboardingCall.findUniqueOrThrow({ where: { id: mine.id } }),
        prisma.onboardingCall.findUniqueOrThrow({ where: { id: theirs.id } }),
      ])
      const link = await meetLink()
      await emailMember(
        them,
        swappedEmail(context.volunteer.name, them, nowTheirs, noLongerTheirs, link),
      )
      await emailMember(them, movedOffEmail(them, noLongerTheirs, context.volunteer.name, link))
      await emailMember(
        context.volunteer,
        ownCallEmail(context.volunteer, noLongerTheirs, true, link),
      )
      await emailMember(context.volunteer, ownCallEmail(context.volunteer, nowTheirs, false, link))
      return { message: `Swapped with ${them.name}` }
    }),

  /** Changes a call's time, such as to the host's usual time; Luma follows. */
  setTime: memberProcedure
    .input(z.object({ callId: z.number().int(), startsAt: future }))
    .handler(async ({ input, context }) => {
      const call = await upcomingCall(input.callId)
      if (call.hostId !== context.volunteer.id && !context.manages) throw notHost()
      if (input.startsAt <= new Date()) {
        throw new ORPCError('BAD_REQUEST', { message: 'Pick a time in the future' })
      }
      const moved = await prisma.onboardingCall.update({
        where: { id: call.id },
        data: {
          startsAt: input.startsAt,
          lumaStale: true,
          remindedAt: null,
          teamAskedAt: null,
          icsSequence: { increment: 1 },
          // A host whose call someone else moved is asked again.
          ...(call.hostId !== context.volunteer.id && { confirmedAt: null }),
        },
        include: { host: true },
      })
      if (moved.host) {
        const link = await meetLink()
        await emailMember(
          moved.host,
          moved.host.id === context.volunteer.id
            ? ownCallEmail(moved.host, moved, true, link)
            : movedEmail(context.volunteer.name, moved.host, moved, call.startsAt, link),
        )
      }
      return { message: 'Time changed' }
    }),

  /** The lead's; a host may cancel a call nobody has registered for. */
  cancel: memberProcedure.input(callId).handler(async ({ input, context }) => {
    const call = await upcomingCall(input.callId)
    const own = call.hostId === context.volunteer.id && hostMayCancel(call, new Date())
    if (!context.manages && !own) throw new ORPCError('FORBIDDEN')
    const cancelled = await prisma.onboardingCall.update({
      where: { id: call.id },
      data: { cancelledAt: new Date(), lumaStale: true, icsSequence: { increment: 1 } },
      include: { host: true },
    })
    if (cancelled.host) {
      const link = await meetLink()
      await emailMember(
        cancelled.host,
        cancelled.host.id === context.volunteer.id
          ? ownCallEmail(cancelled.host, cancelled, false, link)
          : cancelledEmail(context.volunteer.name, cancelled.host, cancelled, link),
      )
    }
    return { message: 'Call cancelled' }
  }),

  add: managerProcedure.input(z.object({ name, startsAt: future })).handler(async ({ input }) => {
    if (input.startsAt <= new Date()) {
      throw new ORPCError('BAD_REQUEST', { message: 'Pick a time in the future' })
    }
    await prisma.onboardingCall.create({
      data: { name: input.name, startsAt: input.startsAt, actionToken: newActionToken() },
    })
    return { message: 'Call added' }
  }),

  /** Puts a member down to host a call, or nobody; the new host is told. */
  assign: managerProcedure
    .input(z.object({ callId: z.number().int(), hostId: z.number().int().nullable() }))
    .handler(async ({ input, context }) => {
      const call = await upcomingCall(input.callId)
      if (input.hostId !== null && !(await isMember(input.hostId))) {
        throw new ORPCError('BAD_REQUEST', { message: 'Only a team member can host' })
      }
      if (input.hostId === call.hostId) return { message: 'No change' }
      // A host the lead puts on a close call has agreed it with them; no reminder would come.
      const confirmedAt =
        input.hostId !== null && takenIsConfirmed(call.startsAt, new Date()) ? new Date() : null
      const updated = await prisma.onboardingCall.update({
        where: { id: call.id },
        data: freshHost(input.hostId, confirmedAt),
        include: { host: true },
      })
      const link = await meetLink()
      const me = context.volunteer
      if (updated.host) {
        await emailMember(
          updated.host,
          updated.host.id === me.id
            ? ownCallEmail(me, updated, true, link)
            : assignedEmail(me.name, updated.host, updated, link),
        )
      }
      if (call.hostId !== null) {
        const before = await prisma.volunteer.findUniqueOrThrow({ where: { id: call.hostId } })
        await emailMember(
          before,
          before.id === me.id
            ? ownCallEmail(me, updated, false, link)
            : movedOffEmail(before, updated, updated.host?.name ?? null, link),
        )
      }
      return {
        message: updated.host ? `${updated.host.name} is hosting it` : 'Nobody is hosting it',
      }
    }),

  /**
   * Adds a regular call, or changes one. A change moves, or drops, its coming calls that nobody
   * hosts yet; a hosted call keeps its time, which its host may have chosen.
   */
  saveSlot: managerProcedure
    .input(
      z.object({
        slotId: z.number().int().optional(),
        name,
        firstDay: z.date(),
        everyWeeks: z.number().int().min(1).max(4),
        time: z.string().regex(TIME_PATTERN, 'Give the time as HH:MM'),
      }),
    )
    .handler(async ({ input }) => {
      const { slotId, ...data } = input
      const now = new Date()
      if (slotId === undefined) {
        await prisma.onboardingSlot.create({ data })
      } else {
        const [slot] = await prisma.onboardingSlot.updateManyAndReturn({
          where: { id: slotId },
          data,
        })
        if (!slot) throw new ORPCError('NOT_FOUND', { message: 'That regular call was removed' })
        const open = await prisma.onboardingCall.findMany({
          where: { slotId, hostId: null, cancelledAt: null, startsAt: { gt: now } },
        })
        for (const call of open) {
          const day = call.slotDay!
          const startsAt = atTime(day, slot.time)
          if (slotFallsOn(slot, day) && startsAt > now) {
            await prisma.onboardingCall.update({
              where: { id: call.id },
              data: { name: slot.name, startsAt, lumaStale: true, icsSequence: { increment: 1 } },
            })
          } else if (call.lumaEventId) {
            // Freed from its slot day, so the slot can make that day's call again.
            await prisma.onboardingCall.update({
              where: { id: call.id },
              data: {
                cancelledAt: now,
                lumaStale: true,
                slotId: null,
                slotDay: null,
                icsSequence: { increment: 1 },
              },
            })
          } else {
            await prisma.onboardingCall.delete({ where: { id: call.id } })
          }
        }
      }
      await makeCallsFromSlots(now)
      return { message: slotId === undefined ? 'Regular call added' : 'Regular call saved' }
    }),

  /** Stops making calls from it; the calls already made stay. */
  removeSlot: managerProcedure
    .input(z.object({ slotId: z.number().int() }))
    .handler(async ({ input }) => {
      const { count } = await prisma.onboardingSlot.deleteMany({ where: { id: input.slotId } })
      if (!count) throw new ORPCError('NOT_FOUND')
      return { message: 'Regular call removed' }
    }),

  /** The Meet link and what each Luma event says; every coming event is updated. */
  saveSettings: managerProcedure
    .input(
      z.object({
        meetLink: z
          .string()
          .regex(/^[^\x00-\x1f\x7f]*$/, 'Give the link on one line')
          .pipe(z.url({ protocol: /^https$/ }).max(300))
          .nullable(),
        lumaTitle: z.string().trim().max(200).nullable(),
        lumaDescription: z.string().trim().max(5000).nullable(),
      }),
    )
    .handler(async ({ input }) => {
      const before = await onboardingSettings()
      const data = {
        meetLink: input.meetLink,
        lumaTitle: input.lumaTitle || null,
        lumaDescription: input.lumaDescription || null,
      }
      await prisma.$transaction([
        prisma.onboardingSettings.upsert({
          where: { id: 1 },
          create: { id: 1, ...data },
          update: data,
        }),
        prisma.onboardingCall.updateMany({
          where: { startsAt: { gt: new Date() }, cancelledAt: null },
          data: {
            lumaStale: true,
            ...(before.meetLink !== input.meetLink && { icsSequence: { increment: 1 } }),
          },
        }),
      ])
      if (before.meetLink !== input.meetLink) {
        // Each host's invite holds the link, so each gets one with the new link.
        const hosted = await prisma.onboardingCall.findMany({
          where: { startsAt: { gt: new Date() }, cancelledAt: null, hostId: { not: null } },
          include: { host: true },
        })
        for (const call of hosted) {
          await emailMember(call.host!, meetLinkEmail(call.host!, call, input.meetLink))
        }
      }
      const onLuma =
        lumaIsLive() &&
        (await prisma.onboardingCall.count({
          where: { lumaEventId: { not: null }, cancelledAt: null, startsAt: { gt: new Date() } },
        })) > 0
      if (onLuma && before.meetLink && !input.meetLink) {
        // Luma's API has no way to take a meeting link off an event (lib/luma.ts).
        return {
          message: 'Saved. Luma keeps the old Meet link: take it off each event on Luma itself',
        }
      }
      return { message: 'Saved; Luma is updated within the hour' }
    }),

  /**
   * Uploads a cover for every Luma event, or with null goes back to the default; every coming
   * event is updated.
   */
  setLumaCover: managerProcedure
    .input(z.object({ coverDataUrl: z.string().max(MAX_COVER_DATA_URL_LENGTH).nullable() }))
    .handler(async ({ input, context }) => {
      let lumaCoverUrl: string | null = null
      if (input.coverDataUrl !== null) {
        const client = lumaClient()
        if (!client) {
          throw new ORPCError('BAD_REQUEST', {
            message: "This copy of Action Hub doesn't talk to Luma, so it can't take a cover",
          })
        }
        // Each upload is decoded in full, so a burst of them could exhaust the server's memory.
        const { allowed, retryAfterMs } = checkRateLimit(context.request, 'luma-cover-upload', {
          limit: 10,
          windowMs: 10 * 60_000,
        })
        if (!allowed) throw new ORPCError('TOO_MANY_REQUESTS', { cause: { retryAfterMs } })
        const { image, contentType } = await toLumaCover(input.coverDataUrl)
        try {
          lumaCoverUrl = await client.uploadImage(image, contentType)
        } catch (err) {
          logger.error({ err }, 'Luma cover upload failed')
          throw new ORPCError('BAD_GATEWAY', {
            message: "Luma didn't take the cover. Try again in a few minutes",
          })
        }
      }
      await prisma.$transaction([
        prisma.onboardingSettings.upsert({
          where: { id: 1 },
          create: { id: 1, lumaCoverUrl },
          update: { lumaCoverUrl },
        }),
        prisma.onboardingCall.updateMany({
          where: { startsAt: { gt: new Date() }, cancelledAt: null },
          data: { lumaStale: true },
        }),
      ])
      return {
        message: lumaCoverUrl
          ? 'Cover saved; Luma is updated within the hour'
          : 'Back to the usual cover; Luma is updated within the hour',
      }
    }),

  /**
   * Whoever may join the team, by name, across every chapter and hidden profiles included, so
   * the lead can find anyone; only what picking someone needs.
   */
  people: managerProcedure
    .input(
      z.object({
        search: z.string().trim().min(SEARCH_MIN).max(SEARCH_MAX),
        /** Leaves out whoever is on the team already. */
        notOnTeam: z.boolean().optional(),
      }),
    )
    .handler(async ({ input, context }) => {
      const { allowed } = checkRateLimit(
        context.request,
        `onboarding-people:${context.volunteer.id}`,
        { limit: 20, windowMs: 60 * 1000 },
      )
      if (!allowed) {
        throw new ORPCError('TOO_MANY_REQUESTS', { message: 'Too many searches; try later' })
      }
      const like = `%${input.search.replace(/[\\%_]/g, '\\$&')}%`
      const matching = await prisma.$queryRaw<{ id: number }[]>`
        SELECT id FROM volunteers
        WHERE ${ELIGIBLE_SQL} AND public.unaccent(name) ILIKE public.unaccent(${like})
          ${
            input.notOnTeam
              ? Prisma.sql`AND id NOT IN (SELECT volunteer_id FROM onboarding_members)`
              : Prisma.empty
          }
        ORDER BY name, id
        LIMIT ${PEOPLE_LIMIT}
      `
      const found = await prisma.volunteer.findMany({
        where: { id: { in: matching.map((r) => r.id) } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        select: { id: true, name: true, country: true, chapter: { select: { name: true } } },
      })
      return found.map((v) => ({
        id: v.id,
        name: v.name,
        country: v.country,
        chapter: v.chapter?.name ?? null,
      }))
    }),

  addMember: managerProcedure.input(volunteerId).handler(async ({ input }) => {
    const volunteer = await eligible(input.volunteerId)
    await prisma.onboardingMember.upsert({
      where: { volunteerId: volunteer.id },
      create: { volunteerId: volunteer.id },
      update: {},
    })
    return { message: `${volunteer.name} is on the team` }
  }),

  /** Takes someone off the team and off the calls they were hosting, which then need a host. */
  removeMember: managerProcedure.input(volunteerId).handler(async ({ input, context }) => {
    const member = await prisma.onboardingMember.findUnique({
      where: { volunteerId: input.volunteerId },
    })
    if (!member) throw new ORPCError('NOT_FOUND')
    if (member.role === 'LEAD' && !context.access.globalAdmin) {
      throw new ORPCError('FORBIDDEN', { message: 'Only a global admin can remove the lead' })
    }
    const freed = await prisma.$transaction(async (tx) => {
      await tx.onboardingMember.delete({ where: { volunteerId: member.volunteerId } })
      const hosted = await tx.onboardingCall.findMany({
        where: { hostId: member.volunteerId, cancelledAt: null, startsAt: { gt: new Date() } },
        select: { id: true },
      })
      const calls = []
      for (const call of hosted) {
        calls.push(
          await tx.onboardingCall.update({ where: { id: call.id }, data: freshHost(null) }),
        )
      }
      return calls
    })
    // Their calls come off their calendar, as for anyone the lead takes off a call.
    const them = await prisma.volunteer.findUniqueOrThrow({ where: { id: member.volunteerId } })
    const link = await meetLink()
    for (const call of freed) await emailMember(them, movedOffEmail(them, call, null, link))
    return { message: 'Removed from the team' }
  }),

  /**
   * The address of a member's own Luma account; a member sets theirs, the lead anyone's. Luma makes
   * it a manager of their events, who sees who registered, so an address other than their
   * Action Hub one is used only once someone follows the link emailed to it. The hourly job puts
   * whichever address is in force on their events.
   */
  setLumaEmail: memberProcedure
    .input(z.object({ volunteerId: z.number().int(), lumaEmail: z.email().max(200).nullable() }))
    .handler(async ({ input, context }) => {
      if (input.volunteerId !== context.volunteer.id && !context.manages) {
        throw new ORPCError('FORBIDDEN', {
          message: "Only the lead sets someone else's Luma email",
        })
      }
      const member = await prisma.onboardingMember.findUnique({
        where: { volunteerId: input.volunteerId },
        select: {
          lumaEmail: true,
          volunteer: { select: { name: true, email: true, emailConfirmed: true } },
        },
      })
      if (!member) throw new ORPCError('NOT_FOUND')
      const { volunteer } = member
      const lumaEmail = input.lumaEmail?.trim().toLowerCase() || null
      if (lumaEmail === null || lumaEmail === volunteer.email?.toLowerCase()) {
        await prisma.onboardingMember.update({
          where: { volunteerId: input.volunteerId },
          data: { lumaEmail: null, ...noPendingLumaEmail() },
        })
        return {
          message: volunteer.emailConfirmed
            ? 'Their Action Hub email is used on Luma'
            : 'Their Action Hub email is used on Luma once they confirm it',
        }
      }
      if (lumaEmail === member.lumaEmail) {
        await prisma.onboardingMember.update({
          where: { volunteerId: input.volunteerId },
          data: noPendingLumaEmail(),
        })
        return { message: `${lumaEmail} is already their Luma email` }
      }
      // Each link sent is an email to an address nobody has vouched for.
      const hour = 60 * 60 * 1000
      const allowed =
        checkRateLimit(context.request, `onboarding-luma-email:${input.volunteerId}`, {
          limit: 5,
          windowMs: hour,
        }).allowed &&
        checkRateLimit(context.request, 'onboarding-luma-email', { limit: 20, windowMs: hour })
          .allowed
      if (!allowed) {
        throw new ORPCError('TOO_MANY_REQUESTS', { message: 'Too many links sent; try later' })
      }
      // Sent before it is saved, so a failed send leaves any earlier link working.
      const requestedAt = new Date()
      const token = newActionToken()
      const sent = await emailMember(
        { name: 'there', email: lumaEmail },
        lumaEmailConfirmEmail(volunteer.name, token),
        { essential: true },
      )
      if (!sent) {
        throw new ORPCError('SERVICE_UNAVAILABLE', {
          message: "We couldn't email that address; try again later",
        })
      }
      // Unless a later request saved its own link meanwhile, or they left the team.
      const { count } = await prisma.onboardingMember.updateMany({
        where: {
          volunteerId: input.volunteerId,
          OR: [{ lumaEmailRequestedAt: null }, { lumaEmailRequestedAt: { lt: requestedAt } }],
        },
        data: {
          pendingLumaEmail: lumaEmail,
          lumaEmailToken: token,
          lumaEmailRequestedAt: requestedAt,
        },
      })
      if (count === 0) {
        if (!(await isMember(input.volunteerId))) throw new ORPCError('NOT_FOUND')
        throw new ORPCError('CONFLICT', {
          message: 'Their Luma email changed meanwhile; try again',
        })
      }
      return { message: `We've emailed ${lumaEmail} a link to confirm it` }
    }),

  /** What a Luma email link confirms, for the page it opens; no sign-in needed. */
  lumaEmailByToken: publicProcedure
    .input(z.object({ token: z.string().min(1).max(100) }))
    .handler(async ({ input }) => {
      const member = await memberByLumaToken(input.token)
      return { name: member.volunteer.name, lumaEmail: member.pendingLumaEmail }
    }),

  /** The link's "Confirm"; only the newest link sent confirms anything. */
  confirmLumaEmail: publicProcedure
    .input(z.object({ token: z.string().min(1).max(100) }))
    .handler(async ({ input }) => {
      const member = await memberByLumaToken(input.token)
      const { count } = await prisma.onboardingMember.updateMany({
        where: { volunteerId: member.volunteerId, lumaEmailToken: input.token },
        data: { lumaEmail: member.pendingLumaEmail, ...noPendingLumaEmail() },
      })
      if (count === 0) throw linkGone()
      return { message: `Confirmed: ${member.pendingLumaEmail} is added to their Luma events` }
    }),

  /** The lead names deputies. */
  setRole: memberProcedure
    .input(
      z.object({
        volunteerId: z.number().int(),
        role: z.enum([OnboardingRole.DEPUTY, OnboardingRole.MEMBER]),
      }),
    )
    .handler(async ({ input, context }) => {
      if (context.role !== 'LEAD' && !context.access.globalAdmin) {
        throw new ORPCError('FORBIDDEN', { message: 'Only the lead names deputies' })
      }
      const { count } = await prisma.onboardingMember.updateMany({
        where: { volunteerId: input.volunteerId, role: { not: OnboardingRole.LEAD } },
        data: { role: input.role },
      })
      if (!count) throw new ORPCError('NOT_FOUND')
      return { message: input.role === 'DEPUTY' ? 'Now a deputy' : 'No longer a deputy' }
    }),

  /** A global admin names the lead, who joins the team if not on it; the old lead stays on. */
  setLead: adminProcedure.input(volunteerId).handler(async ({ input }) => {
    const volunteer = await eligible(input.volunteerId)
    await prisma.$transaction([
      prisma.onboardingMember.updateMany({
        where: { role: OnboardingRole.LEAD },
        data: { role: OnboardingRole.MEMBER },
      }),
      prisma.onboardingMember.upsert({
        where: { volunteerId: volunteer.id },
        create: { volunteerId: volunteer.id, role: OnboardingRole.LEAD },
        update: { role: OnboardingRole.LEAD },
      }),
    ])
    return { message: `${volunteer.name} leads Global Onboarding` }
  }),

  /** What a reminder's link is about, for the page it opens; no sign-in needed. */
  byToken: publicProcedure
    .input(z.object({ token: z.string().min(1).max(100) }))
    .handler(async ({ input }) => {
      const call = await liveCallByToken(input.token)
      return {
        name: call.name,
        startsAt: call.startsAt,
        hostName: call.host!.name,
        confirmed: call.confirmedAt !== null,
        coverRequested: call.coverRequestedAt !== null,
      }
    }),

  /** A reminder's "I'm on" or "I need cover", on the host's behalf. */
  respond: publicProcedure
    .input(z.object({ token: z.string().min(1).max(100), answer: z.enum(['on', 'cover']) }))
    .handler(async ({ input }) => {
      const call = await liveCallByToken(input.token)
      if (input.answer === 'on') {
        await confirm(call.id)
        return { message: "Thanks, you're on. See you there!" }
      }
      await requestCover(call.id)
      return {
        message: "Thanks for letting us know. We'll ask the rest of the team to cover it.",
      }
    }),
}
