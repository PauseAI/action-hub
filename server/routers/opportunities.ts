import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import type { ApiTokenScope } from '@/lib/api-token-scopes'
import { canAdminChapter, isStaff, type ChapterAccess } from '@/lib/chapter-access'
import { loadAccess } from '@/lib/chapter-access-server'
import { usableConnections } from '@/lib/claude-notices'
import { compareByDate, compareByLabel, lastDay, todayUtc } from '@/lib/opportunities'
import {
  ANSWERED_BY,
  INCLUDE,
  loadOpportunities,
  present,
  presentAnswer,
  RELEVANCE,
} from '@/lib/opportunities-list'
import {
  AnswerSchema,
  answerOpportunity,
  NEWEST_FIRST,
  suggestOpportunity,
  SuggestionSchema,
} from '@/lib/opportunities-server'
import { prisma } from '@/lib/prisma'
import type { Prisma } from '@/generated/prisma/client'
import { OpportunityLevel, OpportunityType } from '@/generated/prisma/enums'
import { canAnswerForGlobal, canManageOpportunities } from '@/lib/permissions'
import { opportunityManagerProcedure, opportunityProcedure } from '../procedures'

/** The country of the chapter the caller is lead or deputy of; null for anyone else. */
async function countryRun(access: ChapterAccess): Promise<string | null> {
  if (!isStaff(access) || access.chapterId === null) return null
  const { country } = await prisma.nationalChapter.findUniqueOrThrow({
    where: { id: access.chapterId },
  })
  return country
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
      const listed = (await loadOpportunities(visibleTo(context), country)).filter(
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
      loadOpportunities({ confirmedAt: { not: null } }, null),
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
  suggestions: opportunityManagerProcedure.handler(() =>
    loadOpportunities({ confirmedAt: null }, null),
  ),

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
