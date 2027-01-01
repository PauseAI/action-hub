import { beforeAll, describe, expect, it } from 'vitest'
import { prisma } from '@/lib/prisma'
import { chapterFor, createAdmin, createOpportunity, nextSeq } from '@/test/factories'
import { importOpportunities } from './opportunities-import'
import { updateOpportunity } from './opportunities-server'

let adminId: number
let ireland: Awaited<ReturnType<typeof chapterFor>>
beforeAll(async () => {
  adminId = (await createAdmin()).id
  ireland = await chapterFor('Ireland')
})

const entry = (
  overrides: Record<string, unknown> = {},
): Record<string, unknown> & Record<'externalRef' | 'title' | 'summary', string> => ({
  externalRef: `old-${nextSeq()}`,
  title: 'National AI strategy consultation',
  summary: 'The ministry is asking for views on its draft strategy.',
  type: 'Consultation',
  importance: 'high',
  level: 'country',
  allChapters: false,
  countries: ['Ireland'],
  source: 'scan',
  ...overrides,
})

const file = (...opportunities: unknown[]) => JSON.stringify({ version: 2, opportunities })
const dryRun = (...entries: unknown[]) => importOpportunities(file(...entries), adminId, true)
const run = (...entries: unknown[]) => importOpportunities(file(...entries), adminId, false)
const stored = (externalRef: string) =>
  prisma.opportunity.findUnique({
    where: { externalRef },
    include: { countries: true, responses: { orderBy: { id: 'asc' } } },
  })

