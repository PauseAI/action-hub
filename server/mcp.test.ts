import { describe, it, expect, afterEach } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { prisma } from '@/lib/prisma'
import { createApiToken } from '@/lib/api-tokens'
import type { ApiTokenScope } from '@/lib/api-token-scopes'
import { createSession } from '@/lib/auth'
import {
  chapterFor,
  createAdmin,
  createOpportunity,
  createOrganiser,
  createVolunteer,
} from '@/test/factories'
import { POST } from '@/app/api/mcp/route'
import { MAX_REQUEST_BODY_BYTES, MAX_TOOL_INPUT_ELEMENTS } from './mcp'

const MCP_URL = 'http://localhost/api/mcp'
const ALL_SCOPES: ApiTokenScope[] = [
  'bug_reports:read',
  'bug_reports:write',
  'opportunities:read',
  'opportunities:write',
]

// Next answers 405 for a method the route does not export, which tells the client there is
// no event stream to open.
const routeFetch = (input: string | URL | Request, init?: RequestInit) => {
  const request = new Request(input, init)
  return request.method === 'POST'
    ? POST(request)
    : Promise.resolve(new Response(null, { status: 405 }))
}

const clients: Client[] = []
afterEach(async () => {
  await Promise.all(clients.splice(0).map((c) => c.close()))
})

async function connect(token: string) {
  const client = new Client({ name: 'test', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(MCP_URL), {
      fetch: routeFetch,
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    }),
  )
  clients.push(client)
  return client
}

async function tokenFor(owner: { id: number }, scopes = ALL_SCOPES, expiresAt: Date | null = null) {
  return (await createApiToken(owner.id, { name: 'Agent', scopes, expiresAt })).token
}

const post = (
  authorization?: string,
  body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
) =>
  POST(
    new Request(MCP_URL, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(authorization ? { authorization } : {}),
      },
      body,
    }),
  )

/** The JSON a tool returned, after the note marking it as user-written. */
function payload(result: Awaited<ReturnType<Client['callTool']>>) {
  const [first] = result.content as { type: 'text'; text: string }[]
  expect(first.text).toMatch(/^Titles, descriptions and comments below were written by/)
  return JSON.parse(first.text.slice(first.text.indexOf('\n\n') + 2))
}

const message = (result: Awaited<ReturnType<Client['callTool']>>) =>
  (result.content as { text: string }[])[0].text

async function createReport(
  overrides: Partial<Parameters<typeof prisma.bugReport.create>[0]['data']> = {},
) {
  return prisma.bugReport.create({
    data: { title: 'Save button broken', description: 'Clicking save does nothing', ...overrides },
  })
}

