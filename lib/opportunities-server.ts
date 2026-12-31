import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import {
  AccessPoint,
  OpportunityImportance,
  OpportunityLevel,
  OpportunityStatus,
  OpportunityType,
  type OpportunitySource,
} from '@/generated/prisma/enums'
import { fromDateInputValue, toDateInputValue } from './format-date'
import { LONGER_FIELDS } from './input-limits'
import { prisma } from './prisma'
import { isHttpUrl } from './url'

type Tx = Prisma.TransactionClient

const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => v || null)
const day = z.iso.date('Give the date as yyyy-mm-dd').nullable().default(null)

const link = optionalText(2000).refine((url) => url === null || isHttpUrl(url), {
  message: 'Give the full link, starting with https://',
})

const FIELDS = z.object({
  title: z.string().trim().min(1, 'Give it a title').max(200),
  summary: z.string().trim().min(1, 'Say what it is').max(LONGER_FIELDS.summary),
  suggestedAction: optionalText(2000),
  guide: optionalText(LONGER_FIELDS.guide),
  sourceUrl: link,
  type: z.enum(OpportunityType),
  importance: z.enum(OpportunityImportance),
  level: z.enum(OpportunityLevel),
  allChapters: z.boolean().default(false),
  /** Codes from the Country table. */
  countries: z.array(z.string()).transform((codes) => [...new Set(codes)]),
  actionDeadline: day,
  eventStart: day,
  eventEnd: day,
  outcomeNote: optionalText(2000),
  externalRef: optionalText(200),
  accessPoints: z
    .array(z.enum(AccessPoint))
    .default([])
    .transform((points) => [...new Set(points)].sort()),
  sharedDraftPlanned: z.boolean().default(false),
  sharedDraftUrl: link,
  noGuideNeeded: z.boolean().default(false),
})

/** An opportunity as it is added: every field, and the rules that span several. */
export const OpportunitySchema = FIELDS.refine(
  (o) => o.countries.length > 0 || o.allChapters || o.level === OpportunityLevel.GLOBAL,
  { message: 'Choose a country, or mark it for all chapters', path: ['countries'] },
)
  .refine((o) => !o.eventEnd || o.eventStart, {
    message: 'Give the day the event starts',
    path: ['eventStart'],
  })
  .refine((o) => !o.eventEnd || !o.eventStart || o.eventEnd >= o.eventStart, {
    message: 'The event cannot end before it starts',
    path: ['eventEnd'],
  })
type OpportunityFields = z.output<typeof OpportunitySchema>

/** The fields to change. Each is checked with the stored ones by `updateOpportunity`. */
export const OpportunityPatchSchema = z
  .object({
    title: z.string(),
    summary: z.string(),
    suggestedAction: z.string().nullable(),
    guide: z.string().nullable(),
    sourceUrl: z.string().nullable(),
    type: FIELDS.shape.type,
    importance: FIELDS.shape.importance,
    level: FIELDS.shape.level,
    allChapters: z.boolean(),
    countries: z.array(z.string()),
    actionDeadline: z.string().nullable(),
    eventStart: z.string().nullable(),
    eventEnd: z.string().nullable(),
    outcomeNote: z.string().nullable(),
    externalRef: z.string().nullable(),
    accessPoints: z.array(z.enum(AccessPoint)),
    sharedDraftPlanned: z.boolean(),
    sharedDraftUrl: z.string().nullable(),
    noGuideNeeded: z.boolean(),
  })
  .partial()

const NOT_FOUND = () => new ORPCError('NOT_FOUND', { message: 'Opportunity not found' })

/** Reads the calendar days of a stored opportunity as `yyyy-mm-dd`. */
export const datesOf = (o: {
  actionDeadline: Date | null
  eventStart: Date | null
  eventEnd: Date | null
}) => ({
  actionDeadline: toDateInputValue(o.actionDeadline) || null,
  eventStart: toDateInputValue(o.eventStart) || null,
  eventEnd: toDateInputValue(o.eventEnd) || null,
})

async function assertCountries(tx: Tx, codes: string[]) {
  const known = await tx.country.findMany({
    where: { code: { in: codes } },
    select: { code: true },
  })
  const unknown = codes.filter((code) => !known.some((c) => c.code === code))
  if (unknown.length > 0) {
    throw new ORPCError('BAD_REQUEST', {
      message: `Not a country in the list: ${unknown.join(', ')}`,
    })
  }
}

