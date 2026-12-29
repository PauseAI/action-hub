import { describe, it, expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import { DEFAULT_MAX_STRING } from './input-limits'
import {
  PLAN_QUESTIONS,
  PlanAnswersSchema,
  REPORT_NUMBERS,
  REPORT_TEXTS,
  ReportAnswersSchema,
  changedAnswers,
  hasAnyAnswer,
  reportStatus,
  reportStatusLabel,
} from './chapter-forms'

const blankPlan = Object.fromEntries(PLAN_QUESTIONS.map((q) => [q.key, null]))
const blankReport = {
  ...Object.fromEntries([...REPORT_NUMBERS, ...REPORT_TEXTS].map((q) => [q.key, null])),
  estimated: [],
}

describe('the forms and their tables', () => {
  it('ask one question per answer column', async () => {
    const answerColumns = async (table: string, own: string[]) => {
      const rows = await prisma.$queryRaw<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = ${table}`
      return rows
        .map((r) => r.column_name)
        .filter((c) => !own.includes(c))
        .sort()
    }
    const snake = (key: string) => key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)
    const common = ['id', 'national_chapter_id', 'updated_by_id', 'created_at', 'updated_at']
    expect(PLAN_QUESTIONS.map((q) => snake(q.key)).sort()).toEqual(
      await answerColumns('chapter_plans', [...common, 'published_at']),
    )
    const reportOwn = [...common, 'year', 'quarter', 'estimated', 'submitted_at', 'submitted_by_id']
    expect([...REPORT_NUMBERS, ...REPORT_TEXTS].map((q) => snake(q.key)).sort()).toEqual(
      await answerColumns('chapter_reports', reportOwn),
    )
  })

  it('never ask for more text than any procedure accepts', () => {
    for (const { key, max } of [...PLAN_QUESTIONS, ...REPORT_TEXTS]) {
      expect(max, key).toBeLessThanOrEqual(DEFAULT_MAX_STRING)
    }
  })
})

describe('plan answers', () => {
  it('trims text and stores a blank as null', () => {
    const parsed = PlanAnswersSchema.parse({ ...blankPlan, missionFit: '  Here  ', risks: '   ' })
    expect(parsed).toMatchObject({ missionFit: 'Here', risks: null, assumptions: null })
  })

  it('keeps an answer written as bullets as it was typed', () => {
    const countryContext = '- One\n- Two\n\n- Three\n- Four\n- Five\n- Six'
    const parse = (text: string) =>
      PlanAnswersSchema.safeParse({ ...blankPlan, countryContext: text })
    expect(parse(` ${countryContext}\n`).data?.countryContext).toBe(countryContext)
    expect(parse('x'.repeat(1000)).success).toBe(true)
    expect(parse('x'.repeat(1001)).error?.issues[0].message).toBe(
      'Country context: 1000 characters or fewer',
    )
  })

  it('refuses an answer over its limit', () => {
    const parsed = PlanAnswersSchema.safeParse({ ...blankPlan, risks: 'x'.repeat(1001) })
    expect(parsed.error?.issues[0].message).toBe(
      'What could block progress: 1000 characters or fewer',
    )
  })
})

describe('what changed between two versions of a plan', () => {
  const plan = (answers: object) => PlanAnswersSchema.parse({ ...blankPlan, ...answers })

  it('names each answer added, changed or cleared, in the order asked', () => {
    const before = plan({ missionFit: 'Host', risks: 'Apathy' })
    const after = plan({ missionFit: 'Was host', countryContext: 'Election' })
    expect(changedAnswers(before, after).map((c) => [c.label, c.change])).toEqual([
      ['Why this country', 'changed'],
      ['Country context', 'added'],
      ['What could block progress', 'cleared'],
    ])
    expect(changedAnswers(before, before)).toEqual([])
    expect(changedAnswers(null, plan({}))).toEqual([])
  })
})

describe('report answers', () => {
  it('refuses negative, fractional and absurd numbers', () => {
    for (const attendees of [-1, 1.5, 10_000_001]) {
      expect(ReportAnswersSchema.safeParse({ ...blankReport, attendees }).success).toBe(false)
    }
    expect(ReportAnswersSchema.parse({ ...blankReport, attendees: 0 }).attendees).toBe(0)
  })

  it('marks only the numbers given as estimates', () => {
    const parsed = ReportAnswersSchema.parse({
      ...blankReport,
      attendees: 100,
      estimated: ['mediaHits', 'attendees', 'attendees'],
    })
    expect(parsed.estimated).toEqual(['attendees'])
  })

  it('knows a blank report from one that says something, zero included', () => {
    expect(hasAnyAnswer(ReportAnswersSchema.parse(blankReport))).toBe(false)
    expect(hasAnyAnswer(ReportAnswersSchema.parse({ ...blankReport, mediaHits: 0 }))).toBe(true)
    expect(hasAnyAnswer(ReportAnswersSchema.parse({ ...blankReport, wentWell: 'Lots' }))).toBe(true)
  })
})

describe('report status', () => {
  const q4 = { year: 2026, quarter: 4 }
  const old = { createdAt: new Date('2026-01-01T00:00:00Z') }
  const opened = { createdAt: new Date('2027-01-01T00:00:00Z') }
  const inTime = new Date('2027-01-07T23:59:59Z')
  const tooLate = new Date('2027-01-08T00:00:00Z')
  const label = (...args: Parameters<typeof reportStatus>) =>
    reportStatusLabel(reportStatus(...args))

  it('is late from the end of the seventh day', () => {
    expect(label(q4, old, null, inTime)).toBe('Not started')
    expect(label(q4, old, null, tooLate)).toBe('Late: not started')
    expect(label(q4, old, { submittedAt: null }, inTime)).toBe('Draft')
    expect(label(q4, old, { submittedAt: null }, tooLate)).toBe('Late: draft')
    expect(label(q4, old, { submittedAt: inTime }, tooLate)).toBe('Submitted')
    expect(label(q4, old, { submittedAt: tooLate }, tooLate)).toBe('Submitted late')
  })

  it('expects nothing of a chapter opened once the quarter was over', () => {
    expect(label(q4, opened, null, tooLate)).toBe('Not expected')
    expect(label(q4, opened, { submittedAt: null }, tooLate)).toBe('Draft')
    expect(label(q4, opened, { submittedAt: tooLate }, tooLate)).toBe('Submitted')
  })
})
