import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  OPPORTUNITIES_OPEN_TO_CHAPTERS,
  setOpportunitiesOpenToChapters,
} from '@/lib/opportunities-launch'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapterDeputy,
  createChapterLead,
  createCoordinator,
  createMember,
  nextSeq,
} from '@/test/factories'
import { outcome } from '@/test/access-matrix'
import { globalAdminEmail } from '@/test/admin-emails'
import { clientAs } from '@/test/rpc'

const forbidden = { code: 'FORBIDDEN' }
const notFound = { code: 'NOT_FOUND' }
const badRequest = { code: 'BAD_REQUEST' }

const inDays = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

type Client = ReturnType<typeof clientAs>
type NewOpportunity = Parameters<Client['admin']['opportunities']['create']>[0]

const consultation: NewOpportunity = {
  title: 'National AI strategy consultation',
  summary: 'The ministry is asking for views on its draft strategy.',
  type: 'CONSULTATION',
  importance: 'HIGH',
  level: 'COUNTRY',
  countries: ['Ireland'],
}

type Chapter = Awaited<ReturnType<typeof chapterFor>>

let ireland: Chapter
let france: Chapter
let admin: Client
let lead: Client
let deputy: Client
let otherLead: Client

beforeAll(async () => {
  ireland = await chapterFor('Ireland')
  france = await chapterFor('France')
  admin = clientAs(await createAdmin())
  lead = clientAs(await createChapterLead(ireland, { name: 'Irish Lead' }))
  deputy = clientAs(await createChapterDeputy(ireland, { name: 'Irish Deputy' }))
  otherLead = clientAs(await createChapterLead(france, { name: 'French Lead' }))
})

const add = async (overrides: Partial<NewOpportunity> = {}) =>
  (await admin.admin.opportunities.create({ ...consultation, ...overrides })).id

beforeEach(() => setOpportunitiesOpenToChapters(true))
afterEach(() => setOpportunitiesOpenToChapters(OPPORTUNITIES_OPEN_TO_CHAPTERS))

describe('before chapters have it', () => {
  it('is open to global admins alone, one who runs a chapter included', async () => {
    setOpportunitiesOpenToChapters(false)
    const opportunityId = await add()
    const answer = { opportunityId, chapterId: ireland.id, basedOn: null, status: 'DOING' } as const
    for (const person of [lead, deputy]) {
      await expect(person.opportunities.list({})).rejects.toMatchObject(forbidden)
      await expect(person.opportunities.getById({ id: opportunityId })).rejects.toMatchObject(
        forbidden,
      )
      await expect(person.opportunities.answerHistory({ opportunityId })).rejects.toMatchObject(
        forbidden,
      )
      await expect(person.opportunities.answer(answer)).rejects.toMatchObject(forbidden)
    }
    const spain = await chapterFor('Spain')
    const runsSpain = clientAs(
      await createChapterLead(spain, { isAdmin: true, email: globalAdminEmail(400) }),
    )
    const id = await add({ countries: ['Spain'] })
    expect((await runsSpain.opportunities.list({}))[0]).toMatchObject({ id, relevance: 'own' })
    await runsSpain.opportunities.answer({ ...answer, chapterId: spain.id })
  })
})

