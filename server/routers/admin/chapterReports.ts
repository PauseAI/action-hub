import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { Prisma } from '@/generated/prisma/client'
import { canAdminChapter, staffRoleIn, type ChapterAccess } from '@/lib/chapter-access'
import {
  PLAN_QUESTIONS,
  PlanAnswersSchema,
  REPORT_NUMBERS,
  REPORT_TEXTS,
  ReportAnswersSchema,
  hasAnyAnswer,
  planSaysSomething,
  reportStatus,
  reportStatusLabel,
  type ReportAnswers,
} from '@/lib/chapter-forms'
import { ToolAnswersSchema, purposes, toolGaps } from '@/lib/chapter-tools'
import { spreadsheetText, toCsv } from '@/lib/csv'
import { prisma } from '@/lib/prisma'
import {
  currentReportQuarter,
  findReportQuarter,
  quarterEnd,
  quarterKey,
  quarterLabel,
  reportDueDate,
  reportQuarters,
  type Quarter,
} from '@/lib/quarters'
import { adminProcedure, staffProcedure } from '../../procedures'

const chapterInput = z.object({ chapterId: z.number().int() })
const reportInput = chapterInput.extend({ quarter: z.string() })
/** When the copy being saved was last updated, or null for a form nobody has saved yet. */
const basedOn = z.date().nullable()

const selectOf = <K extends string>(questions: readonly { key: K }[]) =>
  Object.fromEntries(questions.map((q) => [q.key, true])) as Record<K, true>

const lastEdit = { updatedAt: true, updatedBy: { select: { name: true } } } as const
const planSelect = { ...selectOf(PLAN_QUESTIONS), ...lastEdit }
const reportSelect = {
  ...selectOf(REPORT_NUMBERS),
  ...selectOf(REPORT_TEXTS),
  ...lastEdit,
  estimated: true,
  submittedAt: true,
  submittedBy: { select: { name: true } },
}

/** A chapter whose forms the caller may read; any other is not found, as on the chapter page. */
async function readableChapter(access: ChapterAccess, chapterId: number) {
  const chapter = canAdminChapter(access, chapterId)
    ? await prisma.nationalChapter.findUnique({
        where: { id: chapterId },
        select: { id: true, name: true, createdAt: true },
      })
    : null
  if (!chapter) throw new ORPCError('NOT_FOUND', { message: 'Chapter not found' })
  return { ...chapter, canEdit: staffRoleIn(access, chapterId) !== null }
}

/** The same, to write to: a global admin reads every chapter's forms but fills in none. */
async function editableChapter(access: ChapterAccess, chapterId: number) {
  const chapter = await readableChapter(access, chapterId)
  if (!chapter.canEdit) {
    throw new ORPCError('FORBIDDEN', {
      message: "Only the chapter's lead and deputies can fill this in",
    })
  }
  return chapter
}

function requireQuarter(key: string, now: Date): Quarter {
  const quarter = findReportQuarter(key, now)
  if (!quarter) throw new ORPCError('NOT_FOUND', { message: 'No report is due for that quarter' })
  return quarter
}

const describeQuarter = (quarter: Quarter, now: Date) => ({
  key: quarterKey(quarter),
  label: quarterLabel(quarter),
  dueDate: reportDueDate(quarter),
  ended: quarterEnd(quarter) <= now,
})

const changedMeanwhile = () =>
  new ORPCError('CONFLICT', {
    message:
      'Someone else saved this while you were editing. Copy anything you need, then reload to see their version.',
  })

/**
 * Runs a save that must not overwrite one the caller has not seen. `create` makes the first row
 * and `update` changes the row last updated at `basedOn`, returning how many it matched.
 */
async function saveUnlessChanged(
  basedOn: Date | null,
  create: () => Promise<unknown>,
  update: (basedOn: Date) => Promise<{ count: number }>,
): Promise<void> {
  if (basedOn) {
    if ((await update(basedOn)).count === 0) throw changedMeanwhile()
    return
  }
  try {
    await create()
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
      throw changedMeanwhile()
    }
    throw err
  }
}

/** A report as its status sees it: a draft with every answer blank has not been started. */
const startedReport = <R extends Omit<ReportAnswers, 'estimated'> & { submittedAt: Date | null }>(
  report: R | null | undefined,
) => (report && (report.submittedAt || hasAnyAnswer(report)) ? report : null)

/** Every chapter's standing for one quarter, and what the submitted reports add up to. */
async function overviewOf(quarter: Quarter, now: Date) {
  const chapters = await prisma.nationalChapter.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      createdAt: true,
      plan: { select: planSelect },
      tools: { select: { purpose: true, tool: true } },
      reports: { where: quarter, select: reportSelect },
    },
  })
  const rows = chapters.map(({ reports: [report], plan, tools, ...chapter }) => ({
    id: chapter.id,
    name: chapter.name,
    planUpdatedAt: plan && planSaysSomething(plan) ? plan.updatedAt : null,
    toolGaps: toolGaps(tools),
    status: reportStatus(quarter, chapter, startedReport(report), now),
    // A draft is read on its own page; its answers are unfinished, so they count nowhere.
    submitted: report?.submittedAt ? report : null,
  }))
  const reports = rows.flatMap((r) => (r.submitted ? [r.submitted] : []))
  const totals = REPORT_NUMBERS.map(({ key, label }) => {
    const given = reports.filter((r) => r[key] !== null)
    return {
      key,
      label,
      total: given.reduce((sum, r) => sum + (r[key] ?? 0), 0),
      given: given.length,
      estimated: given.some((r) => r.estimated.includes(key)),
    }
  })
  return { rows, totals, submittedCount: reports.length }
}

