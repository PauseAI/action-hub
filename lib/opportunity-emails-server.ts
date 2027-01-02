import { ORPCError } from '@orpc/server'
import type { OpportunityEmail } from '@/generated/prisma/client'
import { OpportunityEmailKind } from '@/generated/prisma/enums'
import { isEmailConfigured, sendOpportunityEmail } from './email'
import { env } from './env'
import { todayUtc } from './opportunities'
import { loadOpportunities } from './opportunities-list'
import { mondayOf, writeGlobalEmail, writeLeadsEmail } from './opportunity-emails'
import { prisma } from './prisma'
import { addressesIn } from './schemas'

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
) {
  const { count } = await prisma.opportunityEmail.updateMany({
    where: { id, updatedAt: basedOn, sentAt: null },
    data,
  })
  if (count) return
  const email = await prisma.opportunityEmail.findUnique({ where: { id } })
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

/** Who PauseAI Global's email goes to, and where replies do; null until both are set. */
export async function globalRecipients() {
  const settings = await prisma.platformSettings.findUniqueOrThrow(SETTINGS)
  const to = addressesIn(settings.opportunityEmailTo ?? '')
  const replyTo = settings.opportunityEmailReplyTo
  return to.length > 0 && replyTo ? { to, replyTo } : null
}

/** Sends PauseAI Global's email, once. Says who it did not reach, if anyone. */
export async function sendGlobalEmail(seen: Seen, sentById: number): Promise<string> {
  const email = await prisma.opportunityEmail.findUnique({ where: { id: seen.id } })
  if (email?.kind !== 'GLOBAL') {
    throw new ORPCError('BAD_REQUEST', { message: 'Only the Global email can be sent from here' })
  }
  const recipients = await globalRecipients()
  if (!recipients || !isEmailConfigured()) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'A global admin has to say who gets it, and where replies go, in Platform settings',
    })
  }
  // Marked first, so that two people pressing Send at once send it once.
  await change(seen, { sentAt: new Date(), sentById })
  const missed: string[] = []
  for (const to of recipients.to) {
    const { subject, body } = email
    const sent = await sendOpportunityEmail({
      to,
      replyTo: recipients.replyTo,
      subject,
      body,
    }).catch(() => false)
    if (!sent) missed.push(to)
  }
  if (missed.length === recipients.to.length) {
    await prisma.opportunityEmail.update({
      where: { id: seen.id },
      data: { sentAt: null, sentById: null },
    })
    throw new ORPCError('INTERNAL_SERVER_ERROR', {
      message: 'The email could not be sent to anyone. Try again in a few minutes.',
    })
  }
  const count = recipients.to.length - missed.length
  const reached = `Sent to ${count} ${count === 1 ? 'address' : 'addresses'}`
  return missed.length > 0 ? `${reached}, but not to ${missed.join(', ')}` : reached
}
