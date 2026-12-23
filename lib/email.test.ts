import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import * as e from './email'
import { env } from './env'
import {
  createEmailTransport,
  EmailTransport,
  emailTransport,
  setEmailTransport,
  FileStubTransport,
  GuardedTransport,
  ResendTransport,
  type ResendClient,
  SesTransport,
  type SesClient,
  UnconfiguredTransport,
} from './email-transport'
import { emails } from '@/test/fakes/email'
import { logger } from './logger'
import http from 'node:http'
import { Resend } from 'resend'
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2'

const sendMock = vi.fn()
const resendClient = { emails: { send: sendMock } } as unknown as ResendClient

afterEach(() => {
  vi.restoreAllMocks()
  sendMock.mockReset()
})

describe('html tagged template', () => {
  it('escapes interpolations except rawHtml, and stringifies null as empty', () => {
    expect(e.html`<b>${'<i>'}</b>${e.rawHtml('<u>')}${null}${'"&\''}`).toBe(
      '<b>&lt;i&gt;</b><u>&quot;&amp;&#39;',
    )
  })
})

const baseEnv = {
  STUB_EMAIL: false,
  RESEND_API_KEY: undefined,
  FROM_EMAIL: 'from@x',
  REPLY_TO_EMAIL: undefined,
  EMAIL_PROVIDER: 'resend',
  AWS_REGION: undefined,
  SES_CONFIGURATION_SET: undefined,
}
const message = { to: 'a@b.c', subject: 'Hello', html: '<p>hi</p>' }

