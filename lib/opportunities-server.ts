import { isDeepStrictEqual } from 'node:util'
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
import { isCommentMoment, isPast, todayUtc } from './opportunities'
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
  /** Codes or names from the Country table. */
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

/** What a chapter says of an opportunity it suggests; PauseAI Global decides the rest. */
export const SuggestionSchema = FIELDS.pick({
  title: true,
  summary: true,
  suggestedAction: true,
  sourceUrl: true,
  type: true,
  actionDeadline: true,
  eventStart: true,
  eventEnd: true,
})

/** Adds a chapter's suggestion, which waits to be confirmed. */
export async function suggestOpportunity(
  suggestion: z.output<typeof SuggestionSchema>,
  chapterId: number,
  createdById: number,
) {
  const { country } = await prisma.nationalChapter.findUniqueOrThrow({ where: { id: chapterId } })
  const fields = OpportunitySchema.safeParse({
    ...suggestion,
    importance: OpportunityImportance.MEDIUM,
    level: OpportunityLevel.COUNTRY,
    countries: [country],
  })
  if (!fields.success) {
    throw new ORPCError('BAD_REQUEST', { message: fields.error.issues[0].message })
  }
  if (isPast({ ...fields.data, countries: [{ code: country }] }, todayUtc())) {
    throw new ORPCError('BAD_REQUEST', { message: 'That date has gone' })
  }
  const by = { source: 'SUGGESTION', createdById, suggestedByChapterId: chapterId } as const
  return write((tx) => insertOpportunity(tx, fields.data, by, { confirmedAt: null }))
}

/** Lets every chapter see a suggestion. */
export async function confirmSuggestion(id: number): Promise<void> {
  const { count } = await prisma.opportunity.updateMany({
    where: { id, confirmedAt: null },
    data: { confirmedAt: new Date() },
  })
  if (!count) throw NO_SUGGESTION()
}

/** Deletes a suggestion nobody has confirmed; anything confirmed stays. */
export async function deleteSuggestion(id: number): Promise<void> {
  const { count } = await prisma.opportunity.deleteMany({ where: { id, confirmedAt: null } })
  if (!count) throw NO_SUGGESTION()
}

const NO_SUGGESTION = () =>
  new ORPCError('NOT_FOUND', { message: 'This suggestion has already been confirmed or deleted' })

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

/** The codes of countries given by code or name, in any case; refuses any not in the list. */
export async function countryCodes(tx: Pick<Tx, 'country'>, given: string[]): Promise<string[]> {
  const countries = await tx.country.findMany({ select: { code: true, name: true } })
  const byLabel = new Map(
    countries.flatMap((c) => [
      [c.name.toLowerCase(), c.code],
      [c.code.toLowerCase(), c.code],
    ]),
  )
  const unknown = given.filter((label) => !byLabel.has(label.trim().toLowerCase()))
  if (unknown.length > 0) {
    throw new ORPCError('BAD_REQUEST', {
      message: `Not a country in the list: ${unknown.join(', ')}`,
    })
  }
  return [...new Set(given.map((label) => byLabel.get(label.trim().toLowerCase())!))].sort()
}

const columns = ({ countries: _, ...o }: OpportunityFields) => ({
  ...o,
  actionDeadline: fromDateInputValue(o.actionDeadline ?? ''),
  eventStart: fromDateInputValue(o.eventStart ?? ''),
  eventEnd: fromDateInputValue(o.eventEnd ?? ''),
})

/** Runs a write, naming the clash when its `externalRef` belongs to another opportunity. */
async function write<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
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

type Author = { source: OpportunitySource; createdById: number; suggestedByChapterId?: number }

/** Adds an opportunity within `tx`; `extra` sets columns that are not part of its fields. */
export async function insertOpportunity(
  tx: Tx,
  fields: OpportunityFields,
  by: Author,
  extra: Pick<
    Prisma.OpportunityUncheckedCreateInput,
    'importedAt' | 'updatedAt' | 'createdAt' | 'confirmedAt'
  > = {},
) {
  const codes = await countryCodes(tx, fields.countries)
  return tx.opportunity.create({
    data: {
      ...columns(fields),
      ...by,
      ...extra,
      countries: { create: codes.map((countryCode) => ({ countryCode })) },
    },
    select: { id: true },
  })
}

