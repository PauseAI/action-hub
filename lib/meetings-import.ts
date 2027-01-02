import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { LONGER_FIELDS } from './input-limits'
import { prisma } from './prisma'

/** Text that can be stored: not a NUL, or half of a character such as an emoji. */
const text = (max: number) =>
  z
    .string()
    .max(max)
    .refine((t) => !t.includes('\0'), 'Holds a character that cannot be stored (NUL). Remove it')
    .refine(
      (t) => !/\p{Surrogate}/u.test(t),
      'Holds half of a character, such as an emoji cut in two. Remove it',
    )

/** The years a past meeting can be in: any other is a slip in the file. */
const YEARS = { from: 2000, to: 2100 }

/** One meeting in the file. A field left out is blank. */
const EntrySchema = z.strictObject({
  title: text(200).trim().min(1, 'Give it a title'),
  startsAt: z.iso
    .datetime({
      offset: true,
      error: 'Give the date and time with its time zone, such as 2026-12-15T19:00:00+01:00',
    })
    .refine((at) => {
      const year = new Date(at).getUTCFullYear()
      return year >= YEARS.from && year <= YEARS.to
    }, `Give a year from ${YEARS.from} to ${YEARS.to}`),
  place: text(500).trim().nullish(),
  attendees: text(2000).trim().nullish(),
  notes: text(LONGER_FIELDS.meetingNotes).default(''),
})

const FileSchema = z.strictObject({ version: z.literal(1), meetings: z.array(z.unknown()).min(1) })

export type ImportedMeeting = {
  /** Its place in the file, from 1. */
  number: number
  title: string | null
  startsAt: Date | null
  /** `here` is already in the team, and left as it is; `problem` stops the whole file. */
  result: 'added' | 'here' | 'problem'
  /** Why it is a problem. */
  reason: string | null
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
    const unknown = file.error.issues.flatMap((i) => (i.code === 'unrecognized_keys' ? i.keys : []))
    throw new ORPCError('BAD_REQUEST', {
      message: unknown.length
        ? `The file has a field that is not known: ${unknown.join(', ')}`
        : 'That file is not a meetings export: it needs version 1 and at least one meeting',
    })
  }
  return file.data.meetings
}

/** What makes two meetings of a team the same one. */
const sameAs = (m: { title: string; startsAt: Date }) => `${m.startsAt.toISOString()} ${m.title}`

/** Reads each entry, and says what is wrong with any that cannot go in. */
function readEntries(file: string) {
  const firstWith = new Map<string, number>()
  return parseFile(file).map((raw, i) => {
    const number = i + 1
    const parsed = EntrySchema.safeParse(raw)
    if (!parsed.success) {
      const [issue] = parsed.error.issues
      const given = (raw ?? {}) as Record<string, unknown>
      const title = typeof given.title === 'string' ? given.title : null
      return {
        number,
        title,
        reason: [issue.path.join('.'), issue.message].filter(Boolean).join(': '),
      }
    }
    const { place, attendees, startsAt, ...rest } = parsed.data
    const meeting = {
      ...rest,
      startsAt: new Date(startsAt),
      place: place || null,
      attendees: attendees || null,
    }
    const first = firstWith.get(sameAs(meeting))
    if (first) {
      const reason = `Meeting ${first} in this file has the same title and start time. Change one of them.`
      return { number, title: meeting.title, startsAt: meeting.startsAt, reason }
    }
    firstWith.set(sameAs(meeting), number)
    return { number, meeting }
  })
}

/**
 * Adds the file's meetings to a team, and reports what came of each. One already there, by title and
 * start time, is left as it is, so a file can be imported again and never undoes an edit. Nothing
 * goes in while any entry has a problem. A dry run reports the same and writes nothing.
 */
export async function importMeetings(
  teamId: number,
  file: string,
  importerId: number,
  dryRun: boolean,
): Promise<ImportedMeeting[]> {
  const entries = readEntries(file)
  return prisma.$transaction(async (tx) => {
    // Locked, so the same file imported twice at once goes in once.
    const [team] = await tx.$queryRaw<unknown[]>`
      SELECT id FROM teams WHERE id = ${teamId} FOR UPDATE`
    if (!team) throw new ORPCError('NOT_FOUND', { message: 'Team not found' })
    const stored = await tx.meeting.findMany({
      where: { teamId },
      select: { title: true, startsAt: true },
    })
    const here = new Set(stored.map(sameAs))
    const isNew = (m: { title: string; startsAt: Date }) => !here.has(sameAs(m))
    if (!dryRun && !entries.some((e) => e.reason)) {
      await tx.meeting.createMany({
        data: entries
          .flatMap((e) => (e.meeting && isNew(e.meeting) ? [e.meeting] : []))
          .map((m) => ({ ...m, teamId, createdById: importerId })),
      })
    }
    return entries.map(({ number, meeting, title, startsAt, reason }) =>
      meeting
        ? {
            number,
            title: meeting.title,
            startsAt: meeting.startsAt,
            result: isNew(meeting) ? ('added' as const) : ('here' as const),
            reason: null,
          }
        : { number, title, startsAt: startsAt ?? null, result: 'problem' as const, reason },
    )
  })
}
