import { createHash, randomBytes } from 'node:crypto'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Volunteer } from '@/generated/prisma/client'
import { GET as serverMetadata } from '@/app/.well-known/oauth-authorization-server/route'
import { GET as resourceMetadata } from '@/app/.well-known/oauth-protected-resource/[[...path]]/route'
import { POST as mcp } from '@/app/api/mcp/route'
import { POST as token } from '@/app/api/oauth/token/route'
import {
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  dropDead,
  warnOfEndings,
  warnOwner,
} from '@/lib/claude-connections'
import { runEmailHousekeepingJob } from '@/jobs/email-housekeeping'
import { formatDate } from '@/lib/format-date'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapterLead,
  createOpportunity,
  createOrganiser,
  createVolunteer,
  TEST_PASSWORD,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { rateLimit } from '@/test/fakes/rate-limit'
import { anon, clientAs } from '@/test/rpc'

const APP = 'https://hub.example.org'
const MCP = `${APP}/api/mcp`
beforeEach(() => vi.stubEnv('APP_URL', APP))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

const pkce = () => {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}
const ask = (challenge: string, overrides: Record<string, string> = {}) => ({
  client_id: CLAUDE_CLIENT_ID,
  redirect_uri: CLAUDE_CALLBACK,
  response_type: 'code',
  code_challenge: challenge,
  code_challenge_method: 'S256',
  scope: 'opportunities:read opportunities:write',
  state: 'claude-state',
  resource: MCP,
  ...overrides,
})

async function post(form: Record<string, string>) {
  const response = await token(
    new Request(`${APP}/api/oauth/token`, {
      method: 'POST',
      body: new URLSearchParams({ client_id: CLAUDE_CLIENT_ID, ...form }),
    }),
  )
  return { status: response.status, headers: response.headers, body: await response.json() }
}

/** Approves as `person`, and returns the code Claude is sent with the verifier only it knows. */
async function approve(person: Volunteer, overrides: Record<string, string> = {}) {
  const { verifier, challenge } = pkce()
  const { redirectTo } = await clientAs(person).claude.approve(ask(challenge, overrides))
  return { code: new URL(redirectTo).searchParams.get('code')!, verifier, redirectTo }
}
const redeem = ({ code, verifier }: { code: string; verifier: string }) =>
  post({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: CLAUDE_CALLBACK,
    resource: MCP,
  })
const renew = (refresh: string) => post({ grant_type: 'refresh_token', refresh_token: refresh })
const connect = async (person: Volunteer, overrides = {}) =>
  (await redeem(await approve(person, overrides))).body as {
    access_token: string
    refresh_token: string
  }

const callMcp = (access?: string) =>
  mcp(
    new Request(MCP, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(access && { authorization: `Bearer ${access}` }),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    }),
  )
const status = async (access: string) => (await callMcp(access)).status
const later = (ms: number) => vi.setSystemTime(Date.now() + ms)

describe('how Claude finds out where to sign in', () => {
  it('is told by a 401, which leads to the sign-in and what it supports', async () => {
    const refused = await callMcp()
    expect(refused.status).toBe(401)
    const [, metadata] = /resource_metadata="([^"]+)"/.exec(
      refused.headers.get('www-authenticate')!,
    )!
    expect(metadata).toBe(`${APP}/.well-known/oauth-protected-resource/api/mcp`)
    expect(await resourceMetadata().json()).toMatchObject({
      resource: MCP,
      authorization_servers: [APP],
    })
    expect(await serverMetadata().json()).toMatchObject({
      issuer: APP,
      authorization_endpoint: `${APP}/oauth/authorize`,
      token_endpoint: `${APP}/api/oauth/token`,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      client_id_metadata_document_supported: true,
    })
  })
})