export function createOpportunity(
  fields: OpportunityFields,
  by: Author,
  { newSourceOnly = false }: { newSourceOnly?: boolean } = {},
) {
  return write(async (tx) => {
    if (newSourceOnly) await assertNewSource(tx, fields.sourceUrl)
    return insertOpportunity(tx, fields, by)
  })
}

/** Locks an opportunity's row, so writes that read it first take turns. */
async function lock(tx: Tx, id: number) {
  const rows = await tx.$queryRaw<unknown[]>`
    SELECT id FROM opportunities WHERE id = ${id} FOR UPDATE`
  if (rows.length === 0) throw NOT_FOUND()
}

/** The first thing wrong with an opportunity, with the field it is in. */
export const problemWith = ({ issues: [issue] }: z.ZodError) =>
  issue.path.length > 0 ? `${issue.path.join('.')}: ${issue.message}` : issue.message

/**
 * Locks an opportunity and works out what a patch would change, holding the result to the same
 * rules as a new one. `apply` writes it.
 */
export async function planUpdate(
  tx: Tx,
  id: number,
  patch: z.output<typeof OpportunityPatchSchema>,
) {
  await lock(tx, id)
  const { countries, ...stored } = await tx.opportunity.findUniqueOrThrow({
    where: { id },
    include: { countries: true },
  })
  const storedCodes = countries.map((c) => c.countryCode).sort()
  const result = OpportunitySchema.safeParse({
    ...stored,
    ...datesOf(stored),
    countries: storedCodes,
    ...patch,
  })
  if (!result.success) {
    throw new ORPCError('BAD_REQUEST', { message: result.error.issues[0].message })
  }
  const codes = await countryCodes(tx, result.data.countries)
  const data = columns(result.data)
  const fields = Object.entries(data)
    .filter(([key, value]) => !isDeepStrictEqual(value, stored[key as keyof typeof data]))
    .map(([key]) => key)
  if (!isDeepStrictEqual(codes, storedCodes)) fields.push('countries')
  return {
    stored,
    /** The names of the fields that differ. */
    fields,
    apply: (extra: { importedAt?: Date; updatedAt?: Date } = {}) =>
      tx.opportunity.update({
        where: { id },
        data: {
          ...data,
          ...extra,
          countries: {
            deleteMany: {},
            create: codes.map((countryCode) => ({ countryCode })),
          },
        },
      }),
  }
}

/**
 * Changes the given fields. When nothing differs it writes nothing, so `updatedAt` is when an
 * opportunity last changed. `check` sees the stored row before a change to it, and throws to
 * refuse.
 */
export function updateOpportunity(
  id: number,
  patch: z.output<typeof OpportunityPatchSchema>,
  check?: (stored: { updatedAt: Date }) => void,
) {
  return write(async (tx) => {
    const { stored, fields, apply } = await planUpdate(tx, id, patch)
    if (fields.length === 0) return { id, changed: false }
    check?.(stored)
    await apply()
    return { id, changed: true }
  })
}

/** What a scan sends: any of the fields, with the reference or id that says which it means. */
export const SaveOpportunitySchema = OpportunityPatchSchema.extend({
  id: z.number().int().optional(),
  /** The `updatedAt` of the version the scan read, needed to change one already listed. */
  basedOn: z.coerce.date().optional(),
  /** Adds one though another from the same link is listed. */
  allowSameSource: z.boolean().default(false),
})

/**
 * Refuses a link another opportunity came from: likely the same one under another reference. Holds
 * a lock on the link until `tx` ends, so two saves from it at once take turns.
 */