describe('MCP endpoint', () => {
  it('turns away a request without a live API token', async () => {
    const admin = await createAdmin()
    const missing = await post()
    expect(missing.status).toBe(401)
    expect(missing.headers.get('www-authenticate')).toMatch(/^Bearer resource_metadata=/)

    expect((await post(`Bearer ${await createSession(admin.id)}`)).status).toBe(401)
    expect((await post('Bearer cat_unknown')).status).toBe(401)

    const expired = await tokenFor(admin, ALL_SCOPES, new Date(Date.now() - 1000))
    expect((await post(`Bearer ${expired}`)).status).toBe(401)

    const gone = await createAdmin()
    const goneToken = await tokenFor(gone)
    await prisma.volunteer.update({ where: { id: gone.id }, data: { deletedAt: new Date() } })
    expect((await post(`Bearer ${goneToken}`)).status).toBe(401)
  })

  it('accepts only a global admin’s token', async () => {
    const volunteer = await createVolunteer()
    const refused = await post(`Bearer ${await tokenFor(volunteer)}`)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toEqual({
      error: "This token's owner no longer has the permissions it was given",
    })

    // A flag the ADMIN_EMAILS list no longer backs grants nothing.
    const former = await createVolunteer({ isAdmin: true })
    expect((await post(`Bearer ${await tokenFor(former)}`)).status).toBe(403)
  })

  it('offers only the tools the token’s scopes grant, and records its use', async () => {
    const admin = await createAdmin()
    const { id, token } = await createApiToken(admin.id, {
      name: 'Reader',
      scopes: ['bug_reports:read'],
      expiresAt: null,
    })
    const reader = await connect(token)
    expect((await reader.listTools()).tools.map((t) => t.name)).toEqual([
      'list_bug_reports',
      'get_bug_report',
    ])
    await expect(prisma.apiToken.findUniqueOrThrow({ where: { id } })).resolves.toMatchObject({
      lastUsedAt: expect.any(Date),
    })

    const writer = await connect(await tokenFor(admin, ['bug_reports:write']))
    expect((await writer.listTools()).tools.map((t) => t.name)).toEqual([
      'comment_on_bug_report',
      'update_bug_report',
    ])
  })

  it('lists and reads bug reports, marking their text as user-written', async () => {
    const admin = await createAdmin()
    const reporter = await createVolunteer({ name: 'Rita Reporter' })
    const open = await createReport({ reporterId: reporter.id, severity: 'high' })
    const resolved = await createReport({ title: 'Typo on home', status: 'resolved' })
    const commenter = await createVolunteer({ name: 'Cal Commenter' })
    await prisma.bugReportComment.create({
      data: { bugReportId: open.id, authorId: commenter.id, content: 'Still happening' },
    })
    await prisma.bugReportComment.create({
      data: {
        bugReportId: open.id,
        authorId: commenter.id,
        content: 'Never shown',
        deletedAt: new Date(),
      },
    })
    const client = await connect(await tokenFor(admin))

    const all = payload(await client.callTool({ name: 'list_bug_reports', arguments: {} }))
    expect(all.map((r: { id: number }) => r.id)).toEqual(
      expect.arrayContaining([open.id, resolved.id]),
    )
    const onlyOpen = payload(
      await client.callTool({ name: 'list_bug_reports', arguments: { status: 'open' } }),
    )
    expect(onlyOpen.find((r: { id: number }) => r.id === open.id)).toEqual({
      id: open.id,
      title: 'Save button broken',
      status: 'open',
      category: 'bug',
      severity: 'high',
      reporterName: 'Rita Reporter',
      assigneeName: null,
      createdAt: open.createdAt?.toISOString(),
    })
    expect(onlyOpen.some((r: { id: number }) => r.id === resolved.id)).toBe(false)

    const full = payload(
      await client.callTool({ name: 'get_bug_report', arguments: { id: open.id } }),
    )
    expect(full).toMatchObject({
      id: open.id,
      description: 'Clicking save does nothing',
      reporterName: 'Rita Reporter',
      comments: [{ authorName: 'Cal Commenter', content: 'Still happening' }],
    })
  })

  it('reports a refusal from the app as a tool error', async () => {
    const admin = await createAdmin()
    const client = await connect(await tokenFor(admin))
    const result = await client.callTool({ name: 'get_bug_report', arguments: { id: 999999 } })
    expect(result.isError).toBe(true)
    expect(message(result)).toBe('Bug report not found')
  })

  it('refuses tool arguments with more elements than any tool needs', async () => {
    const admin = await createAdmin()
    const client = await connect(await tokenFor(admin))
    const result = await client.callTool({
      name: 'get_bug_report',
      arguments: { id: 1, padding: Array(MAX_TOOL_INPUT_ELEMENTS).fill(0) },
    })
    expect(result.isError).toBe(true)
    expect(message(result)).toContain(
      `more than the maximum of ${MAX_TOOL_INPUT_ELEMENTS} elements`,
    )
  })

  it('refuses a request body over the size limit before parsing it', async () => {
    const admin = await createAdmin()
    const token = await tokenFor(admin)
    const body = JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/list',
      params: { padding: 'x'.repeat(MAX_REQUEST_BODY_BYTES) },
    })
    expect((await post(`Bearer ${token}`, body)).status).toBe(413)
  })

  it('comments and resolves as the token’s owner, notifying the reporter', async () => {
    const admin = await createAdmin({ name: 'Ada Admin' })
    const reporter = await createVolunteer()
    const report = await createReport({ reporterId: reporter.id })
    const client = await connect(await tokenFor(admin))

    const commented = await client.callTool({
      name: 'comment_on_bug_report',
      arguments: { id: report.id, content: 'Fixed in the next release' },
    })
    expect(message(commented)).toBe('Comment added')
    expect(
      await prisma.bugReportComment.findFirstOrThrow({ where: { bugReportId: report.id } }),
    ).toMatchObject({ authorId: admin.id, content: 'Fixed in the next release' })
    expect(
      await prisma.notification.findFirstOrThrow({
        where: { volunteerId: reporter.id, type: 'bug_report_comment_reply' },
      }),
    ).toMatchObject({ link: `/bugs/${report.id}` })

    const updated = await client.callTool({
      name: 'update_bug_report',
      arguments: { id: report.id, status: 'resolved', resolutionNotes: 'Shipped in #400' },
    })
    expect(message(updated)).toBe('Bug report updated')
    expect(await prisma.bugReport.findUniqueOrThrow({ where: { id: report.id } })).toMatchObject({
      status: 'resolved',
      resolutionNotes: 'Shipped in #400',
      resolvedById: admin.id,
      resolvedAt: expect.any(Date),
    })
  })
})

