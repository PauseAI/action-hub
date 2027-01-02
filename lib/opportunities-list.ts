import type { Prisma } from '@/generated/prisma/client'
import { OpportunityStatus } from '@/generated/prisma/enums'
import {
  isCommentMoment,
  isNew,
  isPast,
  isUrgent,
  keyDate,
  labelOf,
  todayUtc,
} from './opportunities'
import { datesOf, GLOBAL_NAME, NEWEST_FIRST } from './opportunities-server'
import { prisma } from './prisma'

export const ANSWERED_BY = {
  chapter: { select: { name: true } },
  respondedBy: { select: { name: true } },
} as const satisfies Prisma.OpportunityResponseInclude

export const INCLUDE = {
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
export const RELEVANCE = ['own', 'allChapters', 'other'] as const

export const presentAnswer = (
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

/** An opportunity as pages and emails read it, to someone who runs a chapter in `country`. */
export function present(o: Row, country: string | null) {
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

/** The opportunities `where` picks out, as a list shows them. */
export async function loadOpportunities(
  where: Prisma.OpportunityWhereInput,
  country: string | null = null,
) {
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