describe('importing opportunities', () => {
  it('adds an entry with every field, and its answers', async () => {
    const full = entry({
      type: 'Conference or summit',
      level: 'country_and_regional',
      suggestedAction: 'Send a two-page response',
      guide: '## Steps\n\n1. Read the draft',
      sourceUrl: 'https://example.org/consultation',
      countries: ['United Kingdom', 'Ireland'],
      actionDeadline: '2027-02-12',
      eventStart: '2027-03-01',
      eventEnd: null,
      outcomeNote: null,
      accessPoints: ['UN system', 'eu institutions'],
      noGuideNeeded: true,
      sharedDraftPlanned: true,
      sharedDraftUrl: 'https://example.org/draft',
      addedOn: '2026-11-20',
      answers: [
        {
          chapter: 'Ireland',
          status: 'doing_regional',
          note: 'Drafting with a partner',
          link: 'https://example.org/sent',
        },
        { chapter: 'PauseAI Global', status: 'not_for_us' },
      ],
      unassignedStatus: null,
    })
    expect(await run(full)).toEqual([
      {
        externalRef: full.externalRef,
        title: full.title,
        result: 'added',
        fields: [],
        notes: [],
        answersAdded: ['Ireland', 'PauseAI Global'],
        unassignedStatus: null,
      },
    ])
    expect(await stored(full.externalRef)).toMatchObject({
      type: 'CONFERENCE',
      importance: 'HIGH',
      level: 'COUNTRY_AND_REGIONAL',
      source: 'SCAN',
      createdById: adminId,
      actionDeadline: new Date('2027-02-12'),
      accessPoints: ['EU', 'UN'],
      noGuideNeeded: true,
      sharedDraftPlanned: true,
      sharedDraftUrl: 'https://example.org/draft',
      createdAt: new Date('2026-11-20'),
      confirmedAt: new Date('2026-11-20'),
      countries: [{ countryCode: 'Ireland' }, { countryCode: 'UK' }],
      responses: [
        {
          nationalChapterId: ireland.id,
          status: 'DOING_REGIONAL',
          note: 'Drafting with a partner',
          link: 'https://example.org/sent',
        },
        { nationalChapterId: null, status: 'NOT_FOR_US', respondedById: null },
      ],
    })
  })

  it('reports the same from a dry run, and writes nothing', async () => {
    const listed = entry()
    await run(listed)
    const before = await stored(listed.externalRef)
    const file = [
      { ...listed, title: 'Renamed', answers: [{ chapter: 'Ireland', status: 'done' }] },
      entry(),
      entry({ countries: ['Atlantis'] }),
    ]
    const count = await prisma.opportunity.count()
    const report = await dryRun(...file)
    expect(report.map((r) => r.result)).toEqual(['updated', 'added', 'problem'])
    expect(await stored(listed.externalRef)).toEqual(before)
    expect(await prisma.opportunity.count()).toBe(count)
    expect(await run(...file)).toEqual(report)
  })

  it('run again, updates what changed, adds what is new and leaves the rest', async () => {
    const [same, changed, missing] = [entry(), entry({ guide: 'Old guide' }), entry()]
    await run(same, changed, missing)
    const { guide: _, ...withoutGuide } = changed
    const added = entry()
    const report = await run(same, { ...withoutGuide, title: 'New title' }, added)
    expect(report.map((r) => [r.result, r.fields])).toEqual([
      ['unchanged', []],
      ['updated', ['title', 'guide']],
      ['added', []],
    ])
    expect(await stored(changed.externalRef)).toMatchObject({ title: 'New title', guide: null })
    expect(await stored(missing.externalRef)).not.toBeNull()
    // Its own update is not an edit made here.
    expect((await run({ ...changed, title: 'Newer title' }))[0].result).toBe('updated')
  })

  it('skips an entry edited here, or never imported, saying what differs', async () => {
    const edited = entry()
    await run(edited)
    const { id } = (await stored(edited.externalRef))!
    await updateOpportunity(id, { title: 'Corrected here' })
    const byHand = entry()
    await prisma.opportunity.create({
      data: {
        title: 'Added here',
        summary: byHand.summary,
        type: 'CONSULTATION',
        importance: 'HIGH',
        level: 'COUNTRY',
        source: 'SCAN',
        externalRef: byHand.externalRef,
        countries: { create: { countryCode: 'Ireland' } },
      },
    })
    const report = await run({ ...edited, summary: 'Newer summary' }, byHand)
    expect(report.map((r) => [r.result, r.fields])).toEqual([
      ['skipped', ['title', 'summary']],
      ['skipped', ['title']],
    ])
    expect((await stored(edited.externalRef))!.title).toBe('Corrected here')
    expect((await stored(byHand.externalRef))!.title).toBe('Added here')
  })

  it('never touches an answer given here, nor brings back one taken back', async () => {
    const one = entry({ answers: [{ chapter: 'Ireland', status: 'doing' }] })
    await run({ ...one, answers: [] })
    const { id } = (await stored(one.externalRef))!
    await prisma.opportunityResponse.create({
      data: { opportunityId: id, nationalChapterId: ireland.id, status: 'WITHDRAWN' },
    })
    expect((await run(one))[0]).toMatchObject({ result: 'unchanged', answersAdded: [] })
    expect((await stored(one.externalRef))!.responses.map((r) => r.status)).toEqual(['WITHDRAWN'])
  })

  it('says when an answer in the file differs from the one here, or comes twice', async () => {
    const answers = (status: string) => ({ answers: [{ chapter: 'Ireland', status }] })
    const one = entry()
    await run({ ...one, ...answers('doing') })
    expect((await run({ ...one, ...answers('doing') }))[0].notes).toEqual([])
    expect((await run({ ...one, ...answers('done') }))[0]).toMatchObject({
      result: 'unchanged',
      notes: ['The answer here from Ireland differs, and stays'],
    })

    await chapterFor('UK')
    const twice = entry({
      answers: [
        { chapter: 'UK', status: 'doing' },
        { chapter: 'United Kingdom', status: 'done' },
      ],
    })
    expect((await run(twice))[0]).toMatchObject({
      answersAdded: ['UK'],
      notes: ['More than one answer from United Kingdom: only the first is used'],
    })
  })

  it('counts an edit saved by a server whose clock is behind', async () => {
    const one = entry()
    await run(one)
    const { id, importedAt } = (await stored(one.externalRef))!
    await prisma.opportunity.update({
      where: { id },
      data: { title: 'Corrected', updatedAt: new Date(importedAt!.getTime() - 7000) },
    })
    expect((await run(one))[0].result).toBe('skipped')
  })

  it('lists a status that names no chapter, and an answer whose chapter is not here', async () => {
    const report = await run(
      entry({
        unassignedStatus: 'In progress',
        answers: [
          { chapter: 'Japan', status: 'doing' },
          { chapter: 'Atlantis', status: 'doing' },
        ],
      }),
    )
    expect(report[0]).toMatchObject({
      result: 'added',
      unassignedStatus: 'In progress',
      answersAdded: [],
      notes: ['No chapter for the answer from Japan', 'No chapter for the answer from Atlantis'],
    })
  })

  it('gives no chapter an answer to what chapters cannot see', async () => {
    const answers = ['Ireland', 'PauseAI Global'].map((chapter) => ({ chapter, status: 'doing' }))
    const moment = { type: 'Media moment', level: 'global', countries: [], answers }
    const [report] = await run(entry(moment))
    expect(report).toMatchObject({
      result: 'added',
      answersAdded: ['PauseAI Global'],
      notes: ['Chapters cannot see this one, so the answer from Ireland is left out'],
    })
  })

  it('points out one that is already here under another reference', async () => {
    const sourceUrl = `https://example.org/${nextSeq()}`
    const scanned = await createOpportunity({ sourceUrl, externalRef: `scan-${nextSeq()}` })
    const [first, second] = [entry({ sourceUrl }), entry({ sourceUrl })]
    const notes = [`Opportunity ${scanned.id} is already here from the same link`]
    const report = await dryRun(first, second)
    expect(report.map((r) => [r.result, r.notes])).toEqual([
      ['added', notes],
      ['added', notes],
    ])
    expect(await run(first, second)).toEqual(report)
    expect((await run(first))[0].notes).toEqual([])
  })

  it('reports each entry it cannot read, and imports the others', async () => {
    const twice = entry()
    const good = entry()
    const report = await run(
      entry({ type: 'Party' }),
      entry({ actionDeadline: '12 February' }),
      entry({ countries: [] }),
      entry({ deadline: '2027-01-01' }),
      entry({ accessPoints: ['The Moon'] }),
      entry({ answers: [{ chapter: 'Ireland', status: 'doing', link: 'by email' }] }),
      twice,
      { ...twice, title: 'Second' },
      'not an entry',
      good,
    )
    expect(report.map((r) => [r.result, r.notes])).toEqual([
      ['problem', [expect.stringMatching(/^type: /)]],
      ['problem', [expect.stringMatching(/^actionDeadline: /)]],
      ['problem', [expect.stringMatching(/^countries: Choose a country/)]],
      ['problem', [expect.stringContaining('"deadline"')]],
      ['problem', [expect.stringMatching(/^accessPoints\.0: Must be one of/)]],
      ['problem', [expect.stringMatching(/^answers\.0\.link: /)]],
      ['added', []],
      ['problem', ['externalRef: Used by an earlier entry in this file']],
      ['problem', [expect.any(String)]],
      ['added', []],
    ])
    expect((await stored(twice.externalRef))!.title).toBe(twice.title)
  })

  it('carries on past an entry the database refuses', async () => {
    // Postgres stores no NUL character.
    const report = await run(entry({ guide: 'Broken \u0000 text' }), entry())
    expect(report.map((r) => [r.result, r.notes])).toEqual([
      ['problem', ['Could not be saved. Try importing the file again.']],
      ['added', []],
    ])
  })

  it('refuses a file that is not an export', async () => {
    for (const text of ['not json', '[]', JSON.stringify({ version: 1, opportunities: [] })]) {
      await expect(importOpportunities(text, adminId, true)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      })
    }
  })
})
