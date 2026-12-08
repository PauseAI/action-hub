import { env } from './env'
import type { OnboardingEmail } from './email'
import { ONBOARDING_PATH, formatCallTime, respondUrl } from './onboarding'
import { inviteAttachment, type IcsCall } from './onboarding-ics'

type Call = IcsCall & { actionToken: string }
type Host = { name: string; email: string | null }

/** The call's calendar invite, or its cancellation, for `host`; none without an address. */
const invite = (
  method: 'REQUEST' | 'CANCEL',
  call: IcsCall,
  host: Host,
  meetLink: string | null,
) =>
  host.email
    ? [
        inviteAttachment(
          { method, call, to: { name: host.name, email: host.email } },
          { appUrl: env.APP_URL, meetLink, from: env.FROM_EMAIL },
        ),
      ]
    : []

const page = () => ({ label: 'Open Global Onboarding', url: `${env.APP_URL}${ONBOARDING_PATH}` })

const whereLines = (call: { lumaUrl: string | null }, meetLink: string | null) =>
  [
    meetLink ? `It runs on Google Meet: ${meetLink}` : null,
    call.lumaUrl ? `Luma page: ${call.lumaUrl}` : null,
  ].filter((l): l is string => l !== null)

export const ONBOARDING_SUBJECTS = {
  reminder: (at: Date) => `Are you on for the welcome call on ${formatCallTime(at)}?`,
  cover: (at: Date) => `Can you host the welcome call on ${formatCallTime(at)}?`,
  swapped: (by: string) => `${by} swapped welcome calls with you`,
  assigned: (at: Date) => `You're hosting the welcome call on ${formatCallTime(at)}`,
  movedOff: (at: Date) => `You're no longer hosting the welcome call on ${formatCallTime(at)}`,
  moved: (at: Date) => `Your welcome call has moved to ${formatCallTime(at)}`,
  cancelled: (at: Date) => `The welcome call on ${formatCallTime(at)} is cancelled`,
  own: (at: Date) => `For your calendar: the welcome call on ${formatCallTime(at)}`,
  ownOff: (at: Date) => `For your calendar: you're not hosting on ${formatCallTime(at)}`,
  meetLink: (at: Date) => `New Meet link for the welcome call on ${formatCallTime(at)}`,
  lumaEmail: 'Confirm your Luma email for PauseAI welcome calls',
}

/** The host's reminder, whose two buttons need no sign-in; it carries the invite too. */
export function reminderEmail(call: Call, host: Host, meetLink: string | null): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.reminder(call.startsAt),
    heading: `You're hosting the welcome call on ${formatCallTime(call.startsAt)}`,
    paragraphs: [
      "Please let the team know you're still on. If you can't make it, ask for cover and everyone else on the team is asked to take it.",
      ...whereLines(call, meetLink),
    ],
    buttons: [
      { label: "I'm on", url: respondUrl(env.APP_URL, call.actionToken, 'on') },
      { label: 'I need cover', url: respondUrl(env.APP_URL, call.actionToken, 'cover') },
    ],
    attachments: invite('REQUEST', call, host, meetLink),
  }
}

export type CoverReason = { kind: 'cover' | 'unconfirmed'; hostName: string } | { kind: 'none' }

const coverLine = (reason: CoverReason) =>
  reason.kind === 'cover'
    ? `${reason.hostName} can't make it and has asked for cover.`
    : reason.kind === 'unconfirmed'
      ? `${reason.hostName} hasn't said they're on yet, so it may need someone else.`
      : 'Nobody is hosting it yet.'

/** Asks the rest of the team to take a call. */
export function coverEmail(call: { startsAt: Date }, reason: CoverReason): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.cover(call.startsAt),
    heading: `Can you host the welcome call on ${formatCallTime(call.startsAt)}?`,
    paragraphs: [
      coverLine(reason),
      'If you can host it, open Global Onboarding and press "I\'ll host". The first to take it hosts it.',
    ],
    buttons: [page()],
  }
}

/** Tells the other side of a swap which call they host now, with its invite and the old one's cancellation. */
export function swappedEmail(
  by: string,
  host: Host,
  nowHosting: IcsCall,
  noLongerHosting: IcsCall,
  meetLink: string | null,
): OnboardingEmail {
  const now = formatCallTime(nowHosting.startsAt)
  return {
    subject: ONBOARDING_SUBJECTS.swapped(by),
    heading: `You now host the welcome call on ${now}`,
    paragraphs: [
      `${by} swapped calls with you: you host the call on ${now} instead of the one on ${formatCallTime(noLongerHosting.startsAt)}.`,
      'If that is not what you agreed, open Global Onboarding to swap back or ask for cover.',
    ],
    buttons: [page()],
    attachments: [
      ...invite('REQUEST', nowHosting, host, meetLink),
      ...invite('CANCEL', noLongerHosting, host, meetLink),
    ],
  }
}

