import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import { PLAN_QUESTIONS, REPORT_NUMBERS, REPORT_TEXTS } from '@/lib/chapter-forms'
import { PURPOSES } from '@/lib/chapter-tools'
import { withoutAdminRights } from '@/lib/view-as'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createCoordinator,
  createMember,
  createVolunteer,
} from '@/test/factories'
import { anon, clientAs } from '@/test/rpc'

const forbidden = { code: 'FORBIDDEN' }
const notFound = { code: 'NOT_FOUND' }
const conflict = { code: 'CONFLICT' }

type PlanInput = Parameters<Client['savePlan']>[0]['answers']
type ReportInput = Parameters<Client['saveReport']>[0]['answers']
type ToolsInput = Parameters<Client['saveTools']>[0]['answers']
type Client = ReturnType<typeof clientAs>['admin']['chapterReports']

const blank = (questions: readonly { key: string }[]) =>
  Object.fromEntries(questions.map((q) => [q.key, null]))
const planOf = (answers: Partial<PlanInput> = {}) =>
  ({ ...blank(PLAN_QUESTIONS), ...answers }) as PlanInput
const reportOf = (answers: Partial<ReportInput> = {}) =>
  ({
    ...blank(REPORT_NUMBERS),
    ...blank(REPORT_TEXTS),
    estimated: [],
    ...answers,
  }) as ReportInput

const toolsOf = (answers: Partial<ToolsInput> = {}) =>
  ({ ...blank(PURPOSES), ...answers }) as ToolsInput
const using = (tool: string, more: { link?: string; note?: string; otherName?: string } = {}) => ({
  tool,
  otherName: null,
  link: null,
  note: null,
  ...more,
})

const Q3 = '2026-Q3'
const Q4 = '2026-Q4'
/** After Q3's deadline, before the end of Q4. */
const NOW = new Date('2026-12-10T12:00:00Z')
const LONG_AGO = new Date('2026-01-01T00:00:00Z')

const reportsAs = (...args: Parameters<typeof clientAs>) => clientAs(...args).admin.chapterReports
const oldChapter = () => createChapter({ createdAt: LONG_AGO })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('a chapter plan', () => {
  it('is filled in by the lead, then changed by a deputy', async () => {
    const chapter = await oldChapter()
    const lead = await createChapterLead(chapter, { name: 'Lea Lead' })
    const deputy = await createChapterDeputy(chapter, { name: 'Dee Deputy' })
    const chapterId = chapter.id
    expect(await reportsAs(lead).plan({ chapterId })).toMatchObject({
      chapter: { name: chapter.name, canEdit: true },
      plan: null,
    })

    await reportsAs(lead).savePlan({
      chapterId,
      basedOn: null,
      answers: planOf({ missionFit: ' Summit host ', countryContext: 'One\n\nTwo' }),
    })
    const { plan } = await reportsAs(deputy).plan({ chapterId })
    expect(plan).toMatchObject({
      missionFit: 'Summit host',
      countryContext: 'One\n\nTwo',
      risks: null,
      updatedBy: { name: 'Lea Lead' },
    })

    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
    await reportsAs(deputy).savePlan({
      chapterId,
      basedOn: plan!.updatedAt,
      answers: planOf({ risks: 'Apathy' }),
    })
    expect((await reportsAs(lead).plan({ chapterId })).plan).toMatchObject({
      missionFit: null,
      risks: 'Apathy',
      updatedBy: { name: 'Dee Deputy' },
    })
    expect((await reportsAs(lead).forChapter({ chapterId })).plan).toMatchObject({
      updatedAt: new Date('2026-12-11T12:00:00Z'),
    })
  })

  it('refuses a save from a copy someone else has since changed', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const chapterId = chapter.id
    const save = (basedOn: Date | null, missionFit: string) =>
      lead.savePlan({ chapterId, basedOn, answers: planOf({ missionFit }) })
    await save(null, 'First')
    await expect(save(null, 'Blind')).rejects.toMatchObject(conflict)
    const seen = (await lead.plan({ chapterId })).plan!.updatedAt
    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
    await save(seen, 'Second')
    await expect(save(seen, 'Stale')).rejects.toMatchObject(conflict)
    expect((await lead.plan({ chapterId })).plan?.missionFit).toBe('Second')
  })

  it('is no plan once every answer is cleared', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const admin = reportsAs(await createAdmin())
    const chapterId = chapter.id
    const planned = async () => {
      const { chapters } = await admin.overview({})
      const csv = await admin.exportCsv({ quarter: Q3 })
      return {
        overview: chapters.find((c) => c.id === chapterId)?.planUpdatedAt ?? null,
        csv: csv.includes(`${chapter.name},2026-Q3,2026-12-10,`),
        home: (await lead.forChapter({ chapterId })).plan !== null,
      }
    }
    const { updatedAt } = await lead.savePlan({
      chapterId,
      basedOn: null,
      answers: planOf({ risks: 'Apathy' }),
    })
    expect(await planned()).toEqual({ overview: NOW, csv: true, home: true })
    await lead.savePlan({ chapterId, basedOn: updatedAt, answers: planOf() })
    expect(await planned()).toEqual({ overview: null, csv: false, home: false })
  })

  it('passes on a failure that is not a clash', async () => {
    const chapter = await oldChapter()
    const lead = await createChapterLead(chapter)
    const access = {
      globalAdmin: false,
      chapterId: chapter.id,
      role: 'LEAD',
      coordinator: false,
    } as const
    const gone = { ...lead, id: 2_000_000_000 }
    await expect(
      reportsAs(gone, { access }).savePlan({
        chapterId: chapter.id,
        basedOn: null,
        answers: planOf(),
      }),
    ).rejects.not.toMatchObject(conflict)
    expect(await prisma.chapterPlan.count({ where: { nationalChapterId: chapter.id } })).toBe(0)
  })
})

