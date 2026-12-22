import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import {
  buildWelcomeAndConfirmHtml,
  buildApplicationReceivedHtml,
  buildApplicationApprovedHtml,
  buildApplicationRejectedHtml,
  buildPendingApplicationsSummaryHtml,
  buildPasswordResetHtml,
  buildAccountMergeHtml,
  ACCOUNT_MERGE_SUBJECT,
  buildAdminInviteHtml,
  buildAccountsMergedHtml,
  buildStaffMergeConfirmHtml,
  STAFF_MERGE_CONFIRM_SUBJECT,
  staffMergeConfirmUrl,
  ACCOUNTS_MERGED_SUBJECT,
  buildSuspensionHtml,
  suspensionSubject,
  buildChapterMemberInviteHtml,
  buildTeamInviteHtml,
  teamInviteSubject,
  teamSignupUrl,
  chapterMemberInviteSubject,
  chapterSignupUrl,
  chapterInviteSubject,
  buildWelcomeHtml,
  buildProjectNotificationHtml,
  buildLocalGroupSuggestionHtml,
  buildRelayMessageHtml,
  buildDigestHtml,
  buildTaskNudgeHtml,
  buildTaskFinalWarningHtml,
  buildTaskSurrenderedOwnerHtml,
  buildTaskSurrenderedAssigneeHtml,
  buildDailySummaryHtml,
  buildTestEmailHtml,
  sendTestEmail,
  TEST_EMAIL_SUBJECT,
} from '@/lib/email'
import { DELIVERY_FAILURES } from '@/lib/email-delivery'
import { prisma } from '@/lib/prisma'
import { checkRateLimit } from '@/lib/rate-limit'
import { summarySections, summarySubject, type SummaryLine } from '@/lib/daily-summary'
import { adminProcedure } from '../../procedures'
import { env } from '@/lib/env'

/** A day with a decision, a task of the reader's own, a quiet task and some news. */
const SAMPLE_SUMMARY: SummaryLine[] = [
  {
    role: 'owner',
    kind: 'needs_decision',
    group: 'Westminster protest',
    href: '/projects/1/tasks/2',
    text: '“Draft run of show” is 3 days past plan. Assignee: Sam, last update 5 days ago. Replan, reassign or release.',
  },
  {
    role: 'assignee',
    kind: 'overdue',
    group: 'Quick Tasks',
    href: '/quick-tasks/3',
    text: '“Write the press release” is 3 days past plan',
  },
  {
    role: 'assignee',
    kind: 'due_tomorrow',
    group: 'Westminster protest',
    href: '/projects/1/tasks/4',
    text: '“Book the room” is due 12 Oct 2026',
  },
  {
    role: 'owner',
    kind: 'at_risk',
    group: 'Westminster protest',
    href: '/projects/1/tasks/5',
    text: '“Secure speakers”: no update yet, 5 days to go',
  },
  {
    role: 'owner',
    kind: 'activity',
    group: 'Westminster protest',
    href: '/projects/1/tasks/6',
    text: 'Riley posted on “Make Luma event”',
  },
  {
    role: 'owner',
    kind: 'activity',
    group: 'Westminster protest',
    href: '/projects/1#people',
    text: 'Jo wants to help',
  },
]

const SAMPLE_CHAPTER_INVITE = { role: 'DEPUTY', chapterName: 'United Kingdom' } as const

const SAMPLE_PROJECTS = [
  {
    id: 1,
    title: 'AI Safety Explainer Series',
    description:
      'Creating accessible explainer content about AI safety concepts for a general audience.',
    skill_names: ['Writing', 'Research'],
    match_percent: 92,
  },
  {
    id: 2,
    title: 'Volunteer Coordination Tool',
    description:
      'Building a lightweight tool to help coordinate volunteers across PauseAI chapters.',
    skill_names: ['TypeScript', 'React'],
    match_percent: 78,
  },
  {
    id: 3,
    title: 'Policy Brief: Compute Governance',
    description:
      'Researching and writing a policy brief on international compute governance frameworks.',
    skill_names: ['Policy', 'Research'],
  },
]

