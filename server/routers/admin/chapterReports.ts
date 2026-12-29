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
  changedAnswers,
  hasAnyAnswer,
  planSaysSomething,
  reportStatus,
  reportStatusLabel,
  type PlanAnswers,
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

/** An id no larger than its column holds. */
const id = z
  .number()
  .int()
  .max(2 ** 31 - 1)
const chapterInput = z.object({ chapterId: id })
const reportInput = chapterInput.extend({ quarter: z.string() })
/** When the copy being saved was last updated, or null for a form nobody has saved yet. */
const basedOn = z.date().nullable()

const planInput = chapterInput.extend({ basedOn, answers: PlanAnswersSchema })

const selectOf = <K extends string>(questions: readonly { key: K }[]) =>
  Object.fromEntries(questions.map((q) => [q.key, true])) as Record<K, true>

const lastEdit = { updatedAt: true, updatedBy: { select: { name: true } } } as const
const planSelect = { ...selectOf(PLAN_QUESTIONS), ...lastEdit, id: true, publishedAt: true }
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

/** Has other changes to a chapter's plan or tools wait until `tx` ends, so what it reads stays true. */
const lockChapter = (tx: Prisma.TransactionClient, chapterId: number) =>
  tx.$queryRaw`SELECT id FROM national_chapters WHERE id = ${chapterId} FOR UPDATE`

/** A chapter's current plan and the draft of its next one, each null where there is none. */
async function plansOf(tx: Pick<Prisma.TransactionClient, 'chapterPlan'>, chapterId: number) {
  const where = { nationalChapterId: chapterId }
  const current = await tx.chapterPlan.findFirst({
    where: { ...where, publishedAt: { not: null } },
    orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
    select: planSelect,
  })
  const draft = await tx.chapterPlan.findFirst({
    where: { ...where, publishedAt: null },
    select: planSelect,
  })
  return { current, draft }
}

/**
 * Runs a change to a chapter's plan, unless someone has changed it since the caller's copy:
 * `basedOn` is when the draft was last saved or, with no draft, when the current plan was
 * published.
 */
function changePlan<T>(
  chapterId: number,
  basedOn: Date | null,
  change: (tx: Prisma.TransactionClient, plans: Awaited<ReturnType<typeof plansOf>>) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    await lockChapter(tx, chapterId)
    const plans = await plansOf(tx, chapterId)
    const latest = plans.draft ?? plans.current
    if (latest?.updatedAt.getTime() !== basedOn?.getTime()) throw changedMeanwhile()
    return change(tx, plans)
  })
}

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

/** A plan's draft as it is counted: a blank one is under way only if it would clear a plan. */
const startedDraft = <D extends PlanAnswers>(
  draft: D | null | undefined,
  current: PlanAnswers | null | undefined,
) => (draft && (planSaysSomething(draft) || (current && planSaysSomething(current))) ? draft : null)