const columns = ({ countries: _, ...o }: OpportunityFields) => ({
  ...o,
  actionDeadline: fromDateInputValue(o.actionDeadline ?? ''),
  eventStart: fromDateInputValue(o.eventStart ?? ''),
  eventEnd: fromDateInputValue(o.eventEnd ?? ''),
})

/** Runs a write, naming the clash when its `externalRef` belongs to another opportunity. */
async function write(work: (tx: Tx) => Promise<{ id: number }>) {
  try {
    return await prisma.$transaction(work)
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      throw new ORPCError('CONFLICT', {
        message: 'Another opportunity already has that reference',
      })
    }
    throw e
  }
}

export function createOpportunity(
  fields: OpportunityFields,
  { source, createdById }: { source: OpportunitySource; createdById: number },
) {
  return write(async (tx) => {
    await assertCountries(tx, fields.countries)
    return tx.opportunity.create({
      data: {
        ...columns(fields),
        source,
        createdById,
        countries: { create: fields.countries.map((countryCode) => ({ countryCode })) },
      },
      select: { id: true },
    })
  })
}

/** Locks an opportunity's row, so writes that read it first take turns. */
async function lock(tx: Tx, id: number) {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id FROM opportunities WHERE id = ${id} FOR UPDATE`
  if (rows.length === 0) throw NOT_FOUND()
}

/** Changes the given fields, holding the result to the same rules as a new opportunity. */
export function updateOpportunity(id: number, patch: z.output<typeof OpportunityPatchSchema>) {
  return write(async (tx) => {
    await lock(tx, id)
    const stored = await tx.opportunity.findUniqueOrThrow({
      where: { id },
      include: { countries: true },
    })
    const result = OpportunitySchema.safeParse({
      ...stored,
      ...datesOf(stored),
      countries: stored.countries.map((c) => c.countryCode),
      ...patch,
    })
    if (!result.success) {
      throw new ORPCError('BAD_REQUEST', { message: result.error.issues[0].message })
    }
    const fields = result.data
    await assertCountries(tx, fields.countries)
    return tx.opportunity.update({
      where: { id },
      data: {
        ...columns(fields),
        countries: {
          deleteMany: {},
          create: fields.countries.map((countryCode) => ({ countryCode })),
        },
      },
      select: { id: true },
    })
  })
}

/**
 * Newest first: a chapter's first row in this order is its latest. By id, given out while the
 * opportunity is locked, as two servers' clocks can disagree.
 */
export const NEWEST_FIRST = {
  id: 'desc',
} as const satisfies Prisma.OpportunityResponseOrderByWithRelationInput

export const AnswerSchema = z.object({
  opportunityId: z.number().int(),
  /** Null: PauseAI Global. */
  chapterId: z.number().int().nullable(),
  /** The id of the chapter's answer as the caller saw it; null if it had none. */
  basedOn: z.number().int().nullable(),
  status: z.enum(OpportunityStatus),
  note: optionalText(2000),
  /** Where to see what was sent or done. */
  link,
})

/**
 * Adds a version of a chapter's answer, unless it says what the current one does. Refuses one
 * made from an answer that has changed since the caller saw it.
 */
export function answerOpportunity(
  { opportunityId, chapterId, basedOn, status, note, link }: z.output<typeof AnswerSchema>,
  respondedById: number,
) {
  return prisma.$transaction(async (tx) => {
    await lock(tx, opportunityId)
    if (chapterId !== null && !(await tx.nationalChapter.count({ where: { id: chapterId } }))) {
      throw new ORPCError('NOT_FOUND', { message: 'Chapter not found' })
    }
    const answer = { opportunityId, nationalChapterId: chapterId }
    const latest = await tx.opportunityResponse.findFirst({ where: answer, orderBy: NEWEST_FIRST })
    const current = latest?.status === OpportunityStatus.WITHDRAWN ? null : latest
    const unchanged = current
      ? current.status === status && current.note === note && current.link === link
      : status === OpportunityStatus.WITHDRAWN
    if (unchanged) return
    if ((current?.id ?? null) !== basedOn) {
      throw new ORPCError('CONFLICT', {
        message: 'Someone else has just changed this answer. Check the latest one, then try again.',
      })
    }
    await tx.opportunityResponse.create({ data: { ...answer, status, note, link, respondedById } })
  })
}