const EMAIL_PREVIEW_REGISTRY: Record<string, { subject: string; build: () => Promise<string> }> = {
  'test-email': {
    subject: TEST_EMAIL_SUBJECT,
    build: () => buildTestEmailHtml('Alex'),
  },
  'welcome-google': {
    subject: 'Welcome to Action Hub!',
    build: () => buildWelcomeHtml('Alex', env.APP_URL),
  },
  'welcome-and-confirm': {
    subject: 'Welcome to Action Hub: please confirm your email',
    build: () =>
      buildWelcomeAndConfirmHtml('Alex', `${env.APP_URL}/verify-email?token=sample-token-abc123`),
  },
  'application-received': {
    subject: 'Your Action Hub application has been received',
    build: () => buildApplicationReceivedHtml('Alex'),
  },
  'application-approved': {
    subject: 'Your Action Hub application has been approved',
    build: () => buildApplicationApprovedHtml('Alex', env.APP_URL),
  },
  'application-rejected': {
    subject: 'Update on your Action Hub application',
    build: () =>
      buildApplicationRejectedHtml(
        'Alex',
        'Unfortunately your application did not meet our current requirements.',
      ),
  },
  'pending-applications-summary': {
    subject: '3 pending applications on Action Hub',
    build: () => buildPendingApplicationsSummaryHtml(3, env.APP_URL),
  },
  'password-reset': {
    subject: 'Reset your Action Hub password',
    build: () =>
      buildPasswordResetHtml(`${env.APP_URL}/reset-password?token=sample-token-abc123`, 'Alex'),
  },
  'account-merge': {
    subject: ACCOUNT_MERGE_SUBJECT,
    build: () =>
      buildAccountMergeHtml(`${env.APP_URL}/merge-accounts?token=sample-token-abc123`, 'Alex'),
  },
  'admin-invite': {
    subject: chapterInviteSubject('Jamie Smith', SAMPLE_CHAPTER_INVITE),
    build: () =>
      buildAdminInviteHtml(
        `${env.APP_URL}/accept-invite?token=sample-token-abc123`,
        'Jamie Smith',
        SAMPLE_CHAPTER_INVITE,
      ),
  },
  'accounts-merged': {
    subject: ACCOUNTS_MERGED_SUBJECT,
    build: () => buildAccountsMergedHtml('Alex', 'al•••@example.com'),
  },
  'staff-merge-confirm': {
    subject: STAFF_MERGE_CONFIRM_SUBJECT,
    build: () => buildStaffMergeConfirmHtml(staffMergeConfirmUrl('sample-token-abc123'), 'Alex'),
  },
  'member-suspended': {
    subject: suspensionSubject(false),
    build: () => buildSuspensionHtml('Alex', false),
  },
  'member-unsuspended': {
    subject: suspensionSubject(true),
    build: () => buildSuspensionHtml('Alex', true),
  },
  'chapter-member-invite': {
    subject: chapterMemberInviteSubject('Jamie Smith', 'United Kingdom'),
    build: () =>
      buildChapterMemberInviteHtml(
        chapterSignupUrl('alex@example.com', 'UK'),
        'Jamie Smith',
        'United Kingdom',
      ),
  },
  'team-invite': {
    subject: teamInviteSubject('Jamie Smith', 'Comms team'),
    build: () =>
      buildTeamInviteHtml(
        teamSignupUrl('alex@example.com'),
        'Jamie Smith',
        'Comms team',
        'Press release for the summit',
      ),
  },
  'team-invite-existing-account': {
    subject: teamInviteSubject('Jamie Smith', 'Comms team'),
    build: () =>
      buildTeamInviteHtml(
        teamSignupUrl('alex@example.com'),
        'Jamie Smith',
        'Comms team',
        null,
        true,
      ),
  },
  'project-notification': {
    subject: 'Your project has been approved',
    build: () =>
      buildProjectNotificationHtml(
        'Alex',
        'Your project has been approved',
        'Great news: your project AI Safety Explainer Series has been reviewed and approved.',
        1,
        env.APP_URL,
      ),
  },
  'local-group-suggestion-accepted': {
    subject: 'Your local group suggestion "London" was accepted',
    build: () => buildLocalGroupSuggestionHtml('Alex', 'accepted', 'London'),
  },
  'local-group-suggestion-merge': {
    subject: 'Your local group suggestion "London" has been merged',
    build: () =>
      buildLocalGroupSuggestionHtml('Alex', 'merge', 'London', 'Merged with South London.'),
  },
  'local-group-suggestion-on-hold': {
    subject: 'Your local group suggestion "London" is under review',
    build: () =>
      buildLocalGroupSuggestionHtml(
        'Alex',
        'on_hold',
        'London',
        'We need a bit more time to assess this one.',
      ),
  },
  'local-group-suggestion-declined': {
    subject: 'Update on your local group suggestion "London"',
    build: () =>
      buildLocalGroupSuggestionHtml(
        'Alex',
        'declined',
        'London',
        'We already have good coverage in this area.',
      ),
  },
  'relay-message': {
    subject: '[Action Hub] Collaboration on AI Safety Explainer Series',
    build: () =>
      buildRelayMessageHtml(
        'Alex',
        'Jamie Smith',
        'Collaboration on AI Safety Explainer Series',
        'Hi Alex,\n\nI came across your profile and think your writing skills would be a great fit.\n\nThanks,\nJamie',
        'AI Safety Explainer Series',
        `${env.APP_URL}/inbox/messages/1`,
        false,
      ),
  },
  'digest-match': {
    subject: 'New projects matching your skills',
    build: () => buildDigestHtml('Alex', env.APP_URL, SAMPLE_PROJECTS, true),
  },
  'digest-general': {
    subject: "What's new on Action Hub",
    build: () => buildDigestHtml('Alex', env.APP_URL, SAMPLE_PROJECTS, false),
  },
  'task-nudge': {
    subject: "How's it going with Write fundraising copy?",
    build: () =>
      buildTaskNudgeHtml(
        'Alex',
        'Write fundraising copy',
        'Climate Action Newsletter',
        1,
        42,
        14,
        'you were assigned this task',
        '16 April 2026',
      ),
  },
  'task-final-warning': {
    subject: 'A quick nudge about Write fundraising copy',
    build: () =>
      buildTaskFinalWarningHtml(
        'Alex',
        'Write fundraising copy',
        'Climate Action Newsletter',
        1,
        42,
        21,
        'you last updated this task',
        '9 April 2026',
        '7 May 2026',
      ),
  },
  'task-surrendered-owner': {
    subject: 'Task unassigned due to inactivity: Write fundraising copy',
    build: () =>
      buildTaskSurrenderedOwnerHtml(
        'Jordan',
        'Alex Johnson',
        'Write fundraising copy',
        'Climate Action Newsletter',
        1,
      ),
  },
  'daily-summary': {
    subject: summarySubject(SAMPLE_SUMMARY),
    build: () => buildDailySummaryHtml('Alex', summarySections(SAMPLE_SUMMARY)),
  },
  'task-surrendered-assignee': {
    subject: 'Update on your task: Write fundraising copy',
    build: () =>
      buildTaskSurrenderedAssigneeHtml(
        'Alex',
        'Write fundraising copy',
        'Climate Action Newsletter',
        1,
      ),
  },
}