describe('a quarterly report', () => {
  it('is saved as a draft, submitted, and corrected without losing when it was sent', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter, { name: 'Lea Lead' }))
    const at = { chapterId: chapter.id, quarter: Q4 }
    const read = () => lead.report(at)
    expect(await read()).toMatchObject({
      quarter: { key: Q4, ended: false, dueDate: new Date('2027-01-07T00:00:00Z') },
      status: { state: 'not_started', late: false },
      report: null,
    })

    await lead.saveReport({
      ...at,
      basedOn: null,
      submit: false,
      answers: reportOf({ attendees: 80, mediaHits: 0, estimated: ['attendees', 'publicEvents'] }),
    })
    const draft = await read()
    expect(draft).toMatchObject({
      status: { state: 'draft', late: false },
      report: { attendees: 80, mediaHits: 0, publicEvents: null, estimated: ['attendees'] },
    })
    expect(draft.report?.submittedAt).toBeNull()

    const sent = new Date('2027-01-05T09:00:00Z')
    vi.setSystemTime(sent)
    await lead.saveReport({
      ...at,
      basedOn: draft.report!.updatedAt,
      submit: true,
      answers: reportOf({ attendees: 90 }),
    })
    const submitted = await read()
    expect(submitted).toMatchObject({
      status: { state: 'submitted', late: false },
      report: { attendees: 90, submittedAt: sent, submittedBy: { name: 'Lea Lead' } },
    })

    // Past the deadline: a correction, even one sent as a submission, does not make it late.
    for (const [day, submit] of [
      ['2027-01-20T09:00:00Z', false],
      ['2027-01-21T09:00:00Z', true],
    ] as const) {
      const { report } = await read()
      vi.setSystemTime(new Date(day))
      await lead.saveReport({
        ...at,
        basedOn: report!.updatedAt,
        submit,
        answers: reportOf({ attendees: 95 }),
      })
      expect(await read()).toMatchObject({
        status: { state: 'submitted', late: false },
        report: { attendees: 95, submittedAt: sent, updatedAt: new Date(day) },
      })
    }
  })

  it('may be partial, but not empty', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const send = (answers: ReportInput) =>
      lead.saveReport({ chapterId: chapter.id, quarter: Q3, basedOn: null, submit: true, answers })
    await expect(send(reportOf({ wentWell: '  ' }))).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Answer at least one question before submitting',
    })
    await send(reportOf({ publicEvents: 0 }))
    const { quarters } = await lead.forChapter({ chapterId: chapter.id })
    expect(quarters.map((q) => [q.key, q.status])).toEqual([
      [Q4, { state: 'not_started', late: false }],
      [Q3, { state: 'submitted', late: true }],
    ])
  })

  it('is not started while every answer is blank', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const at = { chapterId: chapter.id, quarter: Q3 }
    const states = async () => {
      const overview = await reportsAs(await createAdmin()).overview({ quarter: Q3 })
      const { quarters } = await lead.forChapter({ chapterId: chapter.id })
      return [
        (await lead.report(at)).status.state,
        quarters.find((q) => q.key === Q3)?.status.state,
        overview.chapters.find((c) => c.id === chapter.id)?.status.state,
      ]
    }
    const save = (basedOn: Date | null, answers: ReportInput) =>
      lead.saveReport({ ...at, basedOn, submit: false, answers })
    const { updatedAt } = await save(null, reportOf())
    expect(await states()).toEqual(['not_started', 'not_started', 'not_started'])
    await save(updatedAt, reportOf({ mediaHits: 0 }))
    expect(await states()).toEqual(['draft', 'draft', 'draft'])
  })

  it('waits for the quarter to end before it can be submitted', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const at = { chapterId: chapter.id, quarter: Q4 }
    const submit = () =>
      lead.saveReport({ ...at, basedOn: null, submit: true, answers: reportOf({ mediaHits: 1 }) })
    vi.setSystemTime(new Date('2026-12-31T23:59:59Z'))
    await expect(submit()).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'This quarter has not ended yet. Save a draft and submit it when it has.',
    })
    expect((await lead.report(at)).report).toBeNull()
    vi.setSystemTime(new Date('2027-01-01T00:00:00Z'))
    await submit()
    expect((await lead.report(at)).status.state).toBe('submitted')
  })

  it('cannot be emptied once submitted, though a draft can', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const save = async (quarter: string, submit: boolean, answers: ReportInput) => {
      const at = { chapterId: chapter.id, quarter }
      const basedOn = (await lead.report(at)).report?.updatedAt ?? null
      return lead.saveReport({ ...at, basedOn, submit, answers })
    }
    await save(Q3, true, reportOf({ mediaHits: 1 }))
    await save(Q4, false, reportOf({ mediaHits: 1 }))
    await expect(save(Q3, false, reportOf())).rejects.toMatchObject({
      message: 'A submitted report needs at least one answer',
    })
    expect(await save(Q4, false, reportOf())).toMatchObject({ message: 'Report saved' })
  })

  it('refuses a stale submission, and leaves the report a draft', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const at = { chapterId: chapter.id, quarter: Q3 }
    await lead.saveReport({
      ...at,
      basedOn: null,
      submit: false,
      answers: reportOf({ mediaHits: 2 }),
    })
    await expect(
      lead.saveReport({
        ...at,
        basedOn: LONG_AGO,
        submit: true,
        answers: reportOf({ mediaHits: 1 }),
      }),
    ).rejects.toMatchObject(conflict)
    expect((await lead.report(at)).status.state).toBe('draft')
  })

  it('has no page for a quarter outside those reported on', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    for (const quarter of ['2026-Q2', '2027-Q1', 'x']) {
      const at = { chapterId: chapter.id, quarter }
      await expect(lead.report(at)).rejects.toMatchObject(notFound)
      await expect(
        lead.saveReport({ ...at, basedOn: null, submit: false, answers: reportOf() }),
      ).rejects.toMatchObject(notFound)
    }
  })
})

