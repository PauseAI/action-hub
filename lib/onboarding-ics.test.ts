import { describe, expect, it } from 'vitest'
import {
  callUid,
  feedIcs,
  foldLine,
  fromAddress,
  inviteAttachment,
  type FeedCall,
} from './onboarding-ics'

const now = new Date('2026-12-08T10:00:00Z')
const call = {
  id: 7,
  name: 'Call B',
  startsAt: new Date('2026-12-16T14:00:00Z'),
  lumaUrl: 'https://lu.ma/abc',
  icsSequence: 3,
}
const ctx = { appUrl: 'https://actionhub.pauseai.info', meetLink: 'https://meet.google.com/x-y-z' }
const from = 'Action Hub <noreply@pauseai.uk>'

/** The unfolded content lines, so a test reads each property whole. */
const lines = (ics: string) => ics.replace(/\r\n /g, '').split('\r\n')

describe('calendar invites', () => {
  it('invites the host to the call, from the address the email comes from', () => {
    const attachment = inviteAttachment(
      { method: 'REQUEST', call, to: { name: 'Max, "Member"', email: 'max@example.com' } },
      { ...ctx, from },
      now,
    )
    expect(attachment.filename).toBe('invite.ics')
    expect(attachment.contentType).toBe('text/calendar; charset=utf-8; method=REQUEST')
    expect(attachment.content.endsWith('\r\n')).toBe(true)
    expect(lines(attachment.content)).toEqual([
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//PauseAI//Action Hub Global Onboarding//EN',
      'CALSCALE:GREGORIAN',
      'METHOD:REQUEST',
      'BEGIN:VEVENT',
      'UID:onboarding-call-7@actionhub.pauseai.info',
      'SEQUENCE:3',
      'DTSTAMP:20261208T100000Z',
      'DTSTART:20261216T140000Z',
      'DTEND:20261216T150000Z',
      'SUMMARY:PauseAI welcome call (Call B)',
      'DESCRIPTION:Google Meet: https://meet.google.com/x-y-z\\nLuma page: https://lu.ma/abc\\nGlobal Onboarding: https://actionhub.pauseai.info/onboarding',
      'LOCATION:https://meet.google.com/x-y-z',
      'URL:https://meet.google.com/x-y-z',
      'STATUS:CONFIRMED',
      'ORGANIZER;CN="PauseAI Global Onboarding":mailto:noreply@pauseai.uk',
      'ATTENDEE;CN="Max, Member";ROLE=CHAIR;PARTSTAT=ACCEPTED;RSVP=FALSE:mailto:max@example.com',
      'END:VEVENT',
      'END:VCALENDAR',
      '',
    ])
  })

  it('cancels the same event, without a Meet or Luma link when there is none', () => {
    const { content, filename, contentType } = inviteAttachment(
      { method: 'CANCEL', call: { ...call, lumaUrl: null }, to: { name: 'M', email: 'm@x' } },
      { appUrl: 'https://actionhub.pauseai.info', meetLink: null, from: 'noreply@x' },
      now,
    )
    expect(filename).toBe('cancel.ics')
    expect(contentType).toContain('method=CANCEL')
    const props = lines(content)
    expect(props).toContain('METHOD:CANCEL')
    expect(props).toContain('STATUS:CANCELLED')
    expect(props).toContain('UID:onboarding-call-7@actionhub.pauseai.info')
    expect(props).toContain('ORGANIZER;CN="PauseAI Global Onboarding":mailto:noreply@x')
    expect(props.find((l) => l.startsWith('DESCRIPTION'))).toBe(
      'DESCRIPTION:Global Onboarding: https://actionhub.pauseai.info/onboarding',
    )
    expect(props.some((l) => l.startsWith('LOCATION'))).toBe(false)
  })

  it('gives every call a UID, even without an app address', () => {
    expect(callUid(1, '')).toBe('onboarding-call-1@action-hub')
    expect(callUid(1, 'not a url')).toBe('onboarding-call-1@action-hub')
    expect(fromAddress(' noreply@x ')).toBe('noreply@x')
  })
})

