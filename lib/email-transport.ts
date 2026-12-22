import { randomUUID } from 'node:crypto'
import { Resend } from 'resend'
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2'
import type { PrismaClient } from '@/generated/prisma/client'
import {
  type Delivery,
  type DeliveryFailure,
  type EmailProvider,
  failureFrom,
} from './email-delivery'
import { env } from './env'
import { logger } from './logger'

export type EmailAttachment = {
  filename: string
  content: string
  /** Such as `text/calendar; charset=utf-8; method=REQUEST`, which Gmail shows as an invite. */
  contentType: string
}

export type OutgoingEmail = {
  to: string
  subject: string
  html: string
  replyTo?: string
  /** One person's own request, such as a password reset: kept out of the bulk cap. */
  essential?: boolean
  attachments?: EmailAttachment[]
}

/**
 * The last hop of an outgoing email. Every template in `lib/email.tsx` builds an OutgoingEmail
 * and hands it to whichever transport `emailTransport()` returns (a real provider comes inside
 * GuardedTransport); tests swap in their own with `setEmailTransport`.
 */
export abstract class EmailTransport {
  /** Who takes the mail in the end, whatever wraps them. */
  abstract readonly provider: EmailProvider
  /** Hands the email on, and says who took it or why it was not sent. */
  abstract deliver(email: OutgoingEmail): Promise<Delivery>
  /** Resolves true once the email has been accepted; false when it could not be sent. */
  async send(email: OutgoingEmail): Promise<boolean> {
    return (await this.deliver(email)).accepted
  }
  /** False when sends are dropped, so callers can skip email-only features. */
  configured(): boolean {
    return true
  }
}

type EmailEnv = Pick<
  typeof env,
  | 'STUB_EMAIL'
  | 'RESEND_API_KEY'
  | 'FROM_EMAIL'
  | 'REPLY_TO_EMAIL'
  | 'EMAIL_PROVIDER'
  | 'AWS_REGION'
  | 'SES_CONFIGURATION_SET'
>

/** The part of the Resend SDK this transport uses, so tests can pass a fake client. */
export type ResendClient = Pick<Resend, 'emails'>

export class ResendTransport extends EmailTransport {
  readonly provider = 'resend'

  constructor(
    private readonly config: EmailEnv,
    private readonly resend: ResendClient = new Resend(config.RESEND_API_KEY),
  ) {
    super()
  }

  async deliver({ to, subject, html, replyTo, attachments }: OutgoingEmail): Promise<Delivery> {
    try {
      const payload: Parameters<Resend['emails']['send']>[0] = {
        from: this.config.FROM_EMAIL,
        to: [to],
        subject,
        html,
      }
      if (attachments?.length) {
        payload.attachments = attachments.map((a) => ({
          filename: a.filename,
          content: Buffer.from(a.content),
          contentType: a.contentType,
        }))
      }
      const effectiveReplyTo = replyTo || this.config.REPLY_TO_EMAIL
      if (effectiveReplyTo) payload.replyTo = effectiveReplyTo
      const { data, error } = await this.resend.emails.send(payload)
      if (error) {
        logger.error(`[EMAIL ERROR] ${error.message}`)
        return { accepted: false, provider: this.provider, reason: failureFrom(error) }
      }
      return { accepted: true, provider: this.provider, messageId: data?.id }
    } catch (err) {
      logger.error(err, '[EMAIL ERROR]')
      return { accepted: false, provider: this.provider, reason: failureFrom(err) }
    }
  }
}

/** The part of the SESv2 client this transport uses, so tests can pass a fake client. */
export type SesClient = Pick<SESv2Client, 'send'>

/** Amazon SES. Credentials come from the AWS SDK's own chain (AWS_ACCESS_KEY_ID and friends). */
export class SesTransport extends EmailTransport {
  readonly provider = 'ses'

  constructor(
    private readonly config: EmailEnv,
    private readonly ses: SesClient = new SESv2Client({ region: config.AWS_REGION }),
  ) {
    super()
  }

  async deliver({ to, subject, html, replyTo, attachments }: OutgoingEmail): Promise<Delivery> {
    const effectiveReplyTo = replyTo || this.config.REPLY_TO_EMAIL
    try {
      const { MessageId } = await this.ses.send(
        new SendEmailCommand({
          FromEmailAddress: this.config.FROM_EMAIL,
          Destination: { ToAddresses: [to] },
          ...(effectiveReplyTo && { ReplyToAddresses: [effectiveReplyTo] }),
          ConfigurationSetName: this.config.SES_CONFIGURATION_SET,
          Content: {
            Simple: {
              Subject: { Data: subject, Charset: 'UTF-8' },
              Body: { Html: { Data: html, Charset: 'UTF-8' } },
              ...(attachments?.length && {
                Attachments: attachments.map((a) => ({
                  FileName: a.filename,
                  ContentType: a.contentType,
                  ContentDisposition: 'ATTACHMENT' as const,
                  RawContent: Buffer.from(a.content),
                })),
              }),
            },
          },
        }),
      )
      return { accepted: true, provider: this.provider, messageId: MessageId }
    } catch (err) {
      logger.error(err, '[EMAIL ERROR] SES')
      return { accepted: false, provider: this.provider, reason: failureFrom(err) }
    }
  }
}

