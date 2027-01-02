import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import type { ApiTokenScope } from '@/lib/api-token-scopes'
import { canAdminChapter, isStaff, type ChapterAccess } from '@/lib/chapter-access'
import { loadAccess } from '@/lib/chapter-access-server'
import { usableConnections } from '@/lib/claude-notices'
import {
  compareByDate,
  compareByLabel,
  isCommentMoment,
  isNew,
  isPast,
  isUrgent,
  keyDate,
  labelOf,
  lastDay,
  todayUtc,
} from '@/lib/opportunities'
import {
  AnswerSchema,
  answerOpportunity,
  datesOf,
  GLOBAL_NAME,
  NEWEST_FIRST,
  suggestOpportunity,
  SuggestionSchema,
} from '@/lib/opportunities-server'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { OpportunityLevel, OpportunityStatus, OpportunityType } from '@/generated/prisma/enums'
import { canAnswerForGlobal, canManageOpportunities } from '@/lib/permissions'
import { opportunityManagerProcedure, opportunityProcedure } from '../procedures'

const ANSWERED_BY = {
  chapter: { select: { name: true } },
  respondedBy: { select: { name: true } },
} as const satisfies Prisma.OpportunityResponseInclude

const INCLUDE = {
  countries: {
    select: { country: { select: { code: true, name: true, region: true } } },
    orderBy: { country: { name: 'asc' } },
  },
  suggestedBy: { select: { name: true } },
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
  link: r.link,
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
  const ruled = { ...o, ...dates }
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
    keyDate: keyDate(ruled, today),
    past: isPast(ruled, today),
    urgent: isUrgent(ruled, today),
    label: labelOf(ruled, today),
    commentMoment: isCommentMoment(ruled),
    isNew: isNew(o.confirmedAt, new Date()),
    /** Null while a chapter's suggestion waits to be confirmed. */
    confirmedAt: o.confirmedAt,
    /** The chapter that suggested it. */
    suggestedBy: o.suggestedBy?.name ?? null,
    accessPoints: o.accessPoints,
    sharedDraftPlanned: o.sharedDraftPlanned,
    sharedDraftUrl: o.sharedDraftUrl,
    noGuideNeeded: o.noGuideNeeded,
    outcomeNote: o.outcomeNote,
    source: o.source,
    externalRef: o.externalRef,
    createdAt: o.createdAt,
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

type Caller = { volunteer: { id: number }; access: ChapterAccess }

/**
 * The opportunities the caller may know of. A comment moment is PauseAI Global's alone, and a
 * suggestion is its own chapter's until it is confirmed; whoever manages them sees them all.
 */
function visibleTo({ volunteer, access }: Caller): Prisma.OpportunityWhereInput {
  if (canManageOpportunities({ id: volunteer.id, access })) return {}
  return {
    NOT: {
      type: OpportunityType.MEDIA,
      level: OpportunityLevel.GLOBAL,
      allChapters: false,
      countries: { none: {} },
    },
    OR: [{ confirmedAt: { not: null } }, { suggestedByChapterId: access.chapterId ?? -1 }],
  }
}

/** Refuses an opportunity the caller may not know of, as if it did not exist. */
async function assertVisible(caller: Caller, id: number) {
  if (!(await prisma.opportunity.count({ where: { AND: [{ id }, visibleTo(caller)] } }))) {
    throw new ORPCError('NOT_FOUND', { message: 'Opportunity not found' })
  }
}

/** The opportunities `where` picks out, as a list shows them. */
async function load(where: Prisma.OpportunityWhereInput, country: string | null) {
  const [rows, withGuide] = await Promise.all([
    prisma.opportunity.findMany({
      where,
      omit: { guide: true },
      include: INCLUDE,
      orderBy: { id: 'asc' },
    }),
    prisma.opportunity.findMany({ where: { guide: { not: null } }, select: { id: true } }),
  ])
  const guided = new Set(withGuide.map((o) => o.id))
  return rows.map((o) => ({ ...present(o, country), hasGuide: guided.has(o.id) }))
}

/** Opportunities, for whoever runs a chapter; adding and editing are `admin.opportunities`. */
export const opportunitiesRouter = {
  /**
   * Every opportunity still to come, whichever country it is for: the caller's own country's
   * first, then those for all chapters, then the rest, each by label and key date. Whoever
   * runs no chapter gets one list. `past` lists the finished ones, latest first; null lists both.
   */
  list: opportunityProcedure
    .input(z.object({ past: z.boolean().nullable().default(false) }))
    .handler(async ({ input, context }) => {
      const country = await countryRun(context.access)
      const listed = (await load(visibleTo(context), country)).filter(
        (o) => input.past === null || o.past === input.past,
      )
      if (input.past) {
        const today = todayUtc()
        return listed.sort((a, b) => compareByDate(lastDay(b, today), lastDay(a, today)))
      }
      const rank = (o: (typeof listed)[number]) =>
        country === null ? 0 : RELEVANCE.indexOf(o.relevance)
      return listed.sort((a, b) => rank(a) - rank(b) || compareByLabel(a, b))
    }),

  getById: opportunityProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const opportunity = await prisma.opportunity.findFirst({
        where: { AND: [{ id: input.id }, visibleTo(context)] },
        include: INCLUDE,
      })
      if (!opportunity) throw new ORPCError('NOT_FOUND', { message: 'Opportunity not found' })
      const country = await countryRun(context.access)
      return { ...present(opportunity, country), guide: opportunity.guide }
    }),

  /** Every version of every chapter's answer, withdrawn ones included, newest first. */
  answerHistory: opportunityProcedure
    .input(z.object({ opportunityId: z.number().int() }))
    .handler(async ({ input, context }) => {
      await assertVisible(context, input.opportunityId)
      const versions = await prisma.opportunityResponse.findMany({
        where: input,
        include: ANSWERED_BY,
        orderBy: NEWEST_FIRST,
      })
      return versions.map(presentAnswer)
    }),

  /**
   * What the list cannot say about how Opportunities is going: the chapters whose country no
   * current one names, and when each Claude or token that can add one last connected.
   */
  health: opportunityManagerProcedure.handler(async () => {
    const now = new Date()
    const canSave = { scopes: { has: 'opportunities:write' satisfies ApiTokenScope } }
    const [all, chapters, connections, tokens] = await Promise.all([
      load({ confirmedAt: { not: null } }, null),
      prisma.nationalChapter.findMany({
        select: { name: true, country: true },
        orderBy: { name: 'asc' },
      }),
      prisma.claudeConnection.findMany({
        where: { ...canSave, ...usableConnections(now) },
        select: { id: true, lastUsedAt: true, volunteer: true },
        orderBy: { id: 'asc' },
      }),
      prisma.apiToken.findMany({
        where: { ...canSave, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
        select: { id: true, lastUsedAt: true, volunteer: true },
        orderBy: { id: 'asc' },
      }),
    ])
    const named = new Set(all.filter((o) => !o.past).flatMap((o) => o.countries.map((c) => c.code)))
    // By owner, as what someone called a token is theirs alone to read.
    const scans = [
      ...connections.map(({ volunteer: { name }, ...c }) => ({
        key: `claude-${c.id}`,
        name: `${name}'s Claude`,
        lastConnected: c.lastUsedAt,
      })),
      ...tokens.map(({ volunteer: { name }, ...t }) => ({
        key: `token-${t.id}`,
        name: `An API token of ${name}`,
        lastConnected: t.lastUsedAt,
      })),
    ]
    // Whose owner may still add one: the server refuses any other, however long it lasts.
    const allowed = await Promise.all(
      [...connections, ...tokens].map(
        async ({ volunteer }) =>
          !volunteer.suspendedAt &&
          !volunteer.deletedAt &&
          canManageOpportunities({ id: volunteer.id, access: await loadAccess(volunteer) }),
      ),
    )
    return {
      idleChapters: chapters.filter((c) => !named.has(c.country)).map((c) => c.name),
      scans: scans.filter((_, i) => allowed[i]),
    }
  }),

  /** Every suggestion waiting to be confirmed, oldest first, those whose date has gone included. */
  suggestions: opportunityManagerProcedure.handler(() => load({ confirmedAt: null }, null)),

  /** Suggests one for the country the caller runs, for PauseAI Global to confirm. */
  suggest: opportunityProcedure.input(SuggestionSchema).handler(({ input, context }) => {
    const { access, volunteer } = context
    if (!isStaff(access) || access.chapterId === null) throw new ORPCError('FORBIDDEN')
    return suggestOpportunity(input, access.chapterId, volunteer.id)
  }),

  /**
   * Answers for a chapter, or for PauseAI Global when `chapterId` is null. `WITHDRAWN` takes the
   * answer back.
   */
  answer: opportunityProcedure.input(AnswerSchema).handler(async ({ input, context }) => {
    const allowed =
      input.chapterId === null
        ? canAnswerForGlobal({ id: context.volunteer.id, access: context.access })
        : canAdminChapter(context.access, input.chapterId)
    if (!allowed) {
      throw new ORPCError('FORBIDDEN', { message: 'You can only answer for your own chapter' })
    }
    await assertVisible(context, input.opportunityId)
    await answerOpportunity(input, context.volunteer.id)
    return { message: 'Your answer is saved' }
  }),
}
