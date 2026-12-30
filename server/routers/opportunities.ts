import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { canAdminChapter, isStaff, type ChapterAccess } from '@/lib/chapter-access'
import { compareByDate, isPast, lastDate, nextDate, todayUtc } from '@/lib/opportunities'
import { mayUseOpportunities } from '@/lib/opportunities-launch'
import { AnswerSchema, answerOpportunity, datesOf, NEWEST_FIRST } from '@/lib/opportunities-server'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { OpportunityStatus } from '@/generated/prisma/enums'
import { staffProcedure } from '../procedures'

const GLOBAL_NAME = 'PauseAI Global'

const ANSWERED_BY = {
  chapter: { select: { name: true } },
  respondedBy: { select: { name: true } },
} as const satisfies Prisma.OpportunityResponseInclude

const INCLUDE = {
  countries: {
    select: { country: { select: { code: true, name: true } } },
    orderBy: { country: { name: 'asc' } },
  },
  // Each chapter's latest only.
  responses: { include: ANSWERED_BY, orderBy: NEWEST_FIRST, distinct: ['nationalChapterId'] },
} satisfies Prisma.OpportunityInclude

type Row = Omit<Prisma.OpportunityGetPayload<{ include: typeof INCLUDE }>, 'guide'>

/** Whose an opportunity is, to the chapter the caller runs. */
const RELEVANCE = ['own', 'allChapters', 'other'] as const

const presentAnswer = (
  r: Prisma.OpportunityResponseGetPayload<{ include: typeof ANSWERED_BY }>,
) => ({
  id: r.id,
  chapterId: r.nationalChapterId,
  chapterName: r.chapter?.name ?? GLOBAL_NAME,
  status: r.status,
  note: r.note,
  respondedBy: r.respondedBy?.name ?? null,
  answeredAt: r.createdAt,
})

/** The country of the chapter the caller is lead or deputy of; null for anyone else. */
async function countryRun(access: ChapterAccess): Promise<string | null> {
  if (!isStaff(access) || access.chapterId === null) return null
  const { country } = await prisma.nationalChapter.findUniqueOrThrow({
    where: { id: access.chapterId },
  })
  return country
}

function present(o: Row, country: string | null) {
  const today = todayUtc()
  const dates = datesOf(o)
  const relevance: (typeof RELEVANCE)[number] = o.countries.some((c) => c.country.code === country)
    ? 'own'
    : o.allChapters
      ? 'allChapters'
      : 'other'
  return {
    id: o.id,
    title: o.title,
    summary: o.summary,
    suggestedAction: o.suggestedAction,
    sourceUrl: o.sourceUrl,
    type: o.type,
    importance: o.importance,
    level: o.level,
    allChapters: o.allChapters,
    countries: o.countries.map((c) => c.country),
    ...dates,
    nextDate: nextDate(dates, today),
    past: isPast(dates, today),
    outcomeNote: o.outcomeNote,
    source: o.source,
    externalRef: o.externalRef,
    updatedAt: o.updatedAt,
    relevance,
    /** Every chapter's current answer, PauseAI Global's first. */
    responses: o.responses
      .filter((r) => r.status !== OpportunityStatus.WITHDRAWN)
      .map(presentAnswer)
      .sort(
        (a, b) =>
          Number(a.chapterId !== null) - Number(b.chapterId !== null) ||
          a.chapterName.localeCompare(b.chapterName),
      ),
  }
}

/** Whoever has Opportunities: global admins and, once launched, leads and deputies. */
const opportunityProcedure = staffProcedure.use(({ context, next }) => {
  if (!mayUseOpportunities(context.access)) throw new ORPCError('FORBIDDEN')
  return next({ context })
})

/** Opportunities, for whoever runs a chapter; adding and editing are `admin.opportunities`. */
export const opportunitiesRouter = {
  /**
   * Every opportunity still to come, whichever country it is for: the caller's own country's
   * first, then those for all chapters, then the rest, each soonest first. A global admin who
   * runs no chapter gets them all by date. `past` lists the finished ones, latest first.
   */
  list: opportunityProcedure
    .input(z.object({ past: z.boolean().default(false) }))
    .handler(async ({ input, context }) => {
      const [country, rows, withGuide] = await Promise.all([
        countryRun(context.access),
        prisma.opportunity.findMany({
          omit: { guide: true },
          include: INCLUDE,
          orderBy: { id: 'asc' },
        }),
        prisma.opportunity.findMany({ where: { guide: { not: null } }, select: { id: true } }),
      ])
      const guided = new Set(withGuide.map((o) => o.id))
      const listed = rows
        .map((o) => ({ ...present(o, country), hasGuide: guided.has(o.id) }))
        .filter((o) => o.past === input.past)
      if (input.past) {
        return listed.sort((a, b) => compareByDate(lastDate(b), lastDate(a)))
      }
      const rank = (o: (typeof listed)[number]) =>
        country === null ? 0 : RELEVANCE.indexOf(o.relevance)
      return listed.sort((a, b) => rank(a) - rank(b) || compareByDate(a.nextDate, b.nextDate))
    }),

  getById: opportunityProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const opportunity = await prisma.opportunity.findUnique({
        where: { id: input.id },
        include: INCLUDE,
      })
      if (!opportunity) throw new ORPCError('NOT_FOUND', { message: 'Opportunity not found' })
      const country = await countryRun(context.access)
      return { ...present(opportunity, country), guide: opportunity.guide }
    }),

  /** Every version of every chapter's answer, withdrawn ones included, newest first. */
  answerHistory: opportunityProcedure
    .input(z.object({ opportunityId: z.number().int() }))
    .handler(async ({ input }) => {
      const versions = await prisma.opportunityResponse.findMany({
        where: input,
        include: ANSWERED_BY,
        orderBy: NEWEST_FIRST,
      })
      return versions.map(presentAnswer)
    }),

  /**
   * Answers for a chapter, or for PauseAI Global when `chapterId` is null. `WITHDRAWN` takes the
   * answer back.
   */
  answer: opportunityProcedure.input(AnswerSchema).handler(async ({ input, context }) => {
    if (!canAdminChapter(context.access, input.chapterId)) {
      throw new ORPCError('FORBIDDEN', { message: 'You can only answer for your own chapter' })
    }
    await answerOpportunity(input, context.volunteer.id)
    return { message: 'Your answer is saved' }
  }),
}