/** Development transport: writes each email to disk and logs the path so it can be opened. */
export class FileStubTransport extends EmailTransport {
  static readonly DIR = '/tmp/action-hub-emails'
  readonly provider = 'stub'

  async deliver({ to, subject, html, attachments = [] }: OutgoingEmail): Promise<Delivery> {
    const fs = await import('fs/promises')
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
    const slug = subject
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '')
      .slice(0, 60)
    // A fan-out sends several same-subject emails within one millisecond, so the timestamp
    // alone would name the same file for each of them.
    const file = `${FileStubTransport.DIR}/${timestamp}_${slug}_${randomUUID().slice(0, 8)}.html`
    await fs.mkdir(FileStubTransport.DIR, { recursive: true })
    await fs.writeFile(file, html)
    for (const a of attachments) await fs.writeFile(`${file.slice(0, -5)}_${a.filename}`, a.content)
    logger.info(`[EMAIL STUB] To: ${to} | Subject: ${subject}\n[EMAIL STUB] Preview: ${file}`)
    return { accepted: true, provider: this.provider }
  }
}

/** Used when neither a stub, SES nor a Resend key is configured: logs the send and drops it. */
export class UnconfiguredTransport extends EmailTransport {
  readonly provider = 'none'

  async deliver({ to, subject }: OutgoingEmail): Promise<Delivery> {
    logger.info(`[EMAIL NOT CONFIGURED] Would send to ${to}: ${subject}`)
    return { accepted: false, provider: this.provider, reason: 'not_configured' }
  }

  configured(): boolean {
    return false
  }
}

const HOUR_MS = 60 * 60 * 1000
/** Essential emails one address may be sent in an hour, so nobody can flood a stranger with resets. */
export const ESSENTIAL_PER_RECIPIENT_HOURLY = 5

/** The shared caps: each bucket's setting, read on every send so a change applies at once. */
const CAPS = {
  bulk: { setting: 'EMAIL_HOURLY_CAP', cap: () => env.EMAIL_HOURLY_CAP },
  essential: { setting: 'EMAIL_ESSENTIAL_HOURLY_CAP', cap: () => env.EMAIL_ESSENTIAL_HOURLY_CAP },
} as const
type SharedCap = keyof typeof CAPS

/** Counts the emails a shared cap refused, apart from its allowance, which a failed send gives back. */
const refusedBucket = (bucket: SharedCap) => `${bucket}:refused`

const startOfHour = (time: number) => new Date(Math.floor(time / HOUR_MS) * HOUR_MS)

/**
 * Each hour, this one or the one before `now`, in which EMAIL_HOURLY_CAP refused mail. Only the
 * bulk cap alerts: that is the bug or hijacked admin this guard is for, while anyone outside
 * can push essential mail (resets, signups) past its cap.
 */
export async function bulkCapRefusals(
  db: Pick<PrismaClient, 'emailSendCount'>,
  now: Date,
): Promise<string[]> {
  const rows = await db.emailSendCount.findMany({
    where: {
      hour: { gte: new Date(startOfHour(now.getTime()).getTime() - HOUR_MS) },
      bucket: refusedBucket('bulk'),
      count: { gt: 0 },
    },
    orderBy: { hour: 'asc' },
  })
  return rows.map(
    ({ hour, count }) =>
      `${CAPS.bulk.setting} refused ${count} in the hour from ${hour.toISOString()}`,
  )
}

/**
 * Wraps a real provider so that a bug or a hijacked admin cannot mail everyone: at most
 * EMAIL_HOURLY_CAP emails an hour go out in all, and the hourly `email-cap-check` job alerts
 * when the cap refused any. With `suppression` (SES, which reports bounces), nothing reaches the
 * provider for a suppressed address (lib/email-suppression.ts). Essential mail (a password
 * reset, a confirmation link) is kept apart, so a bulk run cannot lock anyone out and anyone
 * requesting resets cannot use up the bulk allowance: it has its own cap,
 * EMAIL_ESSENTIAL_HOURLY_CAP, and, when EMAIL_HASH_SECRET is set to key it, a limit per
 * recipient. Counts live in the database, so every process shares them. Fails closed: when the
 * database cannot answer, nothing is sent.
 */
export class GuardedTransport extends EmailTransport {
  constructor(
    readonly inner: EmailTransport,
    private readonly options: { suppression: boolean } = { suppression: true },
  ) {
    super()
  }

  get provider(): EmailProvider {
    return this.inner.provider
  }