export const adminEmailPreviewRouter = {
  types: adminProcedure.handler(async () => ({ types: Object.keys(EMAIL_PREVIEW_REGISTRY) })),

  preview: adminProcedure.input(z.object({ type: z.string() })).handler(async ({ input }) => {
    const entry = EMAIL_PREVIEW_REGISTRY[input.type]
    if (!entry) throw new ORPCError('NOT_FOUND', { message: 'Unknown email type' })
    return { subject: entry.subject, html: await entry.build() }
  }),

  /**
   * Sends a test email to the caller's own confirmed address and says whether the provider
   * took it. Takes no input, so nothing in a request can choose who it goes to or what it says.
   */
  sendTest: adminProcedure.handler(async ({ context }) => {
    const { id } = context.volunteer
    const own = await prisma.volunteer.findFirst({
      where: { id, emailConfirmed: true, deletedAt: null },
      select: { email: true, name: true },
    })
    if (!own?.email) {
      throw new ORPCError('FORBIDDEN', { message: 'Confirm your email address first' })
    }
    // Below the hourly limit per address that this shares with password resets, so testing
    // never uses up the admin's own.
    const { allowed, retryAfterMs } = checkRateLimit(context.request, `test-email:${id}`, {
      limit: 3,
      windowMs: 60 * 60 * 1000,
    })
    if (!allowed) {
      const minutes = Math.ceil(retryAfterMs / 60_000)
      throw new ORPCError('TOO_MANY_REQUESTS', {
        message: `Too many test emails. Try again in ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}.`,
      })
    }
    const delivery = await sendTestEmail({ to: own.email, name: own.name })
    return delivery.accepted
      ? delivery
      : { ...delivery, reason: DELIVERY_FAILURES[delivery.reason] }
  }),
}