describe('how a chapter works', () => {
  it('is filled in by the lead, then changed by a deputy', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter, { name: 'Lea Lead' }))
    const deputy = reportsAs(await createChapterDeputy(chapter, { name: 'Dee Deputy' }))
    const chapterId = chapter.id
    const before = await lead.tools({ chapterId })
    expect(before).toMatchObject({ updatedAt: null, updatedBy: null, chapter: { canEdit: true } })
    expect(before.tools.map((t) => t.answer)).toEqual(PURPOSES.map(() => null))

    const { updatedAt } = await lead.saveTools({
      chapterId,
      basedOn: null,
      answers: toolsOf({
        documents: using('google_drive', { link: 'https://drive.example.org/x', note: ' Ask ' }),
        chat: using('signal'),
        newsletter: using('nothing_yet', { link: 'https://example.org' }),
      }),
    })
    const answers = async () =>
      Object.fromEntries(
        (await deputy.tools({ chapterId })).tools.map((t) => [t.purpose, t.answer]),
      )
    expect(await answers()).toMatchObject({
      documents: { tool: 'google_drive', link: 'https://drive.example.org/x', note: 'Ask' },
      chat: { tool: 'signal', link: null },
      newsletter: { tool: 'nothing_yet', link: null },
      website: null,
    })

    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
    await deputy.saveTools({
      chapterId,
      basedOn: updatedAt,
      answers: toolsOf({ website: using('other', { otherName: 'Hugo' }) }),
    })
    expect(await answers()).toMatchObject({
      documents: null,
      website: { tool: 'other', otherName: 'Hugo' },
    })
    expect(await lead.tools({ chapterId })).toMatchObject({ updatedBy: { name: 'Dee Deputy' } })
  })

  it('refuses a save from a copy someone else has since changed', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const chapterId = chapter.id
    const save = (basedOn: Date | null, answers: ToolsInput) =>
      lead.saveTools({ chapterId, basedOn, answers })
    const first = await save(null, toolsOf({ chat: using('signal') }))
    await expect(save(null, toolsOf({ chat: using('slack') }))).rejects.toMatchObject(conflict)
    expect(await save(first.updatedAt, toolsOf())).toMatchObject({ updatedAt: null })
    await expect(save(first.updatedAt, toolsOf())).rejects.toMatchObject(conflict)

    const both = await Promise.allSettled([
      save(null, toolsOf({ chat: using('signal') })),
      save(null, toolsOf({ chat: using('slack') })),
    ])
    expect(both.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected'])
  })

  it('takes no invite link, for chat or anything else', async () => {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    for (const answers of [
      toolsOf({ chat: using('signal', { link: 'https://signal.group/#abc' }) }),
      toolsOf({ chat: using('discord', { link: 'https://example.org' }) }),
      toolsOf({ events: using('luma', { link: 'https://chat.whatsapp.com/abc' }) }),
      toolsOf({ website: using('wix', { note: 'or join discord.gg/abc' }) }),
    ]) {
      await expect(
        lead.saveTools({ chapterId: chapter.id, basedOn: null, answers }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    }
    expect(await prisma.chapterTool.count({ where: { nationalChapterId: chapter.id } })).toBe(0)
  })
})