describe('connecting', () => {
  it('gives Claude the Opportunities tools, in the name of whoever allowed it', async () => {
    const organiser = await createOrganiser()
    const approval = await approve(organiser)
    expect(approval.redirectTo.startsWith(`${CLAUDE_CALLBACK}?`)).toBe(true)
    expect(new URL(approval.redirectTo).searchParams.get('state')).toBe('claude-state')
    const { status: ok, headers, body } = await redeem(approval)
    expect(ok).toBe(200)
    expect(headers.get('cache-control')).toBe('no-store')
    expect(body).toMatchObject({
      token_type: 'Bearer',
      expires_in: 3600,
      scope: 'opportunities:read opportunities:write',
    })

    const client = new Client({ name: 'claude', version: '1.0.0' })
    await client.connect(
      new StreamableHTTPClientTransport(new URL(MCP), {
        fetch: (input, init) => {
          const request = new Request(input, init)
          return request.method === 'POST'
            ? mcp(request)
            : Promise.resolve(new Response(null, { status: 405 }))
        },
        requestInit: { headers: { Authorization: `Bearer ${body.access_token}` } },
      }),
    )
    const names = (await client.listTools()).tools.map((t) => t.name)
    expect(names).toContain('save_opportunity')
    expect(names.some((n) => n.includes('bug'))).toBe(false)
    const { id } = await createOpportunity()
    await client.callTool({
      name: 'record_answer',
      arguments: { opportunityId: id, chapter: 'PauseAI Global', status: 'DOING' },
    })
    await client.close()
    expect(
      await prisma.opportunityResponse.findFirst({ where: { opportunityId: id } }),
    ).toMatchObject({ respondedById: organiser.id })

    const { address, connections } = await clientAs(organiser).claude.connections()
    expect(address).toBe(MCP)
    expect(connections).toEqual([
      {
        id: expect.any(Number),
        createdAt: expect.any(Date),
        lastUsedAt: expect.any(Date),
        approvedUntil: expect.any(Date),
        endsSoon: false,
      },
    ])
  })

  it('stores nothing that would let a reader of the database in', async () => {
    const { access_token: access, refresh_token: refresh } = await connect(await createOrganiser())
    const rows = JSON.stringify(await prisma.claudeConnection.findMany())
    expect(rows).not.toContain(access)
    expect(rows).not.toContain(refresh)
  })

  it('holds the Opportunities permissions alone, even for a global admin, and fewer if asked', async () => {
    const admin = await createAdmin()
    const all = await connect(admin, { scope: 'opportunities:read bug_reports:read' })
    const tools = (await (await callMcp(all.access_token)).json()).result.tools
    expect(tools.map((t: { name: string }) => t.name)).toEqual([
      'list_opportunities',
      'get_opportunity',
      'list_opportunity_work',
      'list_country_profiles',
    ])
    await expect(
      clientAs(admin).claude.approve(ask(pkce().challenge, { scope: 'bug_reports:read' })),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  })

  it('is for those who run Opportunities, and leads to nothing when declined', async () => {
    const input = ask(pkce().challenge)
    const lead = await createChapterLead(await chapterFor('Ireland'))
    for (const person of [await createVolunteer(), lead]) {
      await expect(clientAs(person).claude.approve(input)).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
      await expect(clientAs(person).claude.connections()).rejects.toMatchObject({
        code: 'FORBIDDEN',
      })
    }
    await expect(anon().claude.approve(input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
    expect(await anon().claude.signInRequest(input)).toMatchObject({
      permissions: [
        'List and read opportunities, and what to look for in each country',
        expect.any(String),
      ],
      returnsTo: 'claude.ai',
    })
    const { redirectTo } = await anon().claude.decline(input)
    expect(redirectTo).toBe(`${CLAUDE_CALLBACK}?error=access_denied&state=claude-state`)
  })
})

describe('what is refused', () => {
  it('is any app but Claude, any other callback, and a request without its proof', async () => {
    const organiser = clientAs(await createOrganiser())
    const good = ask(pkce().challenge)
    for (const bad of [
      { client_id: 'https://evil.example/client' },
      { redirect_uri: 'https://evil.example/callback' },
      { redirect_uri: `${CLAUDE_CALLBACK}/../evil` },
      { redirect_uri: 'http://localhost/callback' },
      { response_type: 'token' },
      { code_challenge_method: 'plain' },
      { code_challenge: 'short' },
      { resource: 'https://other.example/mcp' },
    ]) {
      for (const attempt of [organiser.claude.approve, organiser.claude.decline]) {
        await expect(attempt({ ...good, ...bad })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
      }
    }
    expect(await prisma.claudeConnection.count({ where: { familyHash: null } })).toBe(0)
  })

  it('is a code with the wrong proof, client, callback or address, or too late', async () => {
    const organiser = await createOrganiser()
    const approval = await approve(organiser)
    const form = {
      grant_type: 'authorization_code',
      code: approval.code,
      code_verifier: approval.verifier,
      redirect_uri: CLAUDE_CALLBACK,
    }
    const error = async (change: Record<string, string>) =>
      (await post({ ...form, ...change })).body.error
    expect(await error({ code_verifier: pkce().verifier })).toBe('invalid_grant')
    expect(await error({ code: 'made-up' })).toBe('invalid_grant')
    expect(await error({ redirect_uri: 'https://evil.example' })).toBe('invalid_grant')
    expect(await error({ client_id: 'https://evil.example' })).toBe('invalid_client')
    expect(await error({ resource: 'https://other.example' })).toBe('invalid_target')
    expect(await error({ code: '' })).toBe('invalid_request')
    expect(await error({ grant_type: 'refresh_token' })).toBe('invalid_request')
    expect(await error({ grant_type: 'password' })).toBe('unsupported_grant_type')
    expect(await error({ code: 'x'.repeat(11_000) })).toBe('invalid_request')
    vi.useFakeTimers({ toFake: ['Date'] })
    later(2 * 60_000)
    expect(await error({})).toBe('invalid_grant')
  })

  it('is a body too big to be a request, without reading it all', async () => {
    let sent = 0
    const endless = new ReadableStream({
      pull(controller) {
        sent += 1000
        controller.enqueue(new TextEncoder().encode('x'.repeat(1000)))
      },
    })
    const response = await token(
      new Request(`${APP}/api/oauth/token`, {
        method: 'POST',
        body: endless,
        duplex: 'half',
      } as RequestInit),
    )
    expect(response.status).toBe(400)
    expect(sent).toBeLessThan(20_000)
  })

  it('is too many tries', async () => {
    rateLimit.denyNext(1000)
    expect((await post({ grant_type: 'refresh_token' })).status).toBe(429)
  })
})

describe('staying connected', () => {
  it('renews an access token that has run out, and spends the old ones', async () => {
    const first = await connect(await createOrganiser())
    vi.useFakeTimers({ toFake: ['Date'] })
    later(61 * 60_000)
    expect(await status(first.access_token)).toBe(401)
    const { body: second } = await renew(first.refresh_token)
    expect(await status(second.access_token)).toBe(200)
    expect(await status(first.access_token)).toBe(401)
    later(91 * 24 * 60 * 60_000)
    expect((await renew(second.refresh_token)).body.error).toBe('invalid_grant')
  })

  it('is cut off when a code or a renewal is used twice', async () => {
    const approval = await approve(await createOrganiser())
    const { body } = await redeem(approval)
    expect((await redeem(approval)).body.error).toBe('invalid_grant')
    expect(await status(body.access_token)).toBe(401)

    const first = await connect(await createOrganiser())
    const { body: second } = await renew(first.refresh_token)
    vi.useFakeTimers({ toFake: ['Date'] })
    later(61_000)
    expect((await renew(first.refresh_token)).body.error).toBe('invalid_grant')
    expect(await status(second.access_token)).toBe(401)
    expect((await renew(second.refresh_token)).body.error).toBe('invalid_grant')
  })

  it('gives two renewals at once, or one asked for again, the same answer', async () => {
    const first = await connect(await createOrganiser())
    const answers = await Promise.all([renew(first.refresh_token), renew(first.refresh_token)])
    const [one, two] = answers.map((a) => a.body)
    expect(two.refresh_token).toBe(one.refresh_token)
    expect(two.access_token).toBe(one.access_token)
    expect(await status(one.access_token)).toBe(200)
    // Whichever answer Claude kept, it goes on from there.
    vi.useFakeTimers({ toFake: ['Date'] })
    later(30_000)
    const again = await renew(first.refresh_token)
    expect(again.body.refresh_token).toBe(one.refresh_token)
    expect(again.body.expires_in).toBeLessThanOrEqual(3570)
    later(60 * 60_000)
    expect((await renew(one.refresh_token)).status).toBe(200)
  })

  /** Whether the connection someone copied is over for everyone who holds any part of it. */
  const isOver = async (...held: { access_token: string; refresh_token: string }[]) => {
    for (const { access_token: access, refresh_token: refresh } of held) {
      expect(await status(access)).toBe(401)
      expect((await renew(refresh)).body.error).toBe('invalid_grant')
    }
  }

  it('is cut off when a copy renews twice before Claude does', async () => {
    const claude = await connect(await createOrganiser())
    const { body: copy1 } = await renew(claude.refresh_token)
    const { body: copy2 } = await renew(copy1.refresh_token)
    expect((await renew(claude.refresh_token)).body.error).toBe('invalid_grant')
    await isOver(copy2, copy1, claude)
  })

  it('is cut off when a copy is used just after Claude renews, at the next renewal', async () => {
    const stolen = await connect(await createOrganiser())
    const { body: claude } = await renew(stolen.refresh_token)
    const { body: copy } = await renew(stolen.refresh_token)
    vi.useFakeTimers({ toFake: ['Date'] })
    later(59 * 60_000)
    const { body: next } = await renew(claude.refresh_token)
    later(61_000)
    expect((await renew(copy.refresh_token)).body.error).toBe('invalid_grant')
    await isOver(next, copy)
  })

  it('allows a renewal to be asked for again for one minute, however often it is', async () => {
    const first = await connect(await createOrganiser())
    await renew(first.refresh_token)
    vi.useFakeTimers({ toFake: ['Date'] })
    later(40_000)
    expect((await renew(first.refresh_token)).status).toBe(200)
    later(40_000)
    expect((await renew(first.refresh_token)).body.error).toBe('invalid_grant')
  })

  it('is cut off by its very first renewal token, however many came since', async () => {
    const first = await connect(await createOrganiser())
    let latest = first
    for (let n = 0; n < 5; n++) latest = (await renew(latest.refresh_token)).body
    expect((await renew(first.refresh_token)).body.error).toBe('invalid_grant')
    await isOver(latest)
  })

  it('gives one set of tokens for a code sent twice at once', async () => {
    const approval = await approve(await createOrganiser())
    const results = await Promise.all([redeem(approval), redeem(approval)])
    expect(results.map((r) => r.status).sort()).toEqual([200, 400])
  })
})

describe('a year on', () => {
  const DAY = 24 * 60 * 60_000
  const notices = async (volunteerId: number) =>
    (await prisma.notification.findMany({ where: { volunteerId }, orderBy: { id: 'asc' } })).map(
      (n) => n.title,
    )
  /** Renews as Claude would if it is used every month, then runs the daily job. */
  async function pass(days: number, held: { refresh_token: string }) {
    let token = held.refresh_token
    for (let left = days; left > 0; left -= 30) {
      later(Math.min(left, 30) * DAY)
      const { body } = await renew(token)
      token = body.refresh_token ?? token
    }
    await runEmailHousekeepingJob(new Date())
    return { refresh_token: token }
  }

  it('ends, after two warnings in the Inbox and by email', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const organiser = await createOrganiser()
    let held = await pass(330, await connect(organiser))
    expect(await notices(organiser.id)).toEqual([])
    held = await pass(7, held)
    await runEmailHousekeepingJob(new Date())
    expect(await notices(organiser.id)).toEqual(['Claude will be disconnected in 28 days'])
    await vi.waitFor(() =>
      expect(emails.lastTo(organiser.email!)).toMatchObject({
        subject: 'Claude will be disconnected in 28 days',
        html: expect.stringContaining('/opportunities/connect-claude'),
      }),
    )
    held = await pass(22, held)
    held = await pass(5, held)
    expect(await notices(organiser.id)).toEqual([
      'Claude will be disconnected in 28 days',
      'Claude will be disconnected in 6 days',
    ])
    later(2 * DAY)
    expect((await renew(held.refresh_token)).body.error).toBe('invalid_grant')
    await runEmailHousekeepingJob(new Date())
    expect((await notices(organiser.id)).at(-1)).toBe('Claude is disconnected from Action Hub')
    await vi.waitFor(() =>
      expect(emails.lastTo(organiser.email!)?.subject).toBe(
        'Claude is disconnected from Action Hub',
      ),
    )
    expect(await prisma.claudeConnection.count({ where: { volunteerId: organiser.id } })).toBe(0)
  })

  it('stops an access token the moment it is over', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const organiser = await createOrganiser()
    const held = await pass(364, await connect(organiser))
    later(DAY - 60_000)
    const { body } = await renew(held.refresh_token)
    expect(await status(body.access_token)).toBe(200)
    later(2 * 60_000)
    expect(await status(body.access_token)).toBe(401)
  })

  it('can be put off for another year, with nothing to do in Claude', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const organiser = await createOrganiser()
    let held = await pass(350, await connect(organiser))
    const mine = clientAs(organiser).claude
    const [{ id, endsSoon }] = (await mine.connections()).connections
    expect(endsSoon).toBe(true)
    await expect(clientAs(await createOrganiser()).claude.keep({ id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await mine.keep({ id })
    expect((await mine.connections()).connections[0].endsSoon).toBe(false)
    expect(await notices(organiser.id)).toEqual([])
    held = await pass(330, held)
    expect((await renew(held.refresh_token)).status).toBe(200)
    await pass(10, held)
  })

  it('is told of when a copy, or lying idle, ends it instead', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const [copied, idle] = [await createOrganiser(), await createOrganiser()]
    const first = await connect(copied)
    const { body } = await renew(first.refresh_token)
    await renew(body.refresh_token)
    await renew(first.refresh_token)
    expect(await notices(copied.id)).toEqual(['Claude is disconnected from Action Hub'])
    const [{ body: why }] = await prisma.notification.findMany({
      where: { volunteerId: copied.id },
    })
    expect(why).toMatch(/used twice/)

    await connect(idle)
    later(91 * DAY)
    await runEmailHousekeepingJob(new Date())
    expect(await notices(idle.id)).toEqual(['Claude is disconnected from Action Hub'])
  })
})

describe('telling someone their scans will stop', () => {
  const notices = (volunteerId: number) =>
    prisma.notification.findMany({
      where: { volunteerId, type: 'claude_connection' },
      orderBy: { id: 'asc' },
      select: { title: true, body: true, link: true },
    })
  const ENDED = 'Claude is disconnected from Action Hub'

  it('happens when a password, signing out or losing the role ends it', async () => {
    const admin = clientAs(await createAdmin())
    const uk = await chapterFor('UK')
    const ways: Record<string, (person: Volunteer) => Promise<unknown>> = {
      'changing a password': (p) =>
        clientAs(p).auth.changePassword({
          currentPassword: TEST_PASSWORD,
          newPassword: 'a-new-long-password',
        }),
      'signing out other devices': (p) => clientAs(p).auth.logoutOtherSessions(),
      'losing the role': (p) => admin.admin.organisers.remove({ volunteerId: p.id }),
      'being signed out': (p) => admin.admin.volunteers.signOutEverywhere({ volunteerId: p.id }),
      'resetting a password': async (p) => {
        await prisma.passwordResetToken.create({
          data: {
            volunteerId: p.id,
            token: `reset-${p.id}`,
            expiresAt: new Date(Date.now() + 60_000),
          },
        })
        await anon().auth.resetPassword({
          token: `reset-${p.id}`,
          newPassword: 'a-new-long-password',
        })
      },
    }
    for (const [how, end] of Object.entries(ways)) {
      const person = await createOrganiser(uk)
      const { access_token: access } = await connect(person)
      await end(person)
      expect(await status(access), how).toBe(401)
      expect(
        (await notices(person.id)).map((n) => n.title),
        how,
      ).toEqual([ENDED])
      // With nothing connected there is nothing to say.
      const without = await createOrganiser(uk)
      await end(without)
      expect(await notices(without.id), how).toEqual([])
    }
  })

  it('names the one that ends, and says what is known of the other', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const organiser = await createOrganiser()
    const old = await connect(organiser)
    await prisma.claudeConnection.updateMany({
      where: { volunteerId: organiser.id },
      data: { approvedUntil: new Date(Date.now() + 20 * 864e5) },
    })
    await connect(organiser)
    await runEmailHousekeepingJob(new Date())
    later(21 * 864e5)
    await runEmailHousekeepingJob(new Date())
    expect(await status(old.access_token)).toBe(401)
    const [ended] = await notices(organiser.id)
    expect(ended.title).toBe('One of your Claude connections has ended')
    expect(ended.body).toMatch(/You have another connection, allowed on .* and not used yet/)
    expect(ended.body).toMatch(/If your scheduled tasks used this one, connect Claude again/)
    expect(ended.body).not.toMatch(/scheduled tasks can't/)

    const two = await createOrganiser()
    await connect(two)
    await prisma.claudeConnection.updateMany({
      where: { volunteerId: two.id },
      data: { approvedUntil: new Date(Date.now() + 20 * 864e5) },
    })
    await connect(two)
    await runEmailHousekeepingJob(new Date())
    expect((await notices(two.id)).map((n) => n.title)).toEqual([
      'One of your Claude connections ends in 20 days',
    ])
    expect((await notices(two.id))[0].body).toMatch(
      /You have another connection, allowed on .* If your scheduled tasks use this one, keep it/,
    )
  })

  it('does not call an older, unused connection working when the newer one ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const organiser = await createOrganiser()
    const old = await connect(organiser)
    expect(await status(old.access_token)).toBe(200)
    const where = { volunteerId: organiser.id }
    await vi.waitFor(async () =>
      expect((await prisma.claudeConnection.findFirstOrThrow({ where })).lastUsedAt).not.toBeNull(),
    )
    const day = formatDate(new Date())
    later(10 * 864e5)
    // Claude loses the answer to a renewal, and tries again after the minute.
    const newer = await connect(organiser)
    await renew(newer.refresh_token)
    later(2 * 60_000)
    expect((await renew(newer.refresh_token)).body.error).toBe('invalid_grant')
    const [ended] = await notices(organiser.id)
    expect(ended.body).toContain(`allowed on ${day} and last used on ${day}`)
    expect(ended.body).toMatch(/If your scheduled tasks used this one, connect Claude again/)
    expect(ended.body).not.toMatch(/still working/)
  })

  it('does not ask someone who lost the role to connect again', async () => {
    const organiser = await createOrganiser()
    await connect(organiser)
    await clientAs(await createAdmin()).admin.organisers.remove({ volunteerId: organiser.id })
    const [ended] = await notices(organiser.id)
    expect(ended.body).not.toMatch(/connect it again|connect Claude again/)
    expect(ended.link).toBeNull()
  })

  it('happens once however many jobs run at once, and not for what has changed since', async () => {
    const organiser = await createOrganiser()
    await connect(organiser)
    const soon = { approvedUntil: new Date(Date.now() + 20 * 864e5) }
    const where = { volunteerId: organiser.id }
    await prisma.claudeConnection.updateMany({ where, data: soon })
    const now = new Date()
    await Promise.all([warnOfEndings(now), warnOfEndings(now), warnOfEndings(now)])
    expect(await notices(organiser.id)).toHaveLength(1)

    // Kept, or disconnected, after the job had read it.
    const read = await prisma.claudeConnection.findFirstOrThrow({ where })
    const stale = { ...read, endWarnings: 0 }
    await clientAs(organiser).claude.keep({ id: read.id })
    expect(await warnOwner(stale, now)).toBe(false)
    expect((await prisma.claudeConnection.findFirstOrThrow({ where })).endWarnings).toBe(0)
    await clientAs(organiser).claude.disconnect({ id: read.id })
    expect(await warnOwner(stale, now)).toBe(false)
    expect(await dropDead(stale, now)).toBe(false)
    expect(await notices(organiser.id)).toEqual([])
  })

  it('leaves no old warning behind once it is disconnected or has ended', async () => {
    const [chose, ran] = [await createOrganiser(), await createOrganiser()]
    for (const person of [chose, ran]) {
      await connect(person)
      await prisma.claudeConnection.updateMany({
        where: { volunteerId: person.id },
        data: { approvedUntil: new Date(Date.now() + 5 * 864e5) },
      })
    }
    await runEmailHousekeepingJob(new Date())
    expect(await notices(chose.id)).toHaveLength(1)
    const [{ id }] = (await clientAs(chose).claude.connections()).connections
    await clientAs(chose).claude.disconnect({ id })
    expect(await notices(chose.id)).toEqual([])
    await runEmailHousekeepingJob(new Date(Date.now() + 6 * 864e5))
    expect((await notices(ran.id)).map((n) => n.title)).toEqual([ENDED])
  })
})

describe('ending a connection', () => {
  const connected = async (person: Volunteer) => (await connect(person)).access_token

  it('is each person’s to do, for their own', async () => {
    const organiser = await createOrganiser()
    const access = await connected(organiser)
    const [{ id }] = (await clientAs(organiser).claude.connections()).connections
    await expect(clientAs(await createOrganiser()).claude.disconnect({ id })).rejects.toMatchObject(
      { code: 'NOT_FOUND' },
    )
    await clientAs(organiser).claude.disconnect({ id })
    expect(await status(access)).toBe(401)
  })

  it('happens at once when the role goes, the account is suspended or signed out', async () => {
    const admin = clientAs(await createAdmin())
    const removed = await createOrganiser()
    const access = await connected(removed)
    await admin.admin.organisers.remove({ volunteerId: removed.id })
    expect(await status(access)).toBe(401)

    for (const data of [{ suspendedAt: new Date() }, { deletedAt: new Date() }]) {
      const person = await createOrganiser()
      const theirs = await connected(person)
      await prisma.volunteer.update({ where: { id: person.id }, data })
      expect(await status(theirs)).toBe(401)
    }

    const unconfirmed = await createOrganiser()
    const waiting = await connected(unconfirmed)
    await prisma.volunteer.update({
      where: { id: unconfirmed.id },
      data: { emailConfirmed: false },
    })
    expect(await status(waiting)).toBe(403)

    const uk = await chapterFor('UK')
    const signedOut = await createOrganiser(uk)
    const last = await connected(signedOut)
    await admin.admin.volunteers.signOutEverywhere({ volunteerId: signedOut.id })
    expect(await status(last)).toBe(401)
  })
})
