/** A meeting as its form holds it, every field as text. Pure, so the form and its tests share it. */
export type MeetingValues = {
  title: string
  /** As a `datetime-local` input gives it, on the viewer's own clock. */
  startsAt: string
  place: string
  attendees: string
  notes: string
}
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

/**
 * Brings an edit made from `base` up to date with `theirs`, which someone else saved meanwhile.
 * A field only they changed takes their text. One both changed keeps mine and is listed in
 * `clashes`, for the writer to settle by hand.
 */
export function mergeMeeting(base: MeetingValues, mine: MeetingValues, theirs: MeetingValues) {
  const values = { ...mine }
  const clashes: MeetingField[] = []
  for (const field of Object.keys(MEETING_FIELDS) as MeetingField[]) {
    if (theirs[field] === base[field] || theirs[field] === mine[field]) continue
    if (mine[field] === base[field]) values[field] = theirs[field]
    else clashes.push(field)
  }
  return { values, clashes }
}
