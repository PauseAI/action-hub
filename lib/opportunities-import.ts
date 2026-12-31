import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import {
  AccessPoint,
  OpportunityImportance,
  OpportunityLevel,
  OpportunitySource,
  OpportunityStatus,
  OpportunityType,
} from '@/generated/prisma/enums'
import { logger } from './logger'
import { ACCESS_POINT_LABELS, TYPE_LABELS } from './opportunity-labels'
import {
  chapterNamed,
  insertOpportunity,
  isHiddenFromChapters,
  NEWEST_FIRST,
  OpportunitySchema,
  planUpdate,
  problemWith,
} from './opportunities-server'
import { prisma } from './prisma'
import { isHttpUrl } from './url'

type Tx = Prisma.TransactionClient

/** Reads the file's lower-case options, such as `not_for_us`, as the database's. */
const option = <T extends z.ZodType>(values: T) =>
  z.preprocess((v) => (typeof v === 'string' ? v.toUpperCase() : v), values)

/** Reads an option given by its label, such as "Conference or summit", as the database's. */
function labelled<T extends Record<string, string>>(values: T, labels: Record<string, string>) {
  const byLabel = new Map(
    Object.entries(labels).map(([value, label]) => [label.toLowerCase(), value]),
  )
  return z.preprocess(
    (v) => (typeof v === 'string' ? byLabel.get(v.trim().toLowerCase()) : v),
    z.enum(values, `Must be one of: ${Object.values(labels).join(', ')}`),
  )
}

/** One opportunity in the file: format version 2. A field left out is blank. */
const EntrySchema = z.strictObject({
  externalRef: z.string().trim().min(1),
  title: z.string(),
  summary: z.string(),
  suggestedAction: z.string().nullable().default(null),
  guide: z.string().nullable().default(null),
  sourceUrl: z.string().nullable().default(null),
  type: labelled(OpportunityType, TYPE_LABELS),
  importance: option(z.enum(OpportunityImportance)),
  level: option(z.enum(OpportunityLevel)),
  allChapters: z.boolean(),
  countries: z.array(z.string()),
  actionDeadline: z.string().nullable().default(null),
  eventStart: z.string().nullable().default(null),
  eventEnd: z.string().nullable().default(null),
  outcomeNote: z.string().nullable().default(null),
  accessPoints: z.array(labelled(AccessPoint, ACCESS_POINT_LABELS)).default([]),
  noGuideNeeded: z.boolean().default(false),
  sharedDraftPlanned: z.boolean().default(false),
  sharedDraftUrl: z.string().nullable().default(null),
  /** When the old list first had it, so that it does not show as new here. */
  addedOn: z.iso.date('Give the date as yyyy-mm-dd').nullable().default(null),
  source: option(z.enum(OpportunitySource)),
  answers: z
    .array(
      z.strictObject({
        /** A chapter's country, or "PauseAI Global". */
        chapter: z.string(),
        status: option(z.enum(OpportunityStatus).exclude(['WITHDRAWN'])),
        note: z.string().trim().max(2000).nullish(),
        link: z
          .string()
          .trim()
          .max(2000)
          .refine(isHttpUrl, 'Give the full link, starting with https://')
          .nullish(),
      }),
    )
    .default([]),
  /** A status the old list held without saying whose it was: reported, never stored. */
  unassignedStatus: z.string().nullable().default(null),
})
type Entry = z.output<typeof EntrySchema>

const FileSchema = z.object({ version: z.literal(2), opportunities: z.array(z.unknown()) })

export type ImportedEntry = {
  externalRef: string | null
  title: string | null
  /** `skipped` was edited here, so it is left as it is; `problem` could not be read. */
  result: 'added' | 'updated' | 'unchanged' | 'skipped' | 'problem'
  /** The fields that differ from what is stored. */
  fields: string[]
  notes: string[]
  /** The chapters whose answer is added. */
  answersAdded: string[]
  unassignedStatus: string | null
}

function parseFile(text: string): unknown[] {
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    throw new ORPCError('BAD_REQUEST', { message: 'That file is not JSON' })
  }
  const file = FileSchema.safeParse(json)
  if (!file.success) {
    throw new ORPCError('BAD_REQUEST', {
      message: 'That file is not an opportunities export: it needs version 2 and opportunities',
    })
  }
  return file.data.opportunities
}

/**
 * Adds each answer whose chapter has never answered. One given or taken back here stands, with a
 * note when the file's differs.
 */