async function assertNewSource(tx: Tx, sourceUrl: string | null) {
  if (!sourceUrl) return
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${sourceUrl}))`
  const same = await tx.opportunity.findFirst({ where: { sourceUrl }, select: { id: true } })
  if (!same) return
  throw new ORPCError('CONFLICT', {
    message:
      `Already listed from that source, as id ${same.id}. Read that one, and update it if it is ` +
      'the same. Set allowSameSource if yours is a different one.',
  })
}

/**
 * Adds an opportunity, or updates the one with the given id or `externalRef`, so sending the same
 * entry again never adds it twice. A change must be based on the version now stored: whoever
 * sends an old copy is told to read it first, so a person's correction is never undone unseen.
 */
export async function saveOpportunity(
  { id, basedOn, allowSameSource, ...patch }: z.output<typeof SaveOpportunitySchema>,
  by: Author,
): Promise<{
  id: number
  /** The reference it is listed by, which may not be the one sent. */
  externalRef: string | null
  outcome: 'added' | 'updated' | 'unchanged'
}> {
  const externalRef = patch.externalRef?.trim()
  const find = () =>
    id !== undefined
      ? prisma.opportunity.findUnique({ where: { id } })
      : externalRef
        ? prisma.opportunity.findUnique({ where: { externalRef } })
        : null
  const update = async (listed: { id: number; externalRef: string | null }) => {
    const kept = listed.externalRef ?? externalRef
    const { changed } = await updateOpportunity(
      listed.id,
      // The reference another scan finds it by stays.
      { ...patch, externalRef: kept },
      ({ updatedAt }) => {
        if (basedOn?.getTime() === updatedAt.getTime()) return
        throw new ORPCError('CONFLICT', {
          message:
            `Already listed, as id ${listed.id}, and it differs from yours: someone may have ` +
            'corrected it. Read it, then send only what should change, with its updatedAt as basedOn.',
        })
      },
    )
    return {
      id: listed.id,
      externalRef: kept ?? null,
      outcome: changed ? ('updated' as const) : ('unchanged' as const),
    }
  }
  if (id === undefined && !externalRef) {
    throw new ORPCError('BAD_REQUEST', { message: 'Give the externalRef or the id' })
  }
  const listed = await find()
  if (listed) return update(listed)
  if (id !== undefined) throw NOT_FOUND()

  const parsed = OpportunitySchema.safeParse(patch)
  if (!parsed.success) {
    throw new ORPCError('BAD_REQUEST', { message: problemWith(parsed.error) })
  }
  try {
    const added = await createOpportunity(parsed.data, by, { newSourceOnly: !allowSameSource })
    return { ...added, externalRef: parsed.data.externalRef, outcome: 'added' }
  } catch (e) {
    // Another save of the same reference may have added it meanwhile.
    const added = await find()
    if (added) return update(added)
    throw e
  }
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

export const GLOBAL_NAME = 'PauseAI Global'

/**
 * The chapter a name stands for, given as its country's name or code: its id, null for PauseAI
 * Global, or undefined when there is no such chapter.
 */
export async function chapterNamed(tx: Tx, name: string): Promise<number | null | undefined> {
  if (name.trim().toLowerCase() === GLOBAL_NAME.toLowerCase()) return null
  const [country] = await countryCodes(tx, [name]).catch(() => [])
  if (!country) return undefined
  return (await tx.nationalChapter.findUnique({ where: { country } }))?.id
}

/**
 * Whether a chapter cannot open it, and so cannot have answered it. Only the chapter that made it
 * can open a suggestion still to be confirmed; without `chapterId`, this is asked of any chapter.
 */
export async function isHiddenFromChapters(
  tx: Tx,
  id: number,
  chapterId?: number,
): Promise<boolean> {
  const opportunity = await tx.opportunity.findUniqueOrThrow({
    where: { id },
    include: { countries: true },
  })
  if (isCommentMoment(opportunity)) return true
  const isTheirs = chapterId !== undefined && opportunity.suggestedByChapterId === chapterId
  return opportunity.confirmedAt === null && !isTheirs
}

export const RecordAnswerSchema = z.object({
  opportunityId: z.number().int(),
  chapter: z.string(),
  status: z.enum(OpportunityStatus).exclude(['WITHDRAWN']),
  note: optionalText(2000),
  link,
})

/**
 * Records an answer a chapter gave elsewhere. Only where it has never answered here: what a person
 * answered, or took back, is theirs to change.
 */
export function recordAnswer(
  { opportunityId, chapter, ...answer }: z.output<typeof RecordAnswerSchema>,
  respondedById: number,
) {
  return prisma.$transaction(async (tx) => {
    await lock(tx, opportunityId)
    const nationalChapterId = await chapterNamed(tx, chapter)
    if (nationalChapterId === undefined) {
      throw new ORPCError('BAD_REQUEST', { message: `There is no chapter for ${chapter}` })
    }
    if (
      nationalChapterId !== null &&
      (await isHiddenFromChapters(tx, opportunityId, nationalChapterId))
    ) {
      throw new ORPCError('BAD_REQUEST', {
        message: 'Chapters cannot see that one, so none can have answered it',
      })
    }
    const where = { opportunityId, nationalChapterId }
    if (await tx.opportunityResponse.count({ where })) {
      throw new ORPCError('CONFLICT', {
        message: `${chapter} has already answered. Only a person can change that.`,
      })
    }
    await tx.opportunityResponse.create({ data: { ...where, ...answer, respondedById } })
  })
}