describe('values from outside', () => {
  it('keeps each value to its own line, so none can add a property', () => {
    const { content } = inviteAttachment(
      {
        method: 'REQUEST',
        call: { ...call, name: 'B\r\nATTENDEE:mailto:x@evil' },
        to: { name: 'M\r\nX-A:1', email: 'm@x\r\nX-B:1' },
      },
      {
        appUrl: 'https://actionhub.pauseai.info',
        meetLink: 'https://meet.google.com/a\r\nATTENDEE:mailto:y@evil\u0000',
        from: 'Hub <n@x\nX-C:1>',
      },
      now,
    )
    const props = lines(content)
    expect(props.filter((l) => l.startsWith('ATTENDEE'))).toHaveLength(1)
    expect(props.some((l) => /^X-[ABC]/.test(l))).toBe(false)
    expect(props).toContain('URL:https://meet.google.com/aATTENDEE:mailto:y@evil')
    expect(content).not.toMatch(/[\x00-\x08\x0b\x0c\x0e-\x1f]|\r(?!\n)|(?<!\r)\n/)
  })
})

describe('content lines', () => {
  it('folds at 75 octets without splitting a character', () => {
    expect(foldLine('short')).toBe('short')
    const long = `SUMMARY:${'é'.repeat(80)}`
    const folded = foldLine(long)
    const parts = folded.split('\r\n')
    expect(parts.length).toBeGreaterThan(1)
    for (const part of parts) expect(Buffer.byteLength(part)).toBeLessThanOrEqual(75)
    expect(parts.slice(1).every((p) => p.startsWith(' '))).toBe(true)
    expect(folded.replace(/\r\n /g, '')).toBe(long)
  })

  it('escapes what iCalendar text reserves', () => {
    const ics = feedIcs(
      [
        {
          ...call,
          name: 'A; B, C\\D\nE',
          host: null,
          confirmed: false,
          coverRequested: false,
        },
      ],
      { memberId: 1, all: false },
      ctx,
      now,
    )
    expect(lines(ics)).toContain('SUMMARY:PauseAI welcome call (A\\; B\\, C\\\\D\\nE)')
  })
})

describe('calendar feeds', () => {
  const feedCall = (id: number, rest: Partial<FeedCall>): FeedCall => ({
    ...call,
    id,
    host: null,
    confirmed: false,
    coverRequested: false,
    ...rest,
  })
  const calls = [
    feedCall(1, {}),
    feedCall(2, { host: { id: 5, name: 'Max' }, confirmed: true }),
    feedCall(3, { host: { id: 6, name: 'Alex' } }),
    feedCall(4, { host: { id: 6, name: 'Alex' }, coverRequested: true }),
    feedCall(5, { host: { id: 5, name: 'Max' } }),
  ]
  const summaries = (ics: string) =>
    lines(ics)
      .filter((l) => l.startsWith('SUMMARY:'))
      .map((l) => l.slice('SUMMARY:PauseAI welcome call (Call B)'.length))

  it("says on each of the team's calls who hosts it", () => {
    const ics = feedIcs(calls, { memberId: 5, all: true }, ctx, now)
    expect(lines(ics)).toContain('METHOD:PUBLISH')
    expect(lines(ics)).toContain('X-WR-CALNAME:PauseAI welcome calls')
    expect(summaries(ics)).toEqual([
      ': needs a host',
      ': you host',
      ': Alex (not confirmed yet)',
      ': Alex (cover needed)',
      ': you host (not confirmed yet)',
    ])
  })

  it('names a member’s own feed as theirs', () => {
    const ics = feedIcs(calls.slice(1, 2), { memberId: 5, all: false }, ctx, now)
    expect(lines(ics)).toContain('X-WR-CALNAME:My PauseAI welcome calls')
    expect(summaries(ics)).toEqual([''])
  })
})