/** Every chapter's standing for one quarter, and what the submitted reports add up to. */
async function overviewOf(quarter: Quarter, now: Date) {
  const drafts = await prisma.chapterPlan.findMany({
    where: { publishedAt: null },
    select: { ...planSelect, nationalChapterId: true },
  })
  const chapters = await prisma.nationalChapter.findMany({
    orderBy: { name: 'asc' },
    select: {
      id: true,
      name: true,
      createdAt: true,
      plans: {
        where: { publishedAt: { not: null } },
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        take: 1,
        select: planSelect,
      },
      tools: { select: { purpose: true, tool: true } },
      reports: { where: quarter, select: reportSelect },
    },
  })
  const rows = chapters.map(({ reports: [report], plans: [plan], tools, ...chapter }) => ({
    id: chapter.id,
    name: chapter.name,
    planUpdatedAt: plan && planSaysSomething(plan) ? plan.publishedAt : null,
    planDrafted: Boolean(
      startedDraft(
        drafts.find((d) => d.nationalChapterId === chapter.id),
        plan,
      ),
    ),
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
    const plans = await plansOf(prisma, chapter.id)
    const { current } = plans
    const draft = startedDraft(plans.draft, current)
    const reports = await prisma.chapterReport.findMany({
      where: { nationalChapterId: chapter.id },
      select: { ...reportSelect, year: true, quarter: true },
    })
    return {
      chapter,
      plan:
        current && planSaysSomething(current)
          ? { publishedAt: current.publishedAt, updatedBy: current.updatedBy }
          : null,
      /** Whether any version was ever published, even if the last one was empty. */
      published: current !== null,
      draft: draft && { updatedAt: draft.updatedAt, updatedBy: draft.updatedBy },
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

  /** A chapter's current plan, the draft of its next one, and every version published. */
  plan: staffProcedure.input(chapterInput).handler(async ({ input, context }) => {
    const chapter = await readableChapter(context.access, input.chapterId)
    // One snapshot, so that a publish meanwhile shows in all three or in none.
    return prisma.$transaction(
      async (tx) => {
        const history = await tx.chapterPlan.findMany({
          where: { nationalChapterId: chapter.id, publishedAt: { not: null } },
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          select: { id: true, publishedAt: true, updatedBy: { select: { name: true } } },
        })
        return { chapter, ...(await plansOf(tx, chapter.id)), history }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    )
  }),

  /** One version of a chapter's plan, published or the draft. */
  planVersion: staffProcedure
    .input(chapterInput.extend({ versionId: id }))
    .handler(async ({ input, context }) => {
      const chapter = await readableChapter(context.access, input.chapterId)
      const version = await prisma.chapterPlan.findFirst({
        where: { id: input.versionId, nationalChapterId: chapter.id },
        select: planSelect,
      })
      if (!version) throw new ORPCError('NOT_FOUND', { message: 'Version not found' })
      return { chapter, version }
    }),

  /** Saves the chapter's one draft, leaving its current plan as it is. */
  savePlanDraft: staffProcedure.input(planInput).handler(async ({ input, context }) => {
    const chapter = await editableChapter(context.access, input.chapterId)
    const updatedAt = new Date()
    const data = { ...input.answers, updatedById: context.volunteer.id, updatedAt }
    await changePlan(chapter.id, input.basedOn, (tx, { draft }) =>
      draft
        ? tx.chapterPlan.update({ where: { id: draft.id }, data })
        : tx.chapterPlan.create({ data: { nationalChapterId: chapter.id, ...data } }),
    )
    return { message: 'Draft saved', updatedAt }
  }),

  /** Makes these answers the chapter's current plan, using up its draft if it has one. */
  publishPlan: staffProcedure.input(planInput).handler(async ({ input, context }) => {
    const chapter = await editableChapter(context.access, input.chapterId)
    const now = new Date()
    const data = {
      ...input.answers,
      updatedById: context.volunteer.id,
      updatedAt: now,
      publishedAt: now,
    }
    await changePlan(chapter.id, input.basedOn, (tx, { current, draft }) => {
      if (changedAnswers(current, input.answers).length === 0) {
        throw new ORPCError('BAD_REQUEST', {
          message: 'Nothing has changed since the published plan',
        })
      }
      return draft
        ? tx.chapterPlan.update({ where: { id: draft.id }, data })
        : tx.chapterPlan.create({ data: { nationalChapterId: chapter.id, ...data } })
    })
    return { message: 'Plan published' }
  }),

  discardPlanDraft: staffProcedure
    .input(chapterInput.extend({ basedOn }))
    .handler(async ({ input, context }) => {
      const chapter = await editableChapter(context.access, input.chapterId)
      await changePlan(chapter.id, input.basedOn, (tx) =>
        tx.chapterPlan.deleteMany({
          where: { nationalChapterId: chapter.id, publishedAt: null },
        }),
      )
      return { message: 'Draft discarded' }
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
        await lockChapter(tx, nationalChapterId)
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