describe('email transports', () => {
  let log: ReturnType<typeof vi.spyOn>
  beforeEach(() => {
    log = vi.spyOn(logger, 'info').mockImplementation(() => logger as never)
    vi.spyOn(logger, 'error').mockImplementation(() => logger as never)
  })

  /** The provider a transport hands mail to, inside the guard real providers come wrapped in. */
  const provider = (transport: EmailTransport) =>
    transport instanceof GuardedTransport ? transport.inner : transport

  it('is chosen from the environment: stub first, then a guarded Resend, else unconfigured', () => {
    expect(createEmailTransport({ ...baseEnv, STUB_EMAIL: true })).toBeInstanceOf(FileStubTransport)
    // Resend sits behind the cap too, so a bug cannot mail everyone on either provider.
    const resend = createEmailTransport({ ...baseEnv, RESEND_API_KEY: 'key' })
    expect(resend).toBeInstanceOf(GuardedTransport)
    expect(provider(resend)).toBeInstanceOf(ResendTransport)
    expect(createEmailTransport(baseEnv)).toBeInstanceOf(UnconfiguredTransport)
  })

  it('sends through SES only when EMAIL_PROVIDER says so, even with a Resend key set', () => {
    const ses = {
      ...baseEnv,
      RESEND_API_KEY: 'key',
      EMAIL_PROVIDER: 'ses',
      AWS_REGION: 'eu-west-1',
    }
    const transport = createEmailTransport(ses)
    expect(transport).toBeInstanceOf(GuardedTransport)
    expect(provider(transport)).toBeInstanceOf(SesTransport)
    expect(createEmailTransport({ ...ses, STUB_EMAIL: true })).toBeInstanceOf(FileStubTransport)
    expect(provider(createEmailTransport({ ...ses, EMAIL_PROVIDER: 'resend' }))).toBeInstanceOf(
      ResendTransport,
    )
  })

  it('sends through SES with the configuration set and reply-to, and reports failures', async () => {
    const send = vi.fn().mockResolvedValue({ MessageId: 'm1' })
    const ses = new SesTransport(
      { ...baseEnv, AWS_REGION: 'eu-west-1', SES_CONFIGURATION_SET: 'action-hub' },
      { send } as unknown as SesClient,
    )
    expect(await ses.send({ ...message, replyTo: 'b@x' })).toBe(true)
    const command = send.mock.calls[0][0]
    expect(command).toBeInstanceOf(SendEmailCommand)
    expect(command.input).toEqual({
      FromEmailAddress: 'from@x',
      Destination: { ToAddresses: ['a@b.c'] },
      ReplyToAddresses: ['b@x'],
      ConfigurationSetName: 'action-hub',
      Content: {
        Simple: {
          Subject: { Data: 'Hello', Charset: 'UTF-8' },
          Body: { Html: { Data: '<p>hi</p>', Charset: 'UTF-8' } },
        },
      },
    })
    send.mockRejectedValueOnce(Object.assign(new Error('throttled'), { name: 'TooManyRequests' }))
    expect(await ses.send(message)).toBe(false)
    expect(send.mock.calls[1][0].input).not.toHaveProperty('ReplyToAddresses')
    expect(logger.error).toHaveBeenCalledWith(expect.any(Error), '[EMAIL ERROR] SES')
  })

  it('puts a signed SendEmail request on the wire through the real SES SDK', async () => {
    // A stand-in for the SESv2 endpoint, so the SDK's signing, serialisation and error parsing
    // run for real instead of being replaced by the fake client above.
    const requests: { path: string | undefined; auth: string; body: Record<string, unknown> }[] = []
    let fail = false
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        requests.push({
          path: req.url,
          auth: String(req.headers.authorization),
          body: JSON.parse(body),
        })
        if (fail) {
          res.writeHead(400, {
            'content-type': 'application/json',
            'x-amzn-errortype': 'MessageRejected',
          })
          res.end(JSON.stringify({ message: 'Email address is not verified.' }))
        } else {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ MessageId: 'ses-message-1' }))
        }
      })
    })
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server has no port')
    const client = new SESv2Client({
      region: 'eu-west-1',
      endpoint: `http://127.0.0.1:${address.port}`,
      credentials: { accessKeyId: 'AKIDTEST', secretAccessKey: 'secret' },
      maxAttempts: 1,
    })
    const ses = new SesTransport(
      { ...baseEnv, AWS_REGION: 'eu-west-1', SES_CONFIGURATION_SET: 'action-hub' },
      client,
    )
    try {
      expect(await ses.send(message)).toBe(true)
      expect(requests[0].path).toBe('/v2/email/outbound-emails')
      expect(requests[0].auth).toMatch(
        /^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d+\/eu-west-1\/ses\//,
      )
      expect(requests[0].body).toEqual({
        FromEmailAddress: 'from@x',
        Destination: { ToAddresses: ['a@b.c'] },
        ConfigurationSetName: 'action-hub',
        Content: {
          Simple: {
            Subject: { Data: 'Hello', Charset: 'UTF-8' },
            Body: { Html: { Data: '<p>hi</p>', Charset: 'UTF-8' } },
          },
        },
      })
      fail = true
      expect(await ses.send(message)).toBe(false)
      const [err] = vi.mocked(logger.error).mock.calls.at(-1) as [Error]
      expect(err.name).toBe('MessageRejected')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })

  it('reports the provider, its message ID and a reason that repeats nothing it said', async () => {
    const send = vi.fn().mockResolvedValueOnce({ MessageId: 'm1' })
    const ses = new SesTransport(baseEnv, { send } as unknown as SesClient)
    expect(await ses.deliver(message)).toEqual({ accepted: true, provider: 'ses', messageId: 'm1' })
    send.mockRejectedValueOnce(Object.assign(new Error('AKIA1'), { name: 'MessageRejected' }))
    expect(await ses.deliver(message)).toEqual({
      accepted: false,
      provider: 'ses',
      reason: 'rejected',
    })

    const resend = new ResendTransport({ ...baseEnv, RESEND_API_KEY: 'key' }, resendClient)
    sendMock.mockResolvedValueOnce({ data: { id: 'r1' }, error: null })
    expect(await resend.deliver(message)).toEqual({
      accepted: true,
      provider: 'resend',
      messageId: 'r1',
    })
    sendMock.mockResolvedValueOnce({
      data: null,
      error: { name: 'validation_error', statusCode: 401, message: 'key re_1 is invalid' },
    })
    expect(await resend.deliver(message)).toEqual({
      accepted: false,
      provider: 'resend',
      reason: 'credentials',
    })

    expect(await new FileStubTransport().deliver(message)).toEqual({
      accepted: true,
      provider: 'stub',
    })
    expect(await new UnconfiguredTransport().deliver(message)).toEqual({
      accepted: false,
      provider: 'none',
      reason: 'not_configured',
    })
  })

  it('attaches files on SES, Resend and the stub, and leaves them off when there are none', async () => {
    const invite = {
      filename: 'invite.ics',
      content: 'BEGIN:VCALENDAR',
      contentType: 'text/calendar; method=REQUEST',
    }
    const send = vi.fn().mockResolvedValue({ MessageId: 'm1' })
    const ses = new SesTransport(baseEnv, { send } as unknown as SesClient)
    expect(await ses.send({ ...message, attachments: [invite] })).toBe(true)
    expect(send.mock.calls[0][0].input.Content.Simple.Attachments).toEqual([
      {
        FileName: 'invite.ics',
        ContentType: 'text/calendar; method=REQUEST',
        ContentDisposition: 'ATTACHMENT',
        RawContent: Buffer.from('BEGIN:VCALENDAR'),
      },
    ])
    await ses.send({ ...message, attachments: [] })
    expect(send.mock.calls[1][0].input.Content.Simple).not.toHaveProperty('Attachments')

    const resend = new ResendTransport({ ...baseEnv, RESEND_API_KEY: 'key' }, resendClient)
    sendMock.mockResolvedValue({ error: null })
    await resend.send({ ...message, attachments: [invite] })
    expect(sendMock.mock.calls[0][0].attachments).toEqual([
      {
        filename: 'invite.ics',
        content: Buffer.from('BEGIN:VCALENDAR'),
        contentType: 'text/calendar; method=REQUEST',
      },
    ])
    await resend.send(message)
    expect(sendMock.mock.calls[1][0]).not.toHaveProperty('attachments')

    const stub = new FileStubTransport()
    expect(await stub.send({ ...message, attachments: [invite] })).toBe(true)
    const [line] = log.mock.calls.at(-1) as [string]
    const preview = line.match(/Preview: (\S+)\.html/)![1]
    const fs = await import('fs/promises')
    expect(await fs.readFile(`${preview}_invite.ics`, 'utf8')).toBe('BEGIN:VCALENDAR')
  })

  it('is built once from the environment and can be swapped', () => {
    const fake = emails
    expect(setEmailTransport(undefined)).toBe(fake)
    const fromEnv = emailTransport()
    expect(fromEnv).toBeInstanceOf(FileStubTransport)
    expect(emailTransport()).toBe(fromEnv)
    expect(setEmailTransport(fake)).toBe(fromEnv)
    expect(e.isEmailConfigured()).toBe(true)
  })

  it('writes a preview file when stubbed', async () => {
    const stub = new FileStubTransport()
    expect(stub.configured()).toBe(true)
    expect(await stub.send(message)).toBe(true)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[EMAIL STUB] To: a@b.c'))
  })

  it('logs and returns false when nothing is configured', async () => {
    const none = new UnconfiguredTransport()
    expect(none.configured()).toBe(false)
    expect(await none.send(message)).toBe(false)
    expect(log).toHaveBeenCalledWith(expect.stringContaining('[EMAIL NOT CONFIGURED]'))
  })

  it('sends through Resend, with the reply-to from the call or the env', async () => {
    const resend = new ResendTransport(
      { ...baseEnv, RESEND_API_KEY: 'key', REPLY_TO_EMAIL: 'reply@x' },
      resendClient,
    )
    sendMock.mockResolvedValue({ error: null })
    expect(await resend.send(message)).toBe(true)
    expect(sendMock.mock.calls[0][0]).toMatchObject({
      from: 'from@x',
      to: ['a@b.c'],
      replyTo: 'reply@x',
    })
    await resend.send({ ...message, replyTo: 'b@x' })
    expect(sendMock.mock.calls[1][0]).toMatchObject({ replyTo: 'b@x' })
  })

  it('reports Resend errors and thrown failures as false', async () => {
    const resend = new ResendTransport({ ...baseEnv, RESEND_API_KEY: 'key' }, resendClient)
    sendMock.mockResolvedValueOnce({ error: { message: 'nope' } })
    expect(await resend.send(message)).toBe(false)
    sendMock.mockRejectedValueOnce(new Error('network'))
    expect(await resend.send(message)).toBe(false)
    expect(sendMock.mock.calls[0][0]).not.toHaveProperty('replyTo')
  })

  it('puts the expected request on the wire through the real Resend SDK', async () => {
    // A stand-in for api.resend.com, so the SDK's serialisation and error handling run for
    // real instead of being replaced by the fake client above.
    const requests: { auth: string | undefined; body: Record<string, unknown> }[] = []
    let status = 200
    const server = http.createServer((req, res) => {
      let body = ''
      req.on('data', (chunk) => (body += chunk))
      req.on('end', () => {
        requests.push({ auth: req.headers.authorization, body: JSON.parse(body) })
        res.writeHead(status, { 'content-type': 'application/json' })
        res.end(
          JSON.stringify(
            status === 200
              ? { id: 'email_1' }
              : { statusCode: status, name: 'validation_error', message: 'bad from' },
          ),
        )
      })
    })
    await new Promise<void>((resolve) => server.listen(0, resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('server has no port')
    const client = new Resend('re_key', { baseUrl: `http://127.0.0.1:${address.port}` })
    const resend = new ResendTransport(
      { ...baseEnv, RESEND_API_KEY: 're_key', REPLY_TO_EMAIL: 'reply@x' },
      client,
    )
    try {
      expect(await resend.send(message)).toBe(true)
      expect(requests[0]).toEqual({
        auth: 'Bearer re_key',
        body: {
          from: 'from@x',
          to: ['a@b.c'],
          subject: 'Hello',
          html: '<p>hi</p>',
          reply_to: 'reply@x',
        },
      })
      status = 422
      expect(await resend.send(message)).toBe(false)
      expect(logger.error).toHaveBeenCalledWith('[EMAIL ERROR] bad from')
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
    // With the server gone the SDK reports the failed connection as an error, not a throw.
    expect(await resend.send(message)).toBe(false)
  })

  it('relays a message with a link to reply, and the sender as reply-to only if shared', async () => {
    const relay = { to: 'a@b.c', toName: 'A', fromName: 'B', subject: 'Hi', message: 'm' }
    await e.sendRelayMessage({ ...relay, replyTo: null, threadId: 7 })
    expect(emails.last).toMatchObject({ subject: '[Action Hub] Hi', replyTo: undefined })
    expect(emails.last.html).toContain(`${env.APP_URL}/inbox/messages/7`)
    expect(emails.last.html).not.toContain('reply to this email')
    await e.sendRelayMessage({ ...relay, replyTo: 'b@x', threadId: 7 })
    expect(emails.last).toMatchObject({ replyTo: 'b@x' })
    expect(emails.last.html).toContain('reply to this email')
  })
})

describe('essential mail', () => {
  it('marks what one person asked for as essential, and fan-out mail as not', async () => {
    await e.sendPasswordResetEmail({ to: 'r@example.com', resetToken: 't' })
    expect(emails.lastTo('r@example.com').essential).toBe(true)
    await e.sendWelcomeEmail({ to: 'w@example.com', name: 'W' })
    expect(emails.lastTo('w@example.com').essential).toBeUndefined()
  })
})

describe('daily summary', () => {
  it('sends one email with each section and its links, escaped', async () => {
    await e.sendDailySummaryEmail({
      to: 'owner@example.com',
      name: '<Olive>',
      subject: 'Action Hub: 2 things need you today',
      sections: [
        { heading: 'Your tasks', lines: [{ text: '“Book <venue>” is due today', href: '/t/1' }] },
        {
          heading: 'Westminster',
          lines: [{ text: 'Jo wants to help', href: '/projects/2#people' }],
          project: true,
        },
        {
          heading: 'Library',
          lines: [{ text: 'Al posted', href: '/projects/3' }],
          project: true,
        },
      ],
    })
    const sent = emails.lastTo('owner@example.com')!
    expect(sent.subject).toBe('Action Hub: 2 things need you today')
    expect(sent.html).toContain('Hi &lt;Olive&gt;')
    expect(sent.html).toContain('<h3 style="margin:24px 0 8px">Your tasks</h3>')
    // The projects share one heading, each named under it.
    expect(sent.html.match(/Projects you lead/g)).toHaveLength(1)
    expect(sent.html).toContain('<h4 style="margin:16px 0 6px">Westminster</h4>')
    expect(sent.html).toContain('<h4 style="margin:16px 0 6px">Library</h4>')
    expect(sent.html).toContain(`href="${env.APP_URL}/t/1"`)
    expect(sent.html).toContain('“Book &lt;venue&gt;” is due today')
  })
})

describe('templates', () => {
  it('builds every template with escaped content and the right links', async () => {
    const app = env.APP_URL

    expect(await e.buildWelcomeAndConfirmHtml('<A>', `${app}/verify?x`)).toContain('Hi &lt;A&gt;')
    expect(await e.buildApplicationReceivedHtml('A')).toContain('Application Received')
    expect(await e.buildApplicationApprovedHtml('A', app)).toContain(`${app}/login`)
    expect(await e.buildApplicationRejectedHtml('A')).not.toContain('Feedback from the team')
    expect(await e.buildApplicationRejectedHtml('A', '<notes>')).toContain('&lt;notes&gt;')
    expect(await e.buildApplicationNeedsInfoHtml('A', `${app}/login`)).not.toContain('white-space')
    expect(await e.buildApplicationNeedsInfoHtml('A', `${app}/login`, 'n')).toContain('white-space')
    expect(await e.buildApplicationReopenedHtml('A', `${app}/login`)).toContain('reopened')
    expect(await e.buildApplicationReopenedHtml('A', `${app}/login`, 'n')).toContain('white-space')
    expect(await e.buildPendingApplicationsSummaryHtml(3, app)).toContain('3')
    expect(await e.buildPasswordResetHtml(`${app}/reset`, 'A')).toContain('Reset Your Password')
    expect(
      await e.buildAdminInviteHtml(`${app}/invite`, 'B', { role: 'LEAD', chapterName: 'Kenya' }),
    ).toContain('B')
    expect(await e.buildOutreachLoginHtml(`${app}/outreach`)).toContain(`${app}/outreach`)
    expect(await e.buildWelcomeHtml('A', app)).toContain('Welcome')
    expect(await e.buildProjectNotificationHtml('A', 'S', 'M', 5, app, '<extra/>')).toContain(
      `${app}/projects/5`,
    )
    expect(await e.buildAdminAlertHtml('A', 'S', 'M', 'Go', `${app}/go`)).toContain('Go')
    expect(await e.buildLocalGroupSuggestionHtml('A', 'accepted', 'G')).toContain('Great news')
    expect(await e.buildLocalGroupSuggestionHtml('A', 'merge', 'G')).toContain('merged')
    expect(await e.buildLocalGroupSuggestionHtml('A', 'on_hold', 'G')).toContain('under review')
    expect(await e.buildLocalGroupSuggestionHtml('A', 'declined', 'G')).toContain('not to add')
    expect(await e.buildLocalGroupSuggestionHtml('A', 'weird', 'G', 'note')).toContain(
      'has been reviewed',
    )
    expect(await e.buildLocalGroupSuggestionHtml('A', 'weird', 'G', 'note')).toContain(
      '<em>note</em>',
    )
    expect(await e.buildRelayMessageHtml('A', 'B', 'S', 'M', undefined, '/t', false)).not.toContain(
      'about the project',
    )
    expect(await e.buildRelayMessageHtml('A', 'B', 'S', 'M', 'P', '/t', false)).toContain(
      'about the project',
    )

    const long = 'x'.repeat(200)
    const digest = await e.buildDigestHtml('A', app, [
      { id: 1, title: 'T', description: long, skill_names: ['a', 'b'], match_percent: 80 },
      { id: 2, title: 'U' },
    ])
    expect(digest).toContain('80% match')
    expect(digest).toContain('...')
    expect(digest).toContain('Skills: a, b')
    expect(await e.buildDigestHtml('A', app, [], true)).toContain('match your skills')

    expect(await e.buildTaskNudgeHtml('A', 'T', 'P', 1, 2, 10, 'commented', '1 Jan')).toContain(
      `${app}/projects/1#task-2`,
    )
    expect(
      await e.buildTaskFinalWarningHtml('A', 'T', 'P', 1, 2, 20, 'commented', '1 Jan', '9 Jan'),
    ).toContain('9 Jan')
    expect(await e.buildTaskSurrenderedOwnerHtml('O', 'V', 'T', 'P', 1)).toContain('V')
    expect(await e.buildTaskSurrenderedAssigneeHtml('A', 'T', 'P', 1)).toContain(
      `${app}/projects/1`,
    )
  })

  it('every send helper resolves through the transport', async () => {
    const base = { to: 'a@b.c', name: 'A' }
    const results = await Promise.all([
      e.sendWelcomeAndConfirmEmail({ ...base, token: 't' }),
      e.sendApplicationReceivedEmail(base),
      e.sendApplicationApprovedEmail(base),
      e.sendApplicationRejectedEmail({ ...base, applicantNotes: 'n' }),
      e.sendApplicationNeedsInfoEmail({ ...base, applicantNotes: 'n' }),
      e.sendApplicationReopenedEmail(base),
      e.sendPendingApplicationsSummaryEmail({ ...base, count: 2 }),
      e.sendPasswordResetEmail({ to: 'a@b.c', resetToken: 'r' }),
      e.sendAdminInviteEmail({
        to: 'a@b.c',
        inviteToken: 'i',
        invitedBy: 'B',
        invite: { role: 'DEPUTY', chapterName: 'Kenya' },
      }),
      e.sendOutreachLoginEmail({ to: 'a@b.c', loginToken: 'o' }),
      e.sendAdminAlertEmail({ ...base, subject: 'S', message: 'M', ctaLabel: 'L', ctaUrl: '/rel' }),
      e.sendAdminAlertEmail({
        ...base,
        subject: 'S',
        message: 'M',
        ctaLabel: 'L',
        ctaUrl: 'http://abs',
      }),
      e.sendProjectNotificationEmail({
        ...base,
        subject: 'S',
        message: 'M',
        projectTitle: 'P',
        projectId: 1,
      }),
      e.sendLocalGroupSuggestionEmail({ ...base, action: 'declined', groupName: 'G' }),
      e.sendLocalGroupSuggestionEmail({ ...base, action: 'other', groupName: 'G' }),
      e.sendDigestEmail({ ...base, projects: [{ id: 1, title: 'T' }] }),
      e.sendDigestEmail({ ...base, projects: [{ id: 1, title: 'T' }], isMatch: true }),
      e.sendTaskNudgeEmail({
        ...base,
        taskTitle: 'T',
        projectTitle: 'P',
        projectId: 1,
        taskId: 2,
        daysInactive: 3,
        activityPhrase: 'a',
        lastActivityDate: 'd',
      }),
      e.sendTaskFinalWarningEmail({
        ...base,
        taskTitle: 'T',
        projectTitle: 'P',
        projectId: 1,
        taskId: 2,
        daysInactive: 3,
        activityPhrase: 'a',
        lastActivityDate: 'd',
        surrenderDate: 's',
      }),
      e.sendTaskSurrenderedOwnerEmail({
        to: 'a@b.c',
        ownerName: 'O',
        volunteerName: 'V',
        taskTitle: 'T',
        projectTitle: 'P',
        projectId: 1,
      }),
      e.sendTaskSurrenderedAssigneeEmail({
        ...base,
        taskTitle: 'T',
        projectTitle: 'P',
        projectId: 1,
      }),
    ])
    expect(results.every(Boolean)).toBe(true)
    expect(await e.sendDigestEmail({ ...base, projects: [] })).toBe(false)
  })
})