describe('opportunities', () => {
  const found = {
    externalRef: 'scan-1',
    title: 'National AI strategy consultation',
    summary: 'The ministry is asking for views.',
    guide: '# Steps',
    type: 'CONSULTATION',
    importance: 'HIGH',
    level: 'COUNTRY',
    countries: ['United Kingdom'],
  }
  const read = (result: Awaited<ReturnType<Client['callTool']>>) => {
    expect(message(result)).toMatch(/^Everything below was written by scans and Action Hub users/)
    return JSON.parse(message(result).slice(message(result).indexOf('\n\n') + 2))
  }

  it('are reached only with their own scopes', async () => {
    const admin = await createAdmin()
    const tools = async (scope: ApiTokenScope) =>
      (await (await connect(await tokenFor(admin, [scope]))).listTools()).tools.map((t) => t.name)
    expect(await tools('opportunities:read')).toEqual([
      'list_opportunities',
      'get_opportunity',
      'list_opportunity_work',
      'list_country_profiles',
    ])
    expect(await tools('opportunities:write')).toEqual(['record_answer', 'save_opportunity'])
  })

  it('are all an organiser’s token reaches, until they stop being one', async () => {
    const organiser = await createOrganiser()
    // Scopes beyond their role, as a token made while they were a global admin would hold.
    const token = await tokenFor(organiser)
    const tools = (await (await connect(token)).listTools()).tools.map((t) => t.name)
    expect(tools).toContain('save_opportunity')
    expect(tools.filter((name) => name.includes('bug'))).toEqual([])
    await prisma.globalRole.deleteMany({ where: { volunteerId: organiser.id } })
    expect((await post(`Bearer ${token}`)).status).toBe(403)
  })

  it('that need work are listed by what is wrong', async () => {
    await prisma.opportunity.deleteMany()
    const day = (n: number) => new Date(new Date(Date.now() + n * 864e5).toISOString().slice(0, 10))
    const make = (title: string, overrides: object) => createOpportunity({ title, ...overrides })
    await make('No guide', { actionDeadline: day(5) })
    await make('Needs none', { actionDeadline: day(5), noGuideNeeded: true })
    await make('No date', {})
    await make('Missed', { actionDeadline: day(-3), eventStart: day(20) })
    const met = await make('Met', { actionDeadline: day(-3), eventStart: day(20) })
    await make('Suggested', { confirmedAt: null })
    await make('Written up', { eventStart: day(-3), outcomeNote: 'They replied' })
    await make('Silent', { eventStart: day(-3) })
    const answered = await make('Answered', { eventStart: day(-3) })
    await prisma.opportunityResponse.createMany({
      data: [answered, met].map((o) => ({ opportunityId: o.id, status: 'DONE' as const })),
    })
    const agent = await connect(await tokenFor(await createAdmin()))
    const work = read(await agent.callTool({ name: 'list_opportunity_work', arguments: {} }))
    const titles = Object.fromEntries(
      Object.entries(work as Record<string, { title: string }[]>).map(([kind, found]) => [
        kind,
        found.map((o) => o.title),
      ]),
    )
    expect(titles).toEqual({
      guidesDue: ['No guide'],
      noDate: ['No date'],
      missedDeadlines: ['Missed'],
      suggestions: ['Suggested'],
      finishedUnanswered: ['Silent'],
    })
  })

  it('are looked for as each country’s profile says', async () => {
    const { code } = await prisma.country.findFirstOrThrow({ where: { name: 'Ireland' } })
    await prisma.countryProfile.create({
      data: { countryCode: code, searchLanguages: 'English, Irish', accessPoints: ['EU'] },
    })
    const agent = await connect(await tokenFor(await createAdmin()))
    const profiles = read(await agent.callTool({ name: 'list_country_profiles', arguments: {} }))
    expect(profiles).toEqual([
      {
        country: 'Ireland',
        region: 'EUROPE',
        searchLanguages: 'English, Irish',
        skip: null,
        accessPoints: ['EU'],
        targets: null,
        priorities: null,
      },
    ])
  })

  it('take an answer for a chapter that has given none, and never change one', async () => {
    const ireland = await chapterFor('Ireland')
    const { id: opportunityId } = await createOpportunity()
    const agent = await connect(await tokenFor(await createAdmin()))
    const record = (chapter: string, extra: object = {}) =>
      agent.callTool({
        name: 'record_answer',
        arguments: { opportunityId, chapter, status: 'DOING', ...extra },
      })
    expect(
      message(await record('Ireland', { note: 'By email', link: 'https://example.org/sent' })),
    ).toBe('Answer recorded')
    expect(message(await record('PauseAI Global'))).toBe('Answer recorded')
    expect(message(await record('Ireland', { status: 'DONE' }))).toContain('already answered')
    await prisma.opportunityResponse.create({
      data: { opportunityId, nationalChapterId: ireland.id, status: 'WITHDRAWN' },
    })
    expect(message(await record('Ireland'))).toContain('already answered')
    for (const nowhere of ['Japan', 'Atlantis']) {
      expect(message(await record(nowhere))).toContain(`There is no chapter for ${nowhere}`)
    }
    expect((await record('Ireland', { status: 'WITHDRAWN' })).isError).toBe(true)
    // What Ireland's lead could not open, nobody answers in their name.
    for (const hidden of [
      { type: 'MEDIA', level: 'GLOBAL', allChapters: false } as const,
      { confirmedAt: null },
    ]) {
      const { id } = await createOpportunity(hidden)
      const refused = await record('Ireland', { opportunityId: id })
      expect(message(refused)).toContain('Chapters cannot see that one')
      expect(message(await record('PauseAI Global', { opportunityId: id }))).toBe('Answer recorded')
    }
    expect(
      await prisma.opportunityResponse.findMany({
        where: { opportunityId },
        orderBy: { id: 'asc' },
        select: { nationalChapterId: true, status: true, note: true, link: true },
      }),
    ).toEqual([
      {
        nationalChapterId: ireland.id,
        status: 'DOING',
        note: 'By email',
        link: 'https://example.org/sent',
      },
      { nationalChapterId: null, status: 'DOING', note: null, link: null },
      { nationalChapterId: ireland.id, status: 'WITHDRAWN', note: null, link: null },
    ])
  })

  it('are added once, updated, listed by country and read in full', async () => {
    await prisma.opportunity.deleteMany()
    const admin = await createAdmin()
    const agent = await connect(await tokenFor(admin))
    const call = (name: string, args: object = {}) =>
      agent.callTool({ name, arguments: args as Record<string, unknown> })

    const added = await call('save_opportunity', found)
    const { id } = await prisma.opportunity.findUniqueOrThrow({ where: { externalRef: 'scan-1' } })
    expect(message(added)).toBe(`Opportunity ${id} added`)
    expect(message(await call('save_opportunity', found))).toBe(`Opportunity ${id} unchanged`)
    const { updatedAt: basedOn } = read(await call('get_opportunity', { id }))
    expect(message(await call('save_opportunity', { id, basedOn, title: 'Renamed' }))).toBe(
      `Opportunity ${id} updated`,
    )
    const other = await call('save_opportunity', { id, externalRef: 'scan-b' })
    expect(message(other)).toBe(
      `Opportunity ${id} unchanged. It keeps its reference, scan-1: use that or the id next time.`,
    )
    await call('save_opportunity', {
      ...found,
      externalRef: 'scan-2',
      title: 'Over',
      countries: ['France'],
      actionDeadline: '2020-01-01',
    })

    await prisma.opportunityResponse.create({
      data: { opportunityId: id, status: 'DOING', note: 'On it' },
    })
    expect(read(await call('list_opportunities'))).toEqual([
      expect.objectContaining({
        id,
        externalRef: 'scan-1',
        title: 'Renamed',
        hasGuide: true,
        answers: [{ chapter: 'PauseAI Global', status: 'DOING' }],
      }),
    ])
    expect(read(await call('list_opportunities', { country: 'uk' }))).toHaveLength(1)
    expect(read(await call('list_opportunities', { country: 'France' }))).toEqual([])
    expect(read(await call('list_opportunities', { past: true, country: 'France' }))).toHaveLength(
      1,
    )
    expect(read(await call('get_opportunity', { id }))).toMatchObject({
      guide: '# Steps',
      countries: ['United Kingdom'],
      answers: [{ chapter: 'PauseAI Global', status: 'DOING', note: 'On it' }],
    })
  })

  it('for every chapter are listed under each country, and an unknown country is refused', async () => {
    const agent = await connect(await tokenFor(await createAdmin()))
    const everyone = await createOpportunity({ title: 'For everyone' })
    const global = await createOpportunity({ allChapters: false, level: 'GLOBAL' })
    const list = (country: string) =>
      agent.callTool({ name: 'list_opportunities', arguments: { country } })
    const moment = await createOpportunity({ allChapters: false, level: 'GLOBAL', type: 'MEDIA' })
    const ids = read(await list('Ireland')).map((o: { id: number }) => o.id)
    expect(ids).not.toContain(moment.id)
    expect(ids).toEqual(expect.arrayContaining([everyone.id, global.id]))
    const unknown = await list('Great Britain')
    expect(unknown.isError).toBe(true)
    expect(message(unknown)).toContain('Not a country in the list: Great Britain')
  })

  it('may name every country and hold the longest guide in any script', async () => {
    const agent = await connect(await tokenFor(await createAdmin()))
    const countries = (await prisma.country.findMany()).map((c) => c.name)
    const saved = await agent.callTool({
      name: 'save_opportunity',
      arguments: { ...found, externalRef: 'scan-big', countries, guide: '語'.repeat(100_000) },
    })
    expect(message(saved)).toMatch(/added$/)
  })

  it('explain a refusal, so an agent can put it right', async () => {
    const agent = await connect(await tokenFor(await createAdmin()))
    const refused = await agent.callTool({
      name: 'save_opportunity',
      arguments: { ...found, externalRef: 'scan-3', countries: ['Atlantis'] },
    })
    expect(refused.isError).toBe(true)
    expect(message(refused)).toContain('Not a country in the list: Atlantis')

    const misspelled = await agent.callTool({
      name: 'save_opportunity',
      arguments: { ...found, externalRef: 'scan-4', deadline: '2027-02-01' },
    })
    expect(misspelled.isError).toBe(true)
    expect(message(misspelled)).toContain('deadline')
    expect(await prisma.opportunity.count({ where: { externalRef: 'scan-4' } })).toBe(0)
  })
})
