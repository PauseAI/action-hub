import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { prisma } from '@/lib/prisma'
import { setEmailTransport, UnconfiguredTransport } from '@/lib/email-transport'
import { suppressAddresses } from '@/lib/email-suppression'
import { logger } from '@/lib/logger'
import { createAdmin, createChapter, createChapterLead, createVolunteer } from '@/test/factories'
import { anon, clientAs } from '@/test/rpc'
import { emails } from '@/test/fakes/email'
import { rateLimit } from '@/test/fakes/rate-limit'
import { FakeSes } from '@/test/fakes/ses'

const SUBJECT = 'Test email from Action Hub'

let ses: FakeSes
beforeEach(async () => {
  await prisma.emailSendCount.deleteMany()
  ses = new FakeSes()
  setEmailTransport(ses.transport())
  vi.spyOn(logger, 'error').mockImplementation(() => logger as never)
})
afterEach(() => {
  setEmailTransport(emails)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('admin.emailPreview.sendTest', () => {
  it("sends one email to the admin's own address and gives the provider's message ID", async () => {
    const admin = await createAdmin()
    expect(await clientAs(admin).admin.emailPreview.sendTest()).toEqual({
      accepted: true,
      provider: 'ses',
      messageId: 'ses-message-1',
    })
    expect(ses.recipients).toEqual([admin.email])
    expect(ses.commands[0].input).toMatchObject({
      ConfigurationSetName: 'action-hub',
      Content: { Simple: { Subject: { Data: SUBJECT } } },
    })
  })

  it('says which version sent it, through which provider and when, in UK time', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-07-01T18:20:00Z') })
    vi.stubEnv('RAILWAY_GIT_COMMIT_SHA', undefined)
    vi.stubEnv('RENDER_GIT_COMMIT', '6bb76e6aaaabbbbccccddddeeeeffff000011112')
    const { sendTest, preview } = clientAs(await createAdmin()).admin.emailPreview
    await sendTest()
    expect(ses.commands[0].input.Content?.Simple?.Body?.Html?.Data).toContain(
      'Sent by version 6bb76e6, through Amazon SES, on Thu 1 Jul, 19:20 UK time.',
    )

    // The preview, with no commit, as in local development, and at its sample time.
    vi.stubEnv('RENDER_GIT_COMMIT', undefined)
    setEmailTransport(emails)
    expect((await preview({ type: 'test-email' })).html).toContain(
      'Sent by an unknown version, through the email stub, on Wed 23 Dec, 19:20 UK time.',
    )
  })

  it('counts towards the bulk cap, leaving the admin every password reset they may have', async () => {
    await clientAs(await createAdmin()).admin.emailPreview.sendTest()
    const counts = await prisma.emailSendCount.findMany({ select: { bucket: true, count: true } })
    expect(counts).toEqual([{ bucket: 'bulk', count: 1 }])
  })

  it('ignores a recipient, subject or body in the request', async () => {
    const admin = await createAdmin()
    const other = await createVolunteer()
    const sendTest = clientAs(admin).admin.emailPreview.sendTest as (
      input: unknown,
    ) => Promise<unknown>
    await sendTest({ to: other.email, email: other.email, subject: 'Mine', html: 'my own words' })
    expect(ses.recipients).toEqual([admin.email])
    const sent = JSON.stringify(ses.commands[0].input)
    expect(sent).toContain(SUBJECT)
    expect(sent).not.toContain('my own words')
  })

  it('refuses everyone but a global admin whose address is confirmed', async () => {
    const lead = await createChapterLead(await createChapter())
    for (const who of [await createVolunteer(), lead]) {
      await expect(clientAs(who).admin.emailPreview.sendTest()).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    }
    await expect(anon().admin.emailPreview.sendTest()).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    })
    const unconfirmed = await createAdmin({ emailConfirmed: false })
    await expect(clientAs(unconfirmed).admin.emailPreview.sendTest()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(ses.recipients).toEqual([])
  })

  it('sends nothing once the address on the account is no longer confirmed', async () => {
    const admin = await createAdmin()
    await prisma.volunteer.update({ where: { id: admin.id }, data: { emailConfirmed: false } })
    await expect(clientAs(admin).admin.emailPreview.sendTest()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    expect(ses.recipients).toEqual([])
  })

  it('is rate limited per admin', async () => {
    const admin = await createAdmin()
    rateLimit.denyNext(90_000)
    await expect(clientAs(admin).admin.emailPreview.sendTest()).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: 'Too many test emails. Try again in 2 minutes.',
    })
    rateLimit.denyNext(1_000)
    await expect(clientAs(admin).admin.emailPreview.sendTest()).rejects.toMatchObject({
      message: 'Too many test emails. Try again in 1 minute.',
    })
    expect(rateLimit.configFor(`test-email:${admin.id}`)).toEqual({
      limit: 5,
      windowMs: 10 * 60 * 1000,
    })
    expect(ses.recipients).toEqual([])
  })

  it("says why the provider refused, without the provider's own words", async () => {
    const admin = await createAdmin()
    ses.refuse('UnrecognizedClientException', 'token AKIASECRETKEY for someone@else.org is invalid')
    const result = await clientAs(admin).admin.emailPreview.sendTest()
    expect(result).toEqual({
      accepted: false,
      provider: 'ses',
      reason: expect.stringContaining('credentials'),
    })
    expect(JSON.stringify(result)).not.toMatch(/AKIA|someone@else/)
  })

  it('says when the address is suppressed or the hourly cap is reached', async () => {
    const admin = await createAdmin()
    vi.stubEnv('EMAIL_HOURLY_CAP', '0')
    expect(await clientAs(admin).admin.emailPreview.sendTest()).toMatchObject({
      accepted: false,
      reason: expect.stringContaining('hourly limit'),
    })
    await suppressAddresses([admin.email!], 'bounce', null)
    expect(await clientAs(admin).admin.emailPreview.sendTest()).toMatchObject({
      accepted: false,
      provider: 'ses',
      reason: expect.stringContaining('bounced'),
    })
    expect(ses.recipients).toEqual([])
  })

  it('says when no provider is set up', async () => {
    setEmailTransport(new UnconfiguredTransport())
    expect(await clientAs(await createAdmin()).admin.emailPreview.sendTest()).toEqual({
      accepted: false,
      provider: 'none',
      reason: expect.stringContaining('No email provider'),
    })
  })
})