  async deliver(email: OutgoingEmail): Promise<Delivery> {
    const refused = (reason: DeliveryFailure): Delivery => ({
      accepted: false,
      provider: this.provider,
      reason,
    })
    let db: PrismaClient | undefined
    let hour = startOfHour(Date.now())
    const claimed: string[] = []
    const giveBack = () =>
      db &&
      this.release(db, hour, claimed).catch((err: unknown) =>
        logger.error(err, '[EMAIL ERROR] Could not return a send slot'),
      )
    try {
      // Loaded here, not at the top: the test harness imports this module before it has set
      // the database URL that `lib/prisma` reads when it is first imported.
      const [{ prisma }, suppression] = await Promise.all([
        import('./prisma'),
        import('./email-suppression'),
      ])
      db = prisma
      if (this.options.suppression) {
        const reason = await suppression.suppressionOf(email.to)
        if (reason) {
          logger.info(`[EMAIL SUPPRESSED] Not sending "${email.subject}": ${reason}`)
          return refused(reason)
        }
      }
      hour = startOfHour(Date.now())
      // Each bucket with its cap, and the shared cap it stands for, if any.
      const buckets: [string, number, SharedCap | null][] = []
      if (email.essential) {
        // Keyed like the suppression list, so the row cannot be matched against addresses.
        if (env.EMAIL_HASH_SECRET) {
          const key = suppression.suppressionKey(email.to)
          buckets.push([`to:${key}`, ESSENTIAL_PER_RECIPIENT_HOURLY, null])
        }
        buckets.push(['essential', CAPS.essential.cap(), 'essential'])
      } else {
        buckets.push(['bulk', CAPS.bulk.cap(), 'bulk'])
      }
      for (const [bucket, cap, shared] of buckets) {
        if (!(await this.claim(prisma, hour, bucket, cap, shared))) {
          await giveBack()
          return refused(shared ? 'hourly_cap' : 'recipient_limit')
        }
        claimed.push(bucket)
      }
    } catch (err) {
      logger.error(err, '[EMAIL ERROR] Suppression or cap check failed; not sending')
      await giveBack()
      return refused('check_failed')
    }
    const delivery = await this.inner.deliver(email).catch((err: unknown) => {
      logger.error(err, '[EMAIL ERROR]')
      return refused(failureFrom(err))
    })
    // A send that went nowhere gives its slots back, so an outage does not use up the hour.
    if (!delivery.accepted) await giveBack()
    return delivery
  }

  configured(): boolean {
    return this.inner.configured()
  }

  /**
   * Takes one send from `bucket`'s allowance this hour; false once `cap` are taken. One
   * statement, so concurrent first sends in a new hour neither collide nor pass the cap.
   */
  private async claim(
    db: PrismaClient,
    hour: Date,
    bucket: string,
    cap: number,
    shared: SharedCap | null,
  ): Promise<boolean> {
    if (cap > 0) {
      const taken = await db.$queryRaw<{ count: number }[]>`
        INSERT INTO email_send_counts (hour, bucket, count) VALUES (${hour}, ${bucket}, 1)
        ON CONFLICT (hour, bucket) DO UPDATE SET count = email_send_counts.count + 1
        WHERE email_send_counts.count < ${cap}
        RETURNING count`
      if (taken.length) return true
    }
    if (!shared) return false
    const [{ count }] = await db.$queryRaw<{ count: number }[]>`
      INSERT INTO email_send_counts (hour, bucket, count)
      VALUES (${hour}, ${refusedBucket(shared)}, 1)
      ON CONFLICT (hour, bucket) DO UPDATE SET count = email_send_counts.count + 1
      RETURNING count`
    if (count === 1) {
      logger.error(
        { hour, cap },
        `[EMAIL CAP] ${CAPS[shared].setting} of ${cap} reached; no more ${bucket} email until the next hour`,
      )
    }
    return false
  }

  private async release(db: PrismaClient, hour: Date, buckets: string[]): Promise<void> {
    if (buckets.length === 0) return
    await db.emailSendCount.updateMany({
      where: { hour, bucket: { in: buckets }, count: { gt: 0 } },
      data: { count: { decrement: 1 } },
    })
  }
}

/** SES and Resend come wrapped in GuardedTransport; the stub and the unconfigured drop do not. */
export function createEmailTransport(config: EmailEnv = env): EmailTransport {
  if (config.STUB_EMAIL) return new FileStubTransport()
  if (config.EMAIL_PROVIDER === 'ses') return new GuardedTransport(new SesTransport(config))
  if (config.RESEND_API_KEY) {
    // Resend reports no bounces here, so there is no suppression list to check.
    return new GuardedTransport(new ResendTransport(config), { suppression: false })
  }
  return new UnconfiguredTransport()
}

let current: EmailTransport | undefined

/** The process-wide transport, built from the environment on first use. */
export function emailTransport(): EmailTransport {
  return (current ??= createEmailTransport())
}

/**
 * Replaces the process-wide transport; `undefined` makes the next call rebuild it from
 * the environment. Returns the previous transport so a caller can restore it.
 */
export function setEmailTransport(
  transport: EmailTransport | undefined,
): EmailTransport | undefined {
  const previous = current
  current = transport
  return previous
}
