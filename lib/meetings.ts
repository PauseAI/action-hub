/** A meeting as its form holds it, every field as text. Pure, so the form and its tests share it. */
export type MeetingValues = {
  title: string
  /** As a `datetime-local` input gives it, on the viewer's own clock. */
  startsAt: string
  place: string
  attendees: string
  notes: string
}
export const meetingHref = (m: { id: number; teamId: number }) =>
  `/teams/${m.teamId}/meetings/${m.id}`

export type MeetingField = keyof MeetingValues

export const MEETING_FIELDS: Record<MeetingField, string> = {
  title: 'Title',
  startsAt: 'Date and time',
  place: 'Call link or place',
  attendees: 'Who came',
  notes: 'Notes',
}

/** A moment as a `datetime-local` input takes it, on the viewer's own clock. */
export function toLocalInput(at: Date): string {
  const two = (n: number) => String(n).padStart(2, '0')
  const day = `${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())}`
  return `${day}T${two(at.getHours())}:${two(at.getMinutes())}`
}

/**
 * Who came is text, one name to a line. A line may hold several names in someone's own words, and is
 * never taken apart or reworded except by whoever edits it.
 */
export const namesIn = (attendees: string) => attendees.split('\n').filter((n) => n.trim())

/** The names with one more line, or as they are for a blank one. */
export const withName = (attendees: string, name: string) =>
  attendees && name ? `${attendees}\n${name}` : attendees || name

/** Adds what someone typed, commas between names, leaving out any already there. */
export function addNames(attendees: string, typed: string): string {
  const here = new Set(namesIn(attendees).map((n) => n.trim().toLowerCase()))
  const added = typed
    .split(/[,\r\n]/)
    .map((n) => n.trim())
    .filter((n) => n && !here.has(n.toLowerCase()) && here.add(n.toLowerCase()))
  return [...(attendees ? [attendees] : []), ...added].join('\n')
}

/** Takes one of `namesIn` away by its place there, and leaves every other line as it is. */
export function removeName(attendees: string, index: number): string {
  let seen = -1
  return attendees
    .split('\n')
    .filter((line) => !line.trim() || ++seen !== index)
    .join('\n')
}

/** What a new meeting's notes start with, in a team that has not written its own. */
export const DEFAULT_TEMPLATE = '## Agenda\n\n\n\n## Notes\n\n'

/**
 * When the meeting after `last` starts, until someone says: now, or for one still to come, the same
 * time a week later on the viewer's own clock.
 */
export function nextStart(last: Date | undefined, now = new Date()): Date {
  if (!last || last < now) return now
  const next = new Date(last)
  next.setDate(next.getDate() + 7)
  return next
}

export const meetingValues = (m: {
  title: string
  startsAt: Date
  place: string | null
  attendees: string | null
  notes: string
}): MeetingValues => ({
  title: m.title,
  startsAt: toLocalInput(m.startsAt),
  place: m.place ?? '',
  attendees: m.attendees ?? '',
  notes: m.notes,
})

const FIELDS = Object.keys(MEETING_FIELDS) as MeetingField[]

export const sameMeeting = (a: MeetingValues, b: MeetingValues) =>
  FIELDS.every((field) => a[field] === b[field])

/**
 * Brings an edit made from `base` up to date with `theirs`, which someone else saved meanwhile.
 * A field only they changed takes their text. One both changed keeps mine and is listed in
 * `clashes`, for the writer to settle by hand.
 *
 * `base` comes back moved on to their version, except where there is a clash: that field is still
 * compared with what both started from, so it clashes again after any later save of theirs.
 */
export function mergeMeeting(base: MeetingValues, mine: MeetingValues, theirs: MeetingValues) {
  const values = { ...mine }
  const settled = { ...theirs }
  const clashes: MeetingField[] = []
  for (const field of FIELDS) {
    if (theirs[field] === base[field] || theirs[field] === mine[field]) continue
    if (mine[field] === base[field]) values[field] = theirs[field]
    else {
      clashes.push(field)
      settled[field] = base[field]
    }
  }
  return { values, clashes, base: settled }
}

/** The version of a meeting an edit started from. */
export type MeetingBase = { values: MeetingValues; startsAt: Date; updatedAt: Date }

export const baseOf = (m: Parameters<typeof meetingValues>[0] & { updatedAt: Date }) => ({
  values: meetingValues(m),
  startsAt: m.startsAt,
  updatedAt: m.updatedAt,
})

/**
 * What the meeting procedures take for the values in the form. An untouched time is sent as it
 * was, since an hour the clocks repeat reads the same twice.
 */
export const meetingInput = ({ startsAt, notes, ...rest }: MeetingValues, was?: Date) => ({
  ...rest,
  startsAt: was && toLocalInput(was) === startsAt ? was : new Date(startsAt),
  meetingNotes: notes,
})