describe('who may read and write', () => {
  /** A chapter with a plan, a submitted report and its tools, and every call that could reach them. */
  async function filledIn() {
    const chapter = await oldChapter()
    const lead = reportsAs(await createChapterLead(chapter))
    const chapterId = chapter.id
    await lead.savePlan({ chapterId, basedOn: null, answers: planOf({ risks: 'Secret risk' }) })
    await lead.saveReport({
      chapterId,
      quarter: Q3,
      basedOn: null,
      submit: true,
      answers: reportOf({ wentWell: 'Secret win' }),
    })
    const { updatedAt: toolsAt } = await lead.saveTools({
      chapterId,
      basedOn: null,
      answers: toolsOf({ chat: using('signal', { note: 'Secret note' }) }),
    })
    const { updatedAt: planAt } = (await lead.plan({ chapterId })).plan!
    const { updatedAt: reportAt } = (await lead.report({ chapterId, quarter: Q3 })).report!
    const reads = (c: Client) => [
      () => c.forChapter({ chapterId }),
      () => c.plan({ chapterId }),
      () => c.report({ chapterId, quarter: Q3 }),
      () => c.tools({ chapterId }),
    ]
    const writes = (c: Client) => [
      () => c.saveTools({ chapterId, basedOn: toolsAt, answers: toolsOf() }),
      () => c.savePlan({ chapterId, basedOn: planAt, answers: planOf({ risks: 'Changed' }) }),
      () =>
        c.saveReport({
          chapterId,
          quarter: Q3,
          basedOn: reportAt,
          submit: true,
          answers: reportOf({ wentWell: 'Changed' }),
        }),
      () =>
        c.saveReport({
          chapterId,
          quarter: Q4,
          basedOn: null,
          submit: false,
          answers: reportOf(),
        }),
    ]
    const global = (c: Client) => [
      () => c.overview({}),
      () => c.overview({ quarter: Q3 }),
      () => c.exportCsv({ quarter: Q3 }),
    ]
    const unchanged = async () => {
      expect((await lead.plan({ chapterId })).plan?.risks).toBe('Secret risk')
      expect((await lead.report({ chapterId, quarter: Q3 })).report?.wentWell).toBe('Secret win')
      expect((await lead.report({ chapterId, quarter: Q4 })).report).toBeNull()
      const { tools } = await lead.tools({ chapterId })
      expect(tools.find((t) => t.purpose === 'chat')?.answer?.note).toBe('Secret note')
    }
    return { chapter, reads, writes, global, unchanged }
  }

  it('gives everyone without a chapter to run nothing at all', async () => {
    const { chapter, reads, writes, global, unchanged } = await filledIn()
    const adminAsVolunteer = withoutAdminRights(await createAdmin())
    const outsiders: [string, Client, object][] = [
      ['signed out', anon().admin.chapterReports, { code: 'UNAUTHORIZED' }],
      ['member', reportsAs(await createMember(chapter)), forbidden],
      ['pool member', reportsAs(await createVolunteer()), forbidden],
      ['coordinator', reportsAs(await createCoordinator(chapter)), forbidden],
      [
        'admin viewing as a volunteer',
        reportsAs(adminAsVolunteer, { viewingAsVolunteer: true }),
        forbidden,
      ],
    ]
    for (const [who, client, refusal] of outsiders) {
      for (const call of [...reads(client), ...writes(client), ...global(client)]) {
        await expect(call(), `${who}: ${call}`).rejects.toMatchObject(refusal)
      }
    }
    await unchanged()
  })

  it("hides a chapter from another chapter's lead and deputy, and the overview from both", async () => {
    const { reads, writes, global, unchanged } = await filledIn()
    const other = await oldChapter()
    for (const staff of [await createChapterLead(other), await createChapterDeputy(other)]) {
      const client = reportsAs(staff)
      for (const call of [...reads(client), ...writes(client)]) {
        await expect(call(), String(call)).rejects.toMatchObject(notFound)
      }
      for (const call of global(client)) {
        await expect(call(), String(call)).rejects.toMatchObject(forbidden)
      }
    }
    await unchanged()
  })

  it('stops a lead who has been replaced', async () => {
    const chapter = await oldChapter()
    const former = reportsAs(await createChapterLead(chapter))
    await createChapterLead(chapter)
    await expect(former.plan({ chapterId: chapter.id })).rejects.toMatchObject(forbidden)
  })

  it('lets a global admin read every chapter, and write only to one they help run', async () => {
    const { reads, writes, unchanged } = await filledIn()
    const admin = await createAdmin()
    const client = reportsAs(admin)
    for (const call of reads(client)) {
      expect(await call()).toMatchObject({ chapter: { canEdit: false } })
    }
    for (const call of writes(client)) await expect(call()).rejects.toMatchObject(forbidden)
    await unchanged()
    await expect(client.plan({ chapterId: 999_999 })).rejects.toMatchObject(notFound)

    const own = await oldChapter()
    await prisma.volunteer.update({
      where: { id: admin.id },
      data: { nationalChapterId: own.id },
    })
    await prisma.nationalChapter.update({ where: { id: own.id }, data: { leadId: admin.id } })
    await client.savePlan({ chapterId: own.id, basedOn: null, answers: planOf({ risks: 'Mine' }) })
    expect(await client.plan({ chapterId: own.id })).toMatchObject({
      chapter: { canEdit: true },
      plan: { risks: 'Mine' },
    })
  })
})

