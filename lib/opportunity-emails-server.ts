import { isDeepStrictEqual } from 'node:util'
import { ORPCError } from '@orpc/server'
import { Prisma, type OpportunityEmail } from '@/generated/prisma/client'
import { OpportunityEmailKind } from '@/generated/prisma/enums'
import { isEmailConfigured, sendOpportunityEmail } from './email'
import { DELIVERY_FAILURES, failureFrom, mayHaveGone } from './email-delivery'
import { env } from './env'
import { logger } from './logger'
import { todayUtc } from './opportunities'
import { loadOpportunities } from './opportunities-list'
import { mondayOf, writeGlobalEmail, writeLeadsEmail } from './opportunity-emails'
import { prisma } from './prisma'

const KINDS = Object.values(OpportunityEmailKind)
const SETTINGS = { where: { id: 1 } }

/** What an email would say if written now. */
async function write(kind: OpportunityEmailKind) {
  const today = todayUtc()
  const entries = await loadOpportunities({ confirmedAt: { not: null } })
  if (kind === 'LEADS') return writeLeadsEmail(entries, today, env.APP_URL)
  const waiting = await prisma.opportunity.count({ where: { confirmedAt: null } })
  return { ...writeGlobalEmail(entries, waiting, today, env.APP_URL), discordText: null }
}

export const thisWeek = (now: Date) => new Date(mondayOf(now.toISOString().slice(0, 10)))

/** Writes each of this week's emails that is not there yet, and says how many that was. */
export async function writeWeek(now: Date): Promise<number> {
  const week = thisWeek(now)
  const there = await prisma.opportunityEmail.findMany({ where: { week }, select: { kind: true } })
  let written = 0
  for (const kind of KINDS.filter((k) => !there.some((e) => e.kind === k))) {
    const { count } = await prisma.opportunityEmail.createMany({
      data: { kind, week, ...(await write(kind)) },
      skipDuplicates: true,
    })
    written += count
  }
  return written
}

/** Which version of an email someone is looking at. */
type Seen = { id: number; basedOn: Date }

/** Changes an email not yet sent, if it is still the version `seen`. */
async function change(
  { id, basedOn }: Seen,
  data: Partial<Pick<OpportunityEmail, 'subject' | 'body' | 'discordText' | 'sentAt' | 'sentById'>>,
  db: Pick<Prisma.TransactionClient, 'opportunityEmail'> = prisma,
) {
  const { count } = await db.opportunityEmail.updateMany({
    where: { id, updatedAt: basedOn, sentAt: null },
    data,
  })
  if (count) return
  const email = await db.opportunityEmail.findUnique({ where: { id } })
  if (!email) throw new ORPCError('NOT_FOUND', { message: 'Email not found' })
  throw new ORPCError('CONFLICT', {
    message: email.sentAt
      ? 'This email has already been sent'
      : 'Someone else has just changed this email. Copy what you wrote, then reload the page.',
  })
}

export const saveEmail = (
  seen: Seen,
  text: Pick<OpportunityEmail, 'subject' | 'body' | 'discordText'>,
) => change(seen, text)

/** Writes one again from the opportunities as they are, in place of any edits. */
export async function rewriteEmail(seen: Seen) {
  const { kind } = await prisma.opportunityEmail.findUniqueOrThrow({ where: { id: seen.id } })
  await change(seen, await write(kind))
}

/** The group PauseAI Global's email goes to, and where replies do; null until both are set. */
export async function globalRecipients() {
  const { opportunityEmailTo: to, opportunityEmailReplyTo: replyTo } =
    await prisma.platformSettings.findUniqueOrThrow(SETTINGS)
  return to && replyTo ? { to, replyTo } : null
}

type Recipients = NonNullable<Awaited<ReturnType<typeof globalRecipients>>>

/** What to do to an email while nobody else can change or send it. */
async function whileHeld<T>(id: number, work: (tx: Prisma.TransactionClient) => Promise<T>) {
  try {
    return await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM opportunity_emails WHERE id = ${id} FOR UPDATE NOWAIT`
        return work(tx)
      },
      { timeout: 60_000 },
    )
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.meta?.code === LOCKED) {
      throw new ORPCError('CONFLICT', { message: 'This email is being sent at the moment' })
    }
    throw e
  }
}
/** Postgres's code for a row someone else holds. */
const LOCKED = '55P03'

/**
 * Sends PauseAI Global's email, once, to the address the sender was shown. It is marked as sent only
 * once it has been, so one that failed or was cut short can be sent again. When it is unclear whether
 * it went, the error says to check first.
 */
export async function sendGlobalEmail(
  { to, replyTo, ...seen }: Seen & Recipients,
  sentById: number,
): Promise<string> {
  const recipients = await globalRecipients()
  if (!recipients || !isEmailConfigured()) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'A global admin has to say who gets it, and where replies go, in Platform settings',
    })
  }
  if (!isDeepStrictEqual(recipients, { to, replyTo })) {
    throw new ORPCError('CONFLICT', { message: 'Who gets it has just changed. Check, then send.' })
  }
  return whileHeld(seen.id, async (tx) => {
    const email = await tx.opportunityEmail.findUnique({ where: { id: seen.id } })
    if (email?.kind !== 'GLOBAL') {
      throw new ORPCError('BAD_REQUEST', { message: 'Only the Global email can be sent from here' })
    }
    await change(seen, { sentAt: new Date(), sentById }, tx)
    const { subject, body } = email
    const delivery = await sendOpportunityEmail({ to, replyTo, subject, body }).catch(
      (err: unknown) => {
        logger.error(err, 'Sending a weekly email failed')
        return { accepted: false as const, reason: failureFrom(err) }
      },
    )
    if (!delivery.accepted) {
      throw new ORPCError('INTERNAL_SERVER_ERROR', {
        message: mayHaveGone(delivery.reason)
          ? 'No clear answer came back. It may have gone. Check the group before sending it again.'
          : `Nothing was sent. ${DELIVERY_FAILURES[delivery.reason]}`,
      })
    }
    return `Sent to ${to}`
  })
}