/** The set forms chapters fill in, and the overview of who has. */
export const adminChapterReportsRouter = {
  /** One chapter's forms: when its plan was last updated, and where each quarter's report is. */
  forChapter: staffProcedure.input(chapterInput).handler(async ({ input, context }) => {
    const now = new Date()
    const chapter = await readableChapter(context.access, input.chapterId)
    const [plan, reports] = await Promise.all([
      prisma.chapterPlan.findUnique({
        where: { nationalChapterId: chapter.id },
        select: planSelect,
      }),
      prisma.chapterReport.findMany({
        where: { nationalChapterId: chapter.id },
        select: { ...reportSelect, year: true, quarter: true },
      }),
    ])
    return {
      chapter,
      plan:
        plan && planSaysSomething(plan)
          ? { updatedAt: plan.updatedAt, updatedBy: plan.updatedBy }
          : null,
      quarters: reportQuarters(now).map((q) => {
        const report = startedReport(
          reports.find((r) => r.year === q.year && r.quarter === q.quarter),
        )
        return {
          ...describeQuarter(q, now),
          status: reportStatus(q, chapter, report, now),
          submittedAt: report?.submittedAt ?? null,
          updatedAt: report?.updatedAt ?? null,
        }
      }),
    }
  }),

  plan: staffProcedure.input(chapterInput).handler(async ({ input, context }) => {
    const chapter = await readableChapter(context.access, input.chapterId)
    const plan = await prisma.chapterPlan.findUnique({
      where: { nationalChapterId: chapter.id },
      select: planSelect,
    })
    return { chapter, plan }
  }),

  savePlan: staffProcedure
    .input(chapterInput.extend({ basedOn, answers: PlanAnswersSchema }))
    .handler(async ({ input, context }) => {
      const chapter = await editableChapter(context.access, input.chapterId)
      const now = new Date()
      const data = { ...input.answers, updatedById: context.volunteer.id, updatedAt: now }
      const where = { nationalChapterId: chapter.id }
      await saveUnlessChanged(
        input.basedOn,
        () => prisma.chapterPlan.create({ data: { ...where, ...data } }),
        (updatedAt) => prisma.chapterPlan.updateMany({ where: { ...where, updatedAt }, data }),
      )
      return { message: 'Plan saved', updatedAt: now }
    }),

  /** What a chapter uses for each purpose, with null for one it has not answered. */
  tools: staffProcedure.input(chapterInput).handler(async ({ input, context }) => {
    const chapter = await readableChapter(context.access, input.chapterId)
    const rows = await prisma.chapterTool.findMany({
      where: { nationalChapterId: chapter.id },
      select: { purpose: true, tool: true, otherName: true, link: true, note: true, ...lastEdit },
      orderBy: { updatedAt: 'desc' },
    })
    return {
      chapter,
      updatedAt: rows[0]?.updatedAt ?? null,
      updatedBy: rows[0]?.updatedBy ?? null,
      tools: purposes.map(({ key }) => {
        const row = rows.find((r) => r.purpose === key)
        return {
          purpose: key,
          answer: row
            ? { tool: row.tool, otherName: row.otherName, link: row.link, note: row.note }
            : null,
        }
      }),
    }
  }),

  /** Saves every answer at once: a purpose left unanswered has no row. */
  saveTools: staffProcedure
    .input(chapterInput.extend({ basedOn, answers: ToolAnswersSchema }))
    .handler(async ({ input, context }) => {
      const chapter = await editableChapter(context.access, input.chapterId)
      const now = new Date()
      const nationalChapterId = chapter.id
      const saved = { nationalChapterId, updatedById: context.volunteer.id, updatedAt: now }
      const rows = purposes.flatMap(({ key }) => {
        const answer = input.answers[key]
        return answer ? [{ ...saved, purpose: key, ...answer }] : []
      })
      await prisma.$transaction(async (tx) => {
        // Saves of one chapter wait for each other, so the check below holds until the write.
        await tx.$queryRaw`SELECT id FROM national_chapters WHERE id = ${nationalChapterId} FOR UPDATE`
        const { _max: last } = await tx.chapterTool.aggregate({
          where: { nationalChapterId },
          _max: { updatedAt: true },
        })
        if (last.updatedAt?.getTime() !== input.basedOn?.getTime()) throw changedMeanwhile()
        await tx.chapterTool.deleteMany({ where: { nationalChapterId } })
        await tx.chapterTool.createMany({ data: rows })
      })
      return { message: 'Saved how you work', updatedAt: rows.length ? now : null }
    }),

  report: staffProcedure.input(reportInput).handler(async ({ input, context }) => {
    const now = new Date()
    const chapter = await readableChapter(context.access, input.chapterId)
    const quarter = requireQuarter(input.quarter, now)
    const report = await prisma.chapterReport.findUnique({
      where: { nationalChapterId_year_quarter: { nationalChapterId: chapter.id, ...quarter } },
      select: reportSelect,
    })
    return {
      chapter,
      quarter: describeQuarter(quarter, now),
      status: reportStatus(quarter, chapter, startedReport(report), now),
      report,
    }
  }),

  /** Saves a report, and with `submit` sends it in. One already submitted stays submitted. */
  saveReport: staffProcedure
    .input(reportInput.extend({ basedOn, submit: z.boolean(), answers: ReportAnswersSchema }))
    .handler(async ({ input, context }) => {
      const now = new Date()
      const chapter = await editableChapter(context.access, input.chapterId)
      const quarter = requireQuarter(input.quarter, now)
      const where = { nationalChapterId: chapter.id, ...quarter }
      if (input.submit && quarterEnd(quarter) > now) {
        throw new ORPCError('BAD_REQUEST', {
          message: 'This quarter has not ended yet. Save a draft and submit it when it has.',
        })
      }
      if (!hasAnyAnswer(input.answers)) {
        if (input.submit) {
          throw new ORPCError('BAD_REQUEST', {
            message: 'Answer at least one question before submitting',
          })
        }
        if (await prisma.chapterReport.count({ where: { ...where, submittedAt: { not: null } } })) {
          throw new ORPCError('BAD_REQUEST', {
            message: 'A submitted report needs at least one answer',
          })
        }
      }
      const by = context.volunteer.id
      const data = { ...input.answers, updatedById: by, updatedAt: now }
      const submission = input.submit ? { submittedAt: now, submittedById: by } : {}
      await saveUnlessChanged(
        input.basedOn,
        () => prisma.chapterReport.create({ data: { ...where, ...data, ...submission } }),
        (updatedAt) =>
          prisma.$transaction(async (tx) => {
            if (input.submit) {
              // Only a first submission sets the time that decides whether it was late.
              await tx.chapterReport.updateMany({
                where: { ...where, updatedAt, submittedAt: null },
                data: { ...submission, updatedAt },
              })
            }
            return tx.chapterReport.updateMany({ where: { ...where, updatedAt }, data })
          }),
      )
      return { message: input.submit ? 'Report submitted' : 'Report saved', updatedAt: now }
    }),

  /** Who has a plan and who has reported, for one quarter: the one being gathered by default. */
  overview: adminProcedure
    .input(z.object({ quarter: z.string().optional() }))
    .handler(async ({ input }) => {
      const now = new Date()
      const quarter = input.quarter ? requireQuarter(input.quarter, now) : currentReportQuarter(now)
      const { rows, totals, submittedCount } = await overviewOf(quarter, now)
      return {
        quarter: describeQuarter(quarter, now),
        quarters: reportQuarters(now).map((q) => describeQuarter(q, now)),
        chapters: rows.map(({ submitted, ...row }) => ({
          ...row,
          submittedAt: submitted?.submittedAt ?? null,
        })),
        totals,
        submittedCount,
      }
    }),

  /** One row per chapter for a quarter, with the answers of the reports submitted. */
  exportCsv: adminProcedure.input(z.object({ quarter: z.string() })).handler(async ({ input }) => {
    const now = new Date()
    const quarter = requireQuarter(input.quarter, now)
    const { rows } = await overviewOf(quarter, now)
    const day = (date: Date | null | undefined) => date?.toISOString().slice(0, 10) ?? null
    const csv = toCsv([
      [
        'Chapter',
        'Quarter',
        'Plan last updated',
        'Report status',
        'Submitted on',
        ...REPORT_NUMBERS.map((q) => q.label),
        'Estimated numbers',
        ...REPORT_TEXTS.map((q) => q.label),
        'Has nothing yet for',
        'Has not said for',
      ],
      ...rows.map(({ name, planUpdatedAt, status, submitted, toolGaps: gaps }) => [
        spreadsheetText(name),
        quarterKey(quarter),
        day(planUpdatedAt),
        reportStatusLabel(status),
        day(submitted?.submittedAt),
        ...REPORT_NUMBERS.map((q) => submitted?.[q.key] ?? null),
        REPORT_NUMBERS.filter((q) => submitted?.estimated.includes(q.key))
          .map((q) => q.label)
          .join('; '),
        ...REPORT_TEXTS.map((q) => spreadsheetText(submitted?.[q.key] ?? null)),
        gaps.nothingYet.join('; '),
        gaps.notAnswered.join('; '),
      ]),
    ])
    // Excel reads a CSV as UTF-8 only with the byte order mark.
    return `\uFEFF${csv}`
  }),
}