describe('who may use opportunities', () => {
  it('shows them to staff and global admins only', async () => {
    const id = await add()
    for (const staff of [admin, lead, deputy, otherLead]) {
      expect((await staff.opportunities.list({})).map((o) => o.id)).toContain(id)
      expect((await staff.opportunities.getById({ id })).title).toBe(consultation.title)
    }
    for (const person of [await createMember(ireland), await createCoordinator(ireland)]) {
      await expect(clientAs(person).opportunities.list({})).rejects.toMatchObject(forbidden)
      await expect(clientAs(person).opportunities.getById({ id })).rejects.toMatchObject(forbidden)
      await expect(
        clientAs(person).opportunities.answerHistory({ opportunityId: id }),
      ).rejects.toMatchObject(forbidden)
      await expect(
        clientAs(person).opportunities.answer({
          opportunityId: id,
          chapterId: ireland.id,
          basedOn: null,
          status: 'DOING',
        }),
      ).rejects.toMatchObject(forbidden)
    }
    await expect(clientAs(null).opportunities.list({})).rejects.toMatchObject({
      code: 'UNAUTHORIZED',
    })
  })

  it('lets only global admins add and edit them', async () => {
    const id = await add()
    await expect(lead.admin.opportunities.create(consultation)).rejects.toMatchObject(forbidden)
    const file = JSON.stringify({ version: 2, opportunities: [] })
    await expect(lead.admin.opportunities.previewImport({ file })).rejects.toMatchObject(forbidden)
    await expect(lead.admin.opportunities.runImport({ file })).rejects.toMatchObject(forbidden)
    await expect(lead.admin.opportunities.update({ id, title: 'Mine' })).rejects.toMatchObject(
      forbidden,
    )
  })

  it('lets staff answer for their own chapter, and global admins for any and for Global', async () => {
    const opportunityId = await add()
    const status = 'DOING' as const
    const answers = (client: Client, chapterId: number | null) =>
      client.opportunities.answer({ opportunityId, chapterId, basedOn: null, status })

    for (const chapterId of [france.id, null]) {
      await expect(answers(lead, chapterId)).rejects.toMatchObject(forbidden)
    }
    await answers(lead, ireland.id)
    await answers(deputy, ireland.id)
    await answers(admin, france.id)
    await answers(admin, null)
    const { responses } = await otherLead.opportunities.getById({ id: opportunityId })
    expect(responses.map((r) => r.chapterName)).toEqual(['PauseAI Global', 'France', 'Ireland'])
  })
})

describe('listing', () => {
  it("shows a new chapter its country's opportunities straight away", async () => {
    const id = await add({ countries: ['Kosovo'] })
    const newLead = clientAs(await createChapterLead(await chapterFor('Kosovo')))
    expect((await newLead.opportunities.list({}))[0]).toMatchObject({ id, relevance: 'own' })
  })

  it("leads with the caller's country, then all chapters, then the rest, each by label", async () => {
    const elsewhere = await add({ countries: ['France'], actionDeadline: inDays(1) })
    const everyone = await add({ countries: [], allChapters: true, actionDeadline: inDays(2) })
    const medium = { importance: 'MEDIUM' } as const
    const urgent = await add({ ...medium, actionDeadline: inDays(5), guide: '1. Write in' })
    const undated = await add()
    const far = await add({ eventStart: inDays(90) })
    const both = await add({ actionDeadline: inDays(9) })
    const neither = await add({ ...medium, actionDeadline: inDays(60) })
    const made = [elsewhere, everyone, urgent, undated, far, both, neither]
    const order = async (client: Client) =>
      (await client.opportunities.list({})).filter((o) => made.includes(o.id)).map((o) => o.id)

    const irish = [both, far, undated, urgent, neither]
    expect(await order(lead)).toEqual([...irish, everyone, elsewhere])
    expect(await order(otherLead)).toEqual([elsewhere, everyone, ...irish])
    expect(await order(admin)).toEqual([elsewhere, everyone, ...irish])
    const listed = await lead.opportunities.list({})
    const find = (id: number) => listed.find((o) => o.id === id)
    expect(find(both)).toMatchObject({
      relevance: 'own',
      countries: [{ code: 'Ireland', name: 'Ireland' }],
      keyDate: inDays(9),
      label: 1,
      urgent: true,
      isNew: true,
      hasGuide: false,
      responses: [],
    })
    expect(find(urgent)).toMatchObject({ label: 3, hasGuide: true })
    expect(find(neither)).toMatchObject({ label: 4, urgent: false })
    expect(find(everyone)?.relevance).toBe('allChapters')
    expect(find(elsewhere)?.relevance).toBe('other')
  })

  it('keeps comment moments to global admins, and a suggestion to its own chapter', async () => {
    const comment = await add({ type: 'MEDIA', level: 'GLOBAL', countries: [] })
    const suggester = await createChapterDeputy(ireland)
    const suggestion = await add()
    await prisma.opportunity.update({
      where: { id: suggestion },
      data: {
        source: 'SUGGESTION',
        confirmedAt: null,
        createdById: suggester.id,
        suggestedByChapterId: ireland.id,
      },
    })
    const sees = async (client: Client, id: number) => {
      const listed = (await client.opportunities.list({})).some((o) => o.id === id)
      if (listed) {
        await client.opportunities.getById({ id })
        return true
      }
      await expect(client.opportunities.getById({ id })).rejects.toMatchObject(notFound)
      await expect(client.opportunities.answerHistory({ opportunityId: id })).rejects.toMatchObject(
        notFound,
      )
      return false
    }
    expect(await Promise.all([admin, lead, otherLead].map((c) => sees(c, comment)))).toEqual([
      true,
      false,
      false,
    ])
    expect(await Promise.all([admin, lead, otherLead].map((c) => sees(c, suggestion)))).toEqual([
      true,
      true,
      false,
    ])
    await expect(
      otherLead.opportunities.answer({
        opportunityId: suggestion,
        chapterId: france.id,
        basedOn: null,
        status: 'DOING',
      }),
    ).rejects.toMatchObject(notFound)
    expect((await admin.opportunities.getById({ id: comment })).commentMoment).toBe(true)
  })

  it('moves past ones to their own list, the latest first', async () => {
    const older = await add({ actionDeadline: inDays(-9) })
    const recent = await add({ actionDeadline: inDays(-2), eventStart: inDays(20) })
    const current = (await lead.opportunities.list({})).map((o) => o.id)
    expect(current).not.toContain(older)
    expect(current).not.toContain(recent)
    const past = (await lead.opportunities.list({ past: true })).map((o) => o.id)
    expect(past).toEqual([recent, older])
    await expect(lead.opportunities.getById({ id: older })).resolves.toMatchObject({ past: true })
  })
})