async function addAnswers(tx: Tx, opportunityId: number, answers: Entry['answers']) {
  const added: string[] = []
  const notes: string[] = []
  const seen = new Set<number | null>()
  const hidden = answers.length > 0 && (await isHiddenFromChapters(tx, opportunityId))
  for (const { chapter: name, status, note, link } of answers) {
    const nationalChapterId = await chapterNamed(tx, name)
    if (nationalChapterId === undefined) {
      notes.push(`No chapter for the answer from ${name}`)
      continue
    }
    if (hidden && nationalChapterId !== null) {
      notes.push(`Chapters cannot see this one, so the answer from ${name} is left out`)
      continue
    }
    const answer = { opportunityId, nationalChapterId }
    if (seen.has(nationalChapterId)) {
      notes.push(`More than one answer from ${name}: only the first is used`)
      continue
    }
    seen.add(nationalChapterId)
    const latest = await tx.opportunityResponse.findFirst({ where: answer, orderBy: NEWEST_FIRST })
    if (latest) {
      if (
        latest.status !== status ||
        latest.note !== (note || null) ||
        latest.link !== (link ?? null)
      ) {
        notes.push(`The answer here from ${name} differs, and stays`)
      }
      continue
    }
    await tx.opportunityResponse.create({ data: { ...answer, status, note: note || null, link } })
    added.push(name)
  }
  return { answersAdded: added, notes }
}

/** Adds or updates one entry within `tx`. */
async function importEntry(
  tx: Tx,
  { answers, unassignedStatus, source, addedOn, ...entry }: Entry,
  importerId: number,
): Promise<ImportedEntry> {
  // Checked whole first, so that a problem names its field.
  const parsed = OpportunitySchema.safeParse(entry)
  if (!parsed.success) {
    throw new ORPCError('BAD_REQUEST', { message: problemWith(parsed.error) })
  }
  // One time for both, so that they differ only once someone edits it. Which is later says nothing,
  // as two servers' clocks can disagree.
  const now = new Date()
  const stamp = { importedAt: now, updatedAt: now }
  const listed = await tx.opportunity.findUnique({
    where: { externalRef: entry.externalRef },
    select: { id: true },
  })
  let id: number
  let result: ImportedEntry['result']
  let fields: string[] = []
  const notes: string[] = []
  if (listed) {
    id = listed.id
    const plan = await planUpdate(tx, id, entry)
    fields = plan.fields
    const { importedAt, updatedAt } = plan.stored
    if (fields.length === 0) result = 'unchanged'
    else if (updatedAt.getTime() !== importedAt?.getTime()) result = 'skipped'
    else {
      await plan.apply(stamp)
      result = 'updated'
    }
  } else {
    // Only one the import did not add: the old list may hold several from one link.
    const same =
      parsed.data.sourceUrl &&
      (await tx.opportunity.findFirst({
        where: { sourceUrl: parsed.data.sourceUrl, importedAt: null },
        select: { id: true },
      }))
    if (same) notes.push(`Opportunity ${same.id} is already here from the same link`)
    const by = { source, createdById: importerId }
    const added = addedOn ? new Date(addedOn) : now
    const dates = { ...stamp, createdAt: added, confirmedAt: added }
    id = (await insertOpportunity(tx, parsed.data, by, dates)).id
    result = 'added'
  }
  const answered = await addAnswers(tx, id, answers)
  return {
    externalRef: entry.externalRef,
    title: parsed.data.title,
    result,
    fields,
    notes: [...notes, ...answered.notes],
    answersAdded: answered.answersAdded,
    unassignedStatus,
  }
}

/** Ends a dry run's transaction, so that everything it wrote is undone. */
class Undo extends Error {
  constructor(readonly report: ImportedEntry) {
    super('Dry run')
  }
}

const textOf = (value: unknown) => (typeof value === 'string' ? value : null)

/**
 * Adds the file's opportunities, or updates those it added before, and reports what came of each.
 * An entry edited here since is skipped, one that cannot be read is reported, and the rest go in.
 * A dry run does the same work and undoes it, so its report is what a run would do.
 */
export async function importOpportunities(
  file: string,
  importerId: number,
  dryRun: boolean,
): Promise<ImportedEntry[]> {
  const report: ImportedEntry[] = []
  const seen = new Set<string>()
  for (const raw of parseFile(file)) {
    const given = (raw ?? {}) as Record<string, unknown>
    const problem = (note: string): ImportedEntry => ({
      externalRef: textOf(given.externalRef),
      title: textOf(given.title),
      result: 'problem',
      fields: [],
      notes: [note],
      answersAdded: [],
      unassignedStatus: null,
    })
    const entry = EntrySchema.safeParse(raw)
    if (!entry.success) {
      report.push(problem(problemWith(entry.error)))
      continue
    }
    if (seen.has(entry.data.externalRef)) {
      report.push(problem('externalRef: Used by an earlier entry in this file'))
      continue
    }
    seen.add(entry.data.externalRef)
    try {
      report.push(
        await prisma.$transaction(async (tx) => {
          const imported = await importEntry(tx, entry.data, importerId)
          if (dryRun) throw new Undo(imported)
          return imported
        }),
      )
    } catch (e) {
      if (e instanceof Undo) report.push(e.report)
      else if (e instanceof ORPCError) report.push(problem(e.message))
      else {
        // The rest still go in, and importing again is safe.
        logger.error(e, 'Importing an opportunity failed')
        report.push(problem('Could not be saved. Try importing the file again.'))
      }
    }
  }
  return report
}