describe('the overview', () => {
  it('shows who has reported and who is late, and totals only what was submitted', async () => {
    const admin = reportsAs(await createAdmin())
    const [sent, partial, drafted, silent] = [
      await oldChapter(),
      await oldChapter(),
      await oldChapter(),
      await oldChapter(),
    ]
    const opened = await createChapter({ createdAt: NOW })
    const before = await admin.overview({ quarter: Q3 })
    const save = async (chapter: typeof sent, submit: boolean, answers: Partial<ReportInput>) =>
      reportsAs(await createChapterLead(chapter)).saveReport({
        chapterId: chapter.id,
        quarter: Q3,
        basedOn: null,
        submit,
        answers: reportOf(answers),
      })
    vi.setSystemTime(new Date('2026-10-05T12:00:00Z'))
    await save(sent, true, {
      attendees: 100,
      mediaHits: 2,
      wentWell: '=HYPERLINK("http://x")',
      anythingElse: 'Line one\nline "two"',
    })
    vi.setSystemTime(NOW)
    await save(partial, true, { attendees: 50, estimated: ['attendees'] })
    await save(drafted, false, { attendees: 7000, wentWell: 'Unfinished thought' })
    await reportsAs(await createChapterDeputy(sent)).savePlan({
      chapterId: sent.id,
      basedOn: null,
      answers: planOf({ missionFit: 'Here' }),
    })

    await reportsAs(await createChapterDeputy(partial)).saveTools({
      chapterId: partial.id,
      basedOn: null,
      answers: toolsOf({ chat: using('signal'), website: using('nothing_yet') }),
    })

    const overview = await admin.overview({})
    expect(overview.quarter.key).toBe(Q3)
    expect(overview.quarters.map((q) => q.key)).toEqual([Q4, Q3])
    const row = (id: number) => overview.chapters.find((c) => c.id === id)
    expect(row(sent.id)).toMatchObject({
      planUpdatedAt: NOW,
      status: { state: 'submitted', late: false },
      submittedAt: new Date('2026-10-05T12:00:00Z'),
    })
    expect(row(partial.id)).toMatchObject({
      planUpdatedAt: null,
      status: { state: 'submitted', late: true },
    })
    expect(row(drafted.id)).toMatchObject({
      status: { state: 'draft', late: true },
      submittedAt: null,
    })
    expect(row(silent.id)).toMatchObject({ status: { state: 'not_started', late: true } })
    const labels = PURPOSES.map((p) => p.label)
    expect(row(partial.id)?.toolGaps).toEqual({
      nothingYet: ['Website'],
      notAnswered: labels.filter((l) => l !== 'Chat' && l !== 'Website'),
    })
    expect(row(silent.id)?.toolGaps).toEqual({ nothingYet: [], notAnswered: labels })
    expect(row(opened.id)).toMatchObject({ status: { state: 'not_expected', late: false } })

    const total = (o: typeof overview, key: string) => o.totals.find((t) => t.key === key)!
    expect(overview.submittedCount).toBe(before.submittedCount + 2)
    expect(total(overview, 'attendees')).toMatchObject({
      total: total(before, 'attendees').total + 150,
      given: total(before, 'attendees').given + 2,
      estimated: true,
    })
    expect(total(overview, 'mediaHits')).toMatchObject({
      total: total(before, 'mediaHits').total + 2,
      given: total(before, 'mediaHits').given + 1,
      estimated: false,
    })

    const csv = await admin.exportCsv({ quarter: Q3 })
    expect(csv.startsWith('\uFEFFChapter,Quarter,Plan last updated,Report status')).toBe(true)
    expect(csv).toContain(
      `${sent.name},2026-Q3,2026-12-10,Submitted,2026-10-05,,100,,,,,2,,,,"'=HYPERLINK(""http://x"")",,,"Line one\nline ""two""",,`,
    )
    expect(csv).toContain(
      `${partial.name},2026-Q3,,Submitted late,2026-12-10,,50,,,,,,,,Total attendees,,,,,Website`,
    )
    expect(csv).toContain(`${drafted.name},2026-Q3,,Late: draft,,`)
    expect(csv).toMatch(new RegExp(`${partial.name},.*,Website,Documents; Tasks and projects;`))
    expect(csv).not.toContain('Unfinished thought')
    expect(csv).not.toContain('7000')
    expect(csv).toContain(`${opened.name},2026-Q3,,Not expected,`)
  })

  it('has nothing for a quarter outside those reported on', async () => {
    const admin = reportsAs(await createAdmin())
    await expect(admin.overview({ quarter: '2020-Q1' })).rejects.toMatchObject(notFound)
    await expect(admin.exportCsv({ quarter: '2020-Q1' })).rejects.toMatchObject(notFound)
  })
})