describe('answering', () => {
  const current = async (opportunityId: number, chapterId: number | null) =>
    (await admin.opportunities.getById({ id: opportunityId })).responses.find(
      (r) => r.chapterId === chapterId,
    )
  const history = async (opportunityId: number) =>
    (await otherLead.opportunities.answerHistory({ opportunityId })).map((r) => [
      r.chapterName,
      r.status,
      r.note,
      r.respondedBy,
    ])

  it('keeps every version, with the newest as the current answer', async () => {
    const opportunityId = await add()
    const irish = { opportunityId, chapterId: ireland.id }
    await otherLead.opportunities.answer({
      opportunityId,
      chapterId: france.id,
      basedOn: null,
      status: 'NOT_FOR_US',
    })
    await lead.opportunities.answer({
      ...irish,
      basedOn: null,
      status: 'DOING',
      note: 'Drafting it',
    })
    const first = await current(opportunityId, ireland.id)
    expect(first).toMatchObject({ status: 'DOING', note: 'Drafting it', respondedBy: 'Irish Lead' })
    await deputy.opportunities.answer({
      ...irish,
      basedOn: first!.id,
      status: 'NOT_FOR_US',
      note: ' No capacity ',
    })

    const { responses } = await lead.opportunities.getById({ id: opportunityId })
    expect(responses.map((r) => [r.chapterName, r.status, r.note])).toEqual([
      ['France', 'NOT_FOR_US', null],
      ['Ireland', 'NOT_FOR_US', 'No capacity'],
    ])
    expect(await history(opportunityId)).toEqual([
      ['Ireland', 'NOT_FOR_US', 'No capacity', 'Irish Deputy'],
      ['Ireland', 'DOING', 'Drafting it', 'Irish Lead'],
      ['France', 'NOT_FOR_US', null, 'French Lead'],
    ])
    // Nobody's answer hides it from anyone.
    for (const client of [lead, otherLead]) {
      expect((await client.opportunities.list({})).map((o) => o.id)).toContain(opportunityId)
    }
  })

  it('keeps the link to what was sent, and takes a change of link as a change', async () => {
    const opportunityId = await add()
    const answer = { opportunityId, chapterId: ireland.id, status: 'DOING_REGIONAL' } as const
    await lead.opportunities.answer({ ...answer, basedOn: null })
    const { id: basedOn } = (await current(opportunityId, ireland.id))!
    await expect(
      lead.opportunities.answer({ ...answer, basedOn, link: 'javascript:alert(1)' }),
    ).rejects.toMatchObject(badRequest)
    await lead.opportunities.answer({ ...answer, basedOn, link: 'https://example.org/sent' })
    expect(await current(opportunityId, ireland.id)).toMatchObject({
      status: 'DOING_REGIONAL',
      link: 'https://example.org/sent',
    })
    expect(await history(opportunityId)).toHaveLength(2)
  })

  it('takes an answer back, keeping its history, and starts afresh after that', async () => {
    const opportunityId = await add()
    const answer = (basedOn: number | null, status: 'DOING' | 'WITHDRAWN') =>
      lead.opportunities.answer({ opportunityId, chapterId: ireland.id, basedOn, status })
    await answer(null, 'WITHDRAWN')
    expect(await history(opportunityId)).toEqual([])
    await answer(null, 'DOING')
    await answer((await current(opportunityId, ireland.id))!.id, 'WITHDRAWN')
    expect(await current(opportunityId, ireland.id)).toBeUndefined()
    const listed = await lead.opportunities.list({})
    expect(listed.find((o) => o.id === opportunityId)?.responses).toEqual([])
    await answer(null, 'DOING')
    expect((await history(opportunityId)).map(([, status]) => status)).toEqual([
      'DOING',
      'WITHDRAWN',
      'DOING',
    ])
  })

  it('goes by the order answers were saved in, whatever the clock said', async () => {
    const opportunityId = await add()
    const { id } = await prisma.opportunityResponse.create({
      data: {
        opportunityId,
        nationalChapterId: ireland.id,
        status: 'DOING',
        createdAt: new Date(Date.now() + 60_000),
      },
    })
    await lead.opportunities.answer({
      opportunityId,
      chapterId: ireland.id,
      basedOn: id,
      status: 'DONE',
    })
    expect(await current(opportunityId, ireland.id)).toMatchObject({ status: 'DONE' })
    expect((await history(opportunityId)).map(([, status]) => status)).toEqual(['DONE', 'DOING'])
  })

  it('refuses an answer made from an out-of-date one', async () => {
    const opportunityId = await add()
    const irish = { opportunityId, chapterId: ireland.id }
    await lead.opportunities.answer({ ...irish, basedOn: null, status: 'DOING' })
    const seen = (await current(opportunityId, ireland.id))!.id
    await expect(
      deputy.opportunities.answer({ ...irish, basedOn: null, status: 'NOT_FOR_US' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
    await deputy.opportunities.answer({ ...irish, basedOn: seen, status: 'WITHDRAWN' })
    await expect(
      lead.opportunities.answer({ ...irish, basedOn: seen, status: 'DONE' }),
    ).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('adds one PauseAI Global version when the same answer is sent many times at once', async () => {
    const opportunityId = await add()
    const answer = { opportunityId, chapterId: null, basedOn: null, status: 'DOING' } as const
    await Promise.all(Array.from({ length: 5 }, () => admin.opportunities.answer(answer)))
    expect(await prisma.opportunityResponse.count({ where: { opportunityId } })).toBe(1)
  })

  it('lets one of two different PauseAI Global answers sent at once through', async () => {
    const opportunityId = await add()
    const answer = { opportunityId, chapterId: null, basedOn: null } as const
    const results = await Promise.allSettled([
      admin.opportunities.answer({ ...answer, status: 'DOING' }),
      admin.opportunities.answer({ ...answer, status: 'NOT_FOR_US' }),
    ])
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(await prisma.opportunityResponse.count({ where: { opportunityId } })).toBe(1)
  })

  it('refuses an opportunity or a chapter that does not exist', async () => {
    const opportunityId = await add()
    const doing = { basedOn: null, status: 'DOING' } as const
    await expect(
      admin.opportunities.answer({ ...doing, opportunityId: 987654, chapterId: null }),
    ).rejects.toMatchObject(notFound)
    await expect(
      admin.opportunities.answer({ ...doing, opportunityId, chapterId: 987654 }),
    ).rejects.toMatchObject(notFound)
    await expect(lead.opportunities.getById({ id: 987654 })).rejects.toMatchObject(notFound)
  })

  it("goes with its chapter, and never becomes PauseAI Global's", async () => {
    const opportunityId = await add()
    const closing = await chapterFor('Norway')
    await admin.opportunities.answer({
      opportunityId,
      chapterId: closing.id,
      basedOn: null,
      status: 'DOING',
    })
    await prisma.nationalChapter.delete({ where: { id: closing.id } })
    expect(await prisma.opportunityResponse.count({ where: { opportunityId } })).toBe(0)
  })
})

describe('adding and editing', () => {
  it('records who added it, that a person did, and every field', async () => {
    const adder = await createAdmin()
    const full = {
      ...consultation,
      suggestedAction: 'Send a two-page response',
      guide: `# Steps\n${'- [ ] A step\n'.repeat(3000)}`,
      sourceUrl: 'https://example.org/consultation',
      countries: ['France', 'Ireland'],
      actionDeadline: inDays(3),
      eventStart: inDays(20),
      eventEnd: inDays(21),
      externalRef: 'made-up-1',
      accessPoints: ['UN', 'EU'] as ('UN' | 'EU')[],
      sharedDraftPlanned: true,
      sharedDraftUrl: 'https://example.org/draft',
      noGuideNeeded: true,
    }
    const { id } = await clientAs(adder).admin.opportunities.create(full)
    expect(await lead.opportunities.getById({ id })).toMatchObject({
      ...full,
      guide: full.guide.trim(),
      accessPoints: ['EU', 'UN'],
      countries: [
        { code: 'France', name: 'France' },
        { code: 'Ireland', name: 'Ireland' },
      ],
    })
    expect(await prisma.opportunity.findUnique({ where: { id } })).toMatchObject({
      source: 'PERSON',
      createdById: adder.id,
    })
    await expect(add({ externalRef: 'made-up-1' })).rejects.toMatchObject({ code: 'CONFLICT' })
  })

  it('changes only the fields it is given', async () => {
    const id = await add({ actionDeadline: inDays(3), suggestedAction: 'Write in' })
    await admin.admin.opportunities.update({ id, title: 'Renamed', suggestedAction: null })
    expect(await admin.opportunities.getById({ id })).toMatchObject({
      title: 'Renamed',
      suggestedAction: null,
      actionDeadline: inDays(3),
      countries: [{ code: 'Ireland' }],
    })
    await admin.admin.opportunities.update({ id, countries: ['France'], actionDeadline: null })
    expect(await admin.opportunities.getById({ id })).toMatchObject({
      actionDeadline: null,
      countries: [{ code: 'France' }],
    })
    await expect(
      admin.admin.opportunities.update({ id: 987654, title: 'Nothing there' }),
    ).rejects.toMatchObject(notFound)
  })

  it('refuses what does not hold together, counting what is already stored', async () => {
    await expect(add({ countries: ['Atlantis'] })).rejects.toMatchObject({
      message: 'Not a country in the list: Atlantis',
    })
    await expect(add({ countries: [] })).rejects.toMatchObject(badRequest)
    await expect(add({ sourceUrl: 'javascript:alert(1)' })).rejects.toMatchObject(badRequest)
    await expect(add({ eventEnd: inDays(1) })).rejects.toMatchObject(badRequest)
    await expect(add({ actionDeadline: '12 February' })).rejects.toMatchObject(badRequest)
    await expect(add({ countries: [], level: 'GLOBAL' })).resolves.toEqual(expect.any(Number))

    const id = await add({ eventStart: inDays(5) })
    await expect(
      admin.admin.opportunities.update({ id, eventEnd: inDays(4) }),
    ).rejects.toMatchObject({ message: 'The event cannot end before it starts' })
    await expect(admin.admin.opportunities.update({ id, countries: [] })).rejects.toMatchObject(
      badRequest,
    )
  })
})

describe('saving from a scan', () => {
  const scanned = (overrides: object = {}) => ({
    ...consultation,
    externalRef: `scan-${nextSeq()}`,
    ...overrides,
  })
  const save = (input: Parameters<Client['admin']['opportunities']['save']>[0]) =>
    admin.admin.opportunities.save(input)

  const version = async (id: number) => (await admin.opportunities.getById({ id })).updatedAt

  it('adds one, then updates it by its reference or id with only the fields given', async () => {
    const found = scanned({ suggestedAction: 'Write in' })
    const { id, outcome } = await save(found)
    expect(outcome).toBe('added')
    expect(await prisma.opportunity.findUnique({ where: { id } })).toMatchObject({ source: 'SCAN' })
    const byRef = { externalRef: found.externalRef, basedOn: await version(id) }
    expect(await save({ ...byRef, title: 'New title' })).toMatchObject({ id, outcome: 'updated' })
    const byId = { id, basedOn: await version(id) }
    expect(await save({ ...byId, actionDeadline: inDays(4) })).toMatchObject({
      id,
      outcome: 'updated',
    })
    expect(await admin.opportunities.getById({ id })).toMatchObject({
      title: 'New title',
      suggestedAction: 'Write in',
      actionDeadline: inDays(4),
    })
  })

  it("leaves a person's correction alone unless the scan has read it", async () => {
    const found = scanned({ actionDeadline: inDays(3) })
    const { id } = await save(found)
    const before = await version(id)
    await admin.admin.opportunities.update({ id, actionDeadline: inDays(8) })
    for (const basedOn of [undefined, before]) {
      await expect(save({ ...found, basedOn })).rejects.toMatchObject({
        code: 'CONFLICT',
        message: expect.stringContaining(`id ${id}`),
      })
    }
    expect((await admin.opportunities.getById({ id })).actionDeadline).toBe(inDays(8))
  })

  it("keeps an entry's reference when another scan updates it by id", async () => {
    const found = scanned()
    const { id } = await save(found)
    await save({ id, basedOn: await version(id), externalRef: 'another-scan', title: 'Renamed' })
    expect(await admin.opportunities.getById({ id })).toMatchObject({
      title: 'Renamed',
      externalRef: found.externalRef,
    })
    // One added by hand has none to keep.
    const byHand = await add()
    const externalRef = `scan-${nextSeq()}`
    await save({ id: byHand, basedOn: await version(byHand), externalRef })
    expect(await admin.opportunities.getById({ id: byHand })).toMatchObject({ externalRef })
  })

  it('writes nothing when nothing changed, whatever order the countries come in', async () => {
    const found = scanned({ countries: ['France', 'Ireland'], actionDeadline: inDays(3) })
    const { id } = await save(found)
    const before = await prisma.opportunity.findUniqueOrThrow({ where: { id } })
    expect(await save({ ...found, countries: ['Ireland', 'France'] })).toMatchObject({
      id,
      outcome: 'unchanged',
    })
    expect(await prisma.opportunity.findUniqueOrThrow({ where: { id } })).toEqual(before)
  })

  it('adds one entry when two scans find it at once', async () => {
    const found = scanned()
    const results = await Promise.all([save(found), save(found), save(found)])
    expect(new Set(results.map((r) => r.id)).size).toBe(1)
    expect(await prisma.opportunity.count({ where: { externalRef: found.externalRef } })).toBe(1)
  })

  it('finds the entry another scan adds while this one is being added', async () => {
    const found = scanned()
    const { saving, id } = await prisma.$transaction(async (tx) => {
      const other = await tx.opportunity.create({
        data: {
          externalRef: found.externalRef,
          title: 'Added first',
          summary: 's',
          type: 'CONSULTATION',
          importance: 'HIGH',
          level: 'COUNTRY',
          source: 'SCAN',
        },
      })
      // Not listed yet to anyone else, so this one goes to add it, and waits on the reference.
      // Asked outside the transaction, which would see the same activity every time.
      const saving = outcome(() => save(found))
      await vi.waitFor(async () => {
        const waiting = await prisma.$queryRaw<unknown[]>`
          SELECT 1 FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock'`
        expect(waiting).toHaveLength(1)
      })
      return { saving, id: other.id }
    })
    expect(await saving).toBe('CONFLICT')
    expect(
      await prisma.opportunity.findMany({ where: { externalRef: found.externalRef } }),
    ).toMatchObject([{ id, title: 'Added first' }])
  })

  it('refuses a new one from a source already listed, unless told it is another', async () => {
    const sourceUrl = `https://example.org/${nextSeq()}`
    const { id } = await save(scanned({ sourceUrl }))
    const second = scanned({ sourceUrl })
    await expect(save(second)).rejects.toMatchObject({
      code: 'CONFLICT',
      message: expect.stringContaining(`id ${id}`),
    })
    expect((await save({ ...second, allowSameSource: true })).outcome).toBe('added')

    const link = { sourceUrl: `https://example.org/${nextSeq()}` }
    const atOnce = await Promise.allSettled([1, 2, 3].map(() => save(scanned(link))))
    expect(atOnce.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
  })

  it('takes countries by name or code, in any case', async () => {
    const { id } = await save(scanned({ countries: ['United Kingdom', 'UK', 'ireland'] }))
    const { countries } = await admin.opportunities.getById({ id })
    expect(countries.map((c) => c.code)).toEqual(['Ireland', 'UK'])
  })

  it('says which field is wrong, and needs a reference or an id', async () => {
    await expect(save({ externalRef: 'bare', title: 'No more than this' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: expect.stringMatching(/^summary: /),
    })
    await expect(save(consultation)).rejects.toMatchObject({
      message: 'Give the externalRef or the id',
    })
    await expect(save({ id: 987654, title: 'Nothing there' })).rejects.toMatchObject(notFound)
    await expect(lead.admin.opportunities.save(scanned())).rejects.toMatchObject(forbidden)
  })
})

it('lists current and past ones together when asked for all', async () => {
  const admin = clientAs(await createAdmin())
  const [open, over] = [await add({}), await add({ actionDeadline: inDays(-9) })]
  const ids = (await admin.opportunities.list({ past: null })).map((o) => o.id)
  expect(ids).toEqual(expect.arrayContaining([open, over]))
})

describe('a suggestion', () => {
  const suggestion = { title: 'Local hearing', summary: 'Made up', type: 'PARLIAMENTARY' as const }
  const sees = async (who: Client, id: number) =>
    (await who.opportunities.list({})).some((o) => o.id === id)

  it("is for the chapter's own country, and is theirs and PauseAI Global's until confirmed", async () => {
    const lead = clientAs(await createChapterLead(ireland))
    const french = clientAs(await createChapterLead(await chapterFor('France')))
    const admin = clientAs(await createAdmin())
    const { id } = await lead.opportunities.suggest({ ...suggestion, actionDeadline: inDays(5) })
    expect(await prisma.opportunity.findUniqueOrThrow({ where: { id } })).toMatchObject({
      source: 'SUGGESTION',
      suggestedByChapterId: ireland.id,
      confirmedAt: null,
      importance: 'MEDIUM',
      level: 'COUNTRY',
    })
    const found = await admin.opportunities.getById({ id })
    expect(found.suggestedBy).toBe(ireland.name)
    expect(found.countries.map((c) => c.code)).toEqual([ireland.country])
    expect([await sees(lead, id), await sees(admin, id), await sees(french, id)]).toEqual([
      true,
      true,
      false,
    ])

    await admin.admin.opportunities.confirm({ id })
    expect(await sees(french, id)).toBe(true)
    expect((await admin.opportunities.getById({ id })).isNew).toBe(true)
    await expect(admin.admin.opportunities.confirm({ id })).rejects.toMatchObject(notFound)
  })

  it('stays with the chapter when whoever made it moves to another', async () => {
    const suggester = await createChapterDeputy(ireland)
    const { id } = await clientAs(suggester).opportunities.suggest(suggestion)
    const spain = await chapterFor('Spain')
    await prisma.volunteer.update({
      where: { id: suggester.id },
      data: { nationalChapterId: spain.id },
    })
    expect(await sees(clientAs(await createChapterLead(spain)), id)).toBe(false)
    expect(await sees(clientAs(await createChapterDeputy(ireland)), id)).toBe(true)
  })

  it('can be deleted only while it waits, and only by whoever runs Opportunities', async () => {
    const lead = clientAs(await createChapterLead(ireland))
    const admin = clientAs(await createAdmin())
    const { id } = await lead.opportunities.suggest(suggestion)
    for (const act of ['confirm', 'deleteSuggestion'] as const) {
      await expect(lead.admin.opportunities[act]({ id })).rejects.toMatchObject(forbidden)
    }
    await admin.admin.opportunities.deleteSuggestion({ id })
    expect(await prisma.opportunity.count({ where: { id } })).toBe(0)
    const kept = await lead.opportunities.suggest(suggestion)
    await admin.admin.opportunities.confirm({ id: kept.id })
    await expect(admin.admin.opportunities.deleteSuggestion({ id: kept.id })).rejects.toMatchObject(
      notFound,
    )
  })

  it('can hold an answer from the chapter that made it, and from no other', async () => {
    const lead = clientAs(await createChapterLead(ireland))
    const admin = clientAs(await createAdmin())
    await chapterFor('France')
    const { id: opportunityId } = await lead.opportunities.suggest(suggestion)
    const record = (chapter: string) =>
      admin.admin.opportunities.recordAnswer({ opportunityId, chapter, status: 'DOING' })
    await record('Ireland')
    await expect(record('France')).rejects.toMatchObject(badRequest)
  })

  it('waits in a list of its own, its date gone or not, and cannot start out past', async () => {
    const lead = clientAs(await createChapterLead(ireland))
    const admin = clientAs(await createAdmin())
    const { id } = await lead.opportunities.suggest({ ...suggestion, actionDeadline: inDays(3) })
    await prisma.opportunity.update({
      where: { id },
      data: { actionDeadline: new Date(inDays(-3)) },
    })
    expect((await admin.opportunities.suggestions()).map((o) => o.id)).toContain(id)
    await admin.admin.opportunities.confirm({ id })
    expect((await admin.opportunities.suggestions()).map((o) => o.id)).not.toContain(id)
    await expect(
      lead.opportunities.suggest({ ...suggestion, actionDeadline: inDays(-3) }),
    ).rejects.toMatchObject({ ...badRequest, message: 'That date has gone' })
  })

  it('comes only from someone who runs a chapter, and keeps the rules on dates', async () => {
    const admin = clientAs(await createAdmin())
    const member = clientAs(await createMember(ireland))
    for (const who of [admin, member]) {
      await expect(who.opportunities.suggest(suggestion)).rejects.toMatchObject(forbidden)
    }
    const lead = clientAs(await createChapterLead(ireland))
    await expect(
      lead.opportunities.suggest({ ...suggestion, eventEnd: inDays(5) }),
    ).rejects.toMatchObject({ ...badRequest, message: 'Give the day the event starts' })
  })
})