/** Tells a member the lead put them down to host a call. */
export function assignedEmail(
  by: string,
  host: Host,
  call: IcsCall,
  meetLink: string | null,
): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.assigned(call.startsAt),
    heading: `You're hosting the welcome call on ${formatCallTime(call.startsAt)}`,
    paragraphs: [
      `${by} has put you down to host it. You'll get a reminder a few days before.`,
      ...whereLines(call, meetLink),
    ],
    buttons: [page()],
    attachments: invite('REQUEST', call, host, meetLink),
  }
}

/** Tells a host someone else now hosts their call, or that the lead took them off it. */
export function movedOffEmail(
  host: Host,
  call: IcsCall,
  newHost: string | null,
  meetLink: string | null,
): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.movedOff(call.startsAt),
    heading: `You're no longer hosting the welcome call on ${formatCallTime(call.startsAt)}`,
    paragraphs: [
      newHost
        ? `${newHost} is hosting it now, so it comes off your calendar.`
        : "You've been taken off it, so it comes off your calendar.",
      'If that is not what you expected, open Global Onboarding or ask the lead.',
    ],
    buttons: [page()],
    attachments: invite('CANCEL', call, host, meetLink),
  }
}

/** Tells a host someone else moved their call; the invite updates their calendar. */
export function movedEmail(
  by: string,
  host: Host,
  call: IcsCall,
  before: Date,
  meetLink: string | null,
): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.moved(call.startsAt),
    heading: `Your welcome call has moved to ${formatCallTime(call.startsAt)}`,
    paragraphs: [
      `${by} moved the call you host from ${formatCallTime(before)} to ${formatCallTime(call.startsAt)}.`,
      "If you can't make the new time, open Global Onboarding to ask for cover.",
      ...whereLines(call, meetLink),
    ],
    buttons: [page()],
    attachments: invite('REQUEST', call, host, meetLink),
  }
}

/** Tells a host someone else cancelled their call. */
export function cancelledEmail(
  by: string,
  host: Host,
  call: IcsCall,
  meetLink: string | null,
): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.cancelled(call.startsAt),
    heading: `The welcome call on ${formatCallTime(call.startsAt)} is cancelled`,
    paragraphs: [`${by} cancelled the call you were hosting, so it comes off your calendar.`],
    buttons: [page()],
    attachments: invite('CANCEL', call, host, meetLink),
  }
}

export const lumaEmailUrl = (token: string) =>
  `${env.APP_URL}${ONBOARDING_PATH}/luma-email?${new URLSearchParams({ token })}`

/** Sent to an address given as a member's Luma account, which is used only once confirmed. */
export function lumaEmailConfirmEmail(name: string, token: string): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.lumaEmail,
    heading: 'Is this your Luma account?',
    paragraphs: [
      `This address was given as ${name}'s Luma account for the PauseAI welcome calls they host. Once you confirm it, it is added as a host of those events on Luma, able to manage them and see who has registered.`,
      `If you aren't ${name}, or don't know why you got this, ignore this email and nothing changes.`,
    ],
    buttons: [{ label: 'Confirm my Luma email', url: lumaEmailUrl(token) }],
  }
}

/**
 * After a host changed their own calls (took, moved, cancelled or swapped one), the invite or
 * cancellation that keeps their calendar in step with the section.
 */
export function ownCallEmail(
  host: Host,
  { hosting, notHosting }: { hosting?: IcsCall; notHosting?: IcsCall },
  meetLink: string | null,
): OnboardingEmail {
  const lines = [
    hosting ? `You're hosting the welcome call on ${formatCallTime(hosting.startsAt)}.` : null,
    notHosting
      ? `You're not hosting the call on ${formatCallTime(notHosting.startsAt)} any more.`
      : null,
  ].filter((l): l is string => l !== null)
  const at = (hosting ?? notHosting)!.startsAt
  return {
    subject: hosting ? ONBOARDING_SUBJECTS.own(at) : ONBOARDING_SUBJECTS.ownOff(at),
    heading: hosting
      ? `Your welcome call on ${formatCallTime(at)}`
      : `You're not hosting on ${formatCallTime(at)}`,
    paragraphs: [
      ...lines,
      'This email carries the calendar invite, so your calendar matches Global Onboarding.',
      ...(hosting ? whereLines(hosting, meetLink) : []),
    ],
    buttons: [page()],
    attachments: [
      ...(hosting ? invite('REQUEST', hosting, host, meetLink) : []),
      ...(notHosting ? invite('CANCEL', notHosting, host, meetLink) : []),
    ],
  }
}

/** The updated invite for a call whose Meet link the lead changed. */
export function meetLinkEmail(host: Host, call: IcsCall, meetLink: string | null): OnboardingEmail {
  return {
    subject: ONBOARDING_SUBJECTS.meetLink(call.startsAt),
    heading: `New Meet link for your welcome call on ${formatCallTime(call.startsAt)}`,
    paragraphs: [
      meetLink
        ? `The call now runs on Google Meet at ${meetLink}. The invite in this email updates your calendar.`
        : 'The call no longer has a Meet link. The invite in this email updates your calendar.',
    ],
    buttons: [page()],
    attachments: invite('REQUEST', call, host, meetLink),
  }
}
