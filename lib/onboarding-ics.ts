/**
 * Onboarding calls as iCalendar (RFC 5545): the invite attached to a host's email, which Gmail
 * shows as an invitation, and each member's subscribed feed. Every call has one UID wherever it
 * appears, and its SEQUENCE (OnboardingCall.icsSequence) rises with each change, so a calendar
 * replaces the entry it holds rather than adding another.
 */
import type { EmailAttachment } from './email-transport'
import { CALL_MINUTES, ONBOARDING_PATH } from './onboarding'

export type IcsCall = {
  id: number
  name: string
  startsAt: Date
  lumaUrl: string | null
  icsSequence: number
}

/** Where every call's entry points: the Meet link and the section, from the app's settings. */
export type IcsContext = { appUrl: string; meetLink: string | null }

export const callSummary = (call: { name: string }) => `PauseAI welcome call (${call.name})`

export function callUid(id: number, appUrl: string): string {
  let host = 'action-hub'
  try {
    host = new URL(appUrl).hostname || host
  } catch {
    // An unset APP_URL still gives every call one stable UID.
  }
  return `onboarding-call-${id}@${host}`
}

/** 20261202T140000Z */
const stamp = (at: Date) =>
  at
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d{3}/, '')

/** A value written as it is, such as a URL or an address, kept to its one line. */
const oneLine = (value: string) => value.replace(/[\x00-\x1f\x7f]/g, '')

const escapeText = (text: string) =>
  oneLine(
    text.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n'),
  )

/** A quoted parameter value, such as a CN, can hold neither a quote nor a line break. */
const paramText = (text: string) => `"${oneLine(text).replace(/"/g, '')}"`

/** Folds a content line at 75 octets, never inside a UTF-8 character. */
export function foldLine(line: string): string {
  const parts: string[] = []
  let current = ''
  let octets = 0
  for (const char of line) {
    const size = Buffer.byteLength(char)
    // A continuation line begins with a space, which counts towards its 75.
    const limit = parts.length === 0 ? 75 : 74
    if (octets + size > limit) {
      parts.push(current)
      current = ''
      octets = 0
    }
    current += char
    octets += size
  }
  parts.push(current)
  return parts.join('\r\n ')
}

const calendar = (lines: string[]) =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//PauseAI//Action Hub Global Onboarding//EN',
    'CALSCALE:GREGORIAN',
    ...lines,
    'END:VCALENDAR',
  ]
    .map(foldLine)
    .join('\r\n') + '\r\n'

function event(
  call: IcsCall,
  ctx: IcsContext,
  {
    now,
    summary = callSummary(call),
    extra = [],
    cancelled = false,
    notes = [],
  }: {
    now: Date
    summary?: string
    extra?: string[]
    cancelled?: boolean
    notes?: string[]
  },
): string[] {
  const ends = new Date(call.startsAt.getTime() + CALL_MINUTES * 60 * 1000)
  const description = [
    ...notes,
    ctx.meetLink ? `Google Meet: ${ctx.meetLink}` : null,
    call.lumaUrl ? `Luma page: ${call.lumaUrl}` : null,
    `Global Onboarding: ${ctx.appUrl}${ONBOARDING_PATH}`,
  ].filter((l): l is string => l !== null)
  return [
    'BEGIN:VEVENT',
    `UID:${callUid(call.id, ctx.appUrl)}`,
    `SEQUENCE:${call.icsSequence}`,
    `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(call.startsAt)}`,
    `DTEND:${stamp(ends)}`,
    `SUMMARY:${escapeText(summary)}`,
    `DESCRIPTION:${escapeText(description.join('\n'))}`,
    ...(ctx.meetLink
      ? [`LOCATION:${escapeText(ctx.meetLink)}`, `URL:${oneLine(ctx.meetLink)}`]
      : []),
    `STATUS:${cancelled ? 'CANCELLED' : 'CONFIRMED'}`,
    ...extra,
    'END:VEVENT',
  ]
}

/** "Action Hub <noreply@pauseai.uk>" gives noreply@pauseai.uk. */
export const fromAddress = (from: string) => from.match(/<([^>]+)>/)?.[1] ?? from.trim()

export type Invite = {
  method: 'REQUEST' | 'CANCEL'
  call: IcsCall
  /** The host it is for, who is its one attendee. */
  to: { name: string; email: string }
}

/**
 * An invite to, or cancellation of, one call for its host, as an email attachment. Its
 * organiser is the address the email comes from, so a calendar sends nothing to the host.
 */
export function inviteAttachment(
  { method, call, to }: Invite,
  ctx: IcsContext & { from: string },
  now = new Date(),
): EmailAttachment {
  const content = calendar([
    `METHOD:${method}`,
    ...event(call, ctx, {
      now,
      cancelled: method === 'CANCEL',
      extra: [
        `ORGANIZER;CN=${paramText('PauseAI Global Onboarding')}:mailto:${oneLine(fromAddress(ctx.from))}`,
        `ATTENDEE;CN=${paramText(to.name)};ROLE=CHAIR;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:${oneLine(to.email)}`,
      ],
    }),
  ])
  return {
    filename: method === 'CANCEL' ? 'cancel.ics' : 'invite.ics',
    content,
    contentType: `text/calendar; charset=utf-8; method=${method}`,
  }
}

export type FeedCall = IcsCall & {
  host: { id: number; name: string } | null
  confirmed: boolean
  coverRequested: boolean
}

/** What a feed entry says of who hosts it, seen from the member the feed is for. */
function feedState(call: FeedCall, memberId: number): string {
  if (!call.host) return 'needs a host'
  const who = call.host.id === memberId ? 'you host' : call.host.name
  if (call.coverRequested) return `${who} (cover needed)`
  return call.confirmed ? who : `${who} (not confirmed yet)`
}

/**
 * One member's subscribed calendar: the calls they host, or with `all` every call, each
 * saying who hosts it, as the team's own page does.
 */
export function feedIcs(
  calls: FeedCall[],
  { memberId, all }: { memberId: number; all: boolean },
  ctx: IcsContext,
  now = new Date(),
): string {
  return calendar([
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeText(all ? 'PauseAI welcome calls' : 'My PauseAI welcome calls')}`,
    // Asks a client to check hourly; Google keeps to its own, slower, schedule.
    'REFRESH-INTERVAL;VALUE=DURATION:PT1H',
    'X-PUBLISHED-TTL:PT1H',
    ...calls.flatMap((call) =>
      event(call, ctx, {
        now,
        summary: all ? `${callSummary(call)}: ${feedState(call, memberId)}` : callSummary(call),
      }),
    ),
  ])
}
