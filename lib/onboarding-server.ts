import { Prisma } from '@/generated/prisma/client'
import { generateAuthToken } from './auth'
import { ADDRESSABLE } from './calls'
import { sendOnboardingCallEmail, type OnboardingEmail } from './email'
import { logger } from './logger'
import { CALL_MINUTES, ONBOARDING_PATH } from './onboarding'
import { env } from './env'
import { feedIcs } from './onboarding-ics'
import { prisma } from './prisma'

/** Who on the team can be emailed: their account is live and they have an address. */
export const REACHABLE = {
  deletedAt: null,
  suspendedAt: null,
  email: { not: null },
} satisfies Prisma.VolunteerWhereInput

/** Who may join the team: the same accounts a coordinator's call may reach. */
export const ELIGIBLE = ADDRESSABLE

/** ELIGIBLE as a condition on `volunteers`, for raw SQL; lib/onboarding-server.test.ts holds the two together. */
export const ELIGIBLE_SQL = Prisma.sql`deleted_at IS NULL AND suspended_at IS NULL
  AND duplicate_of_id IS NULL AND approval_status = 'approved' AND email_confirmed`

export const newActionToken = generateAuthToken

/** A call's fields reset whenever its host changes, so the new host starts afresh. */
export const freshHost = (hostId: number | null, confirmedAt: Date | null = null) => ({
  hostId,
  confirmedAt,
  coverRequestedAt: null,
  remindedAt: null,
  teamAskedAt: null,
  actionToken: newActionToken(),
  // The host is a host of the Luma event too.
  lumaStale: true,
  icsSequence: { increment: 1 },
})

export async function onboardingSettings() {
  const settings = await prisma.onboardingSettings.findUnique({ where: { id: 1 } })
  return {
    meetLink: settings?.meetLink ?? null,
    lumaTitle: settings?.lumaTitle ?? null,
    lumaDescription: settings?.lumaDescription ?? null,
    lumaCoverUrl: settings?.lumaCoverUrl ?? null,
  }
}

export const meetLink = async () => (await onboardingSettings()).meetLink

/** Sends `email` to `to`; a failure is logged, never thrown, so one bad address stops nothing. */
export async function emailMember(
  to: { name: string; email: string | null; deletedAt?: Date | null; suspendedAt?: Date | null },
  email: OnboardingEmail,
  { essential = false } = {},
): Promise<boolean> {
  // An account that can no longer sign in is not on the team, whatever a call still says.
  if (!to.email || to.deletedAt || to.suspendedAt) return false
  try {
    return await sendOnboardingCallEmail({ to: to.email, name: to.name, email, essential })
  } catch (err) {
    logger.error({ err, subject: email.subject }, 'onboarding email failed')
    return false
  }
}

/** The team's reachable members, except `exceptId`. */
export async function reachableTeam(exceptId: number | null) {
  const rows = await prisma.onboardingMember.findMany({
    where: {
      volunteer: REACHABLE,
      ...(exceptId !== null && { NOT: { volunteerId: exceptId } }),
    },
    select: { volunteer: { select: { id: true, name: true, email: true } } },
  })
  return rows.map((r) => r.volunteer)
}

/**
 * Takes a deleted account off the team, with any Luma address it gave. Calls not yet over lose
 * their host; the hourly job takes the account off every event it hosted, however late.
 */
export async function leaveOnboarding(volunteerId: number) {
  await prisma.onboardingMember.deleteMany({ where: { volunteerId } })
  const notOver = {
    cancelledAt: null,
    startsAt: { gt: new Date(Date.now() - CALL_MINUTES * 60 * 1000) },
  }
  const hosted = await prisma.onboardingCall.findMany({
    where: { hostId: volunteerId, ...notOver },
    select: { id: true },
  })
  for (const call of hosted) {
    await prisma.onboardingCall.update({ where: { id: call.id }, data: freshHost(null) })
  }
  // Without an event there is nothing to take them off; the hourly job takes them off the rest.
  await prisma.onboardingCall.updateMany({
    where: { hostId: volunteerId, lumaEventId: null },
    data: { lumaHostEmail: null },
  })
}

/** How far back a calendar feed keeps calls, so a past call stays in the member's calendar. */
const FEED_PAST_DAYS = 30

export type CalendarFeedKind = 'mine' | 'all'

/** A member's private feed addresses; the token in them is all a calendar app needs. */
export const calendarFeedUrls = (token: string) => {
  const base = `${env.APP_URL}/api${ONBOARDING_PATH}/calendar/${token}`
  return { mine: `${base}/mine.ics`, all: `${base}/all.ics` }
}

/**
 * The iCalendar feed `token` signs, of the calls its member hosts or of every call; null when no
 * member on the team, with a live account, holds that token.
 */
export async function calendarFeed(token: string, kind: CalendarFeedKind, now = new Date()) {
  const member = await prisma.onboardingMember.findFirst({
    where: { calendarToken: token, volunteer: { deletedAt: null, suspendedAt: null } },
    select: { volunteerId: true },
  })
  if (!member) return null
  const calls = await prisma.onboardingCall.findMany({
    where: {
      cancelledAt: null,
      startsAt: { gte: new Date(now.getTime() - FEED_PAST_DAYS * 24 * 60 * 60 * 1000) },
      ...(kind === 'mine' && { hostId: member.volunteerId }),
    },
    orderBy: { startsAt: 'asc' },
    include: { host: { select: { id: true, name: true } } },
  })
  return feedIcs(
    calls.map((c) => ({
      ...c,
      confirmed: c.confirmedAt !== null,
      coverRequested: c.coverRequestedAt !== null,
    })),
    { memberId: member.volunteerId, all: kind === 'all' },
    { appUrl: env.APP_URL, meetLink: await meetLink() },
    now,
  )
}
