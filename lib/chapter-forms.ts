import { z } from 'zod'
import { quarterEnd, reportDeadline, type Quarter } from './quarters'

/**
 * The set forms a chapter's lead and deputies fill in: the same questions for every chapter.
 * A question's `key` is its column on the form's table, so rewording one needs no migration.
 * `ChapterFormFields` draws any of these lists; another form is a table, a list here and a page.
 */
export type TextQuestion<K extends string = string> = {
  key: K
  label: string
  hint: string
  /** The most characters the answer may hold. */
  max: number
}

export type NumberQuestion<K extends string = string> = {
  key: K
  label: string
  /** What counts, shown beside the number. */
  definition: string
}

type Section<K extends string = string> = {
  title: string
  questions: readonly TextQuestion<K>[]
}

export const NO_NAMES_NOTICE =
  'Please do not name private individuals. Describe them by role instead, such as "a local organiser".'

export const PLAN_SECTIONS = [
  {
    title: 'Mission fit',
    questions: [
      {
        key: 'missionFit',
        label: 'Why this country',
        hint: 'Why is this a meaningful place to advance a pause, and what makes it urgent or tractable? A few sentences.',
        max: 1000,
      },
    ],
  },
  {
    title: 'Country context',
    questions: [
      {
        key: 'countryContext',
        label: 'Country context',
        hint: 'Policy landscape, political moment, existing networks, media. Short bullets work well.',
        max: 1000,
      },
    ],
  },
  {
    title: 'AI policy landscape',
    questions: [
      {
        key: 'policyInForce',
        label: 'Rules already in force',
        hint: 'Laws, regulations or official guidance on AI that apply today.',
        max: 1000,
      },
      {
        key: 'policyActiveNow',
        label: 'Active now, and the next decision window',
        hint: 'Bills, consultations or reviews under way, and when the next decision is due.',
        max: 1000,
      },
      {
        key: 'policyDeciders',
        label: 'Who decides',
        hint: 'The ministries, committees, regulators or offices that matter most.',
        max: 1000,
      },
      {
        key: 'policyInternational',
        label: 'International alignment',
        hint: 'Treaties, blocs or other countries it follows or influences on AI.',
        max: 1000,
      },
      {
        key: 'policyLeverage',
        label: 'Leverage points and likely narratives',
        hint: 'One or two places where pressure could work, and the arguments likely to land.',
        max: 1000,
      },
    ],
  },
  {
    title: 'Risks and unknowns',
    questions: [
      {
        key: 'risks',
        label: 'What could block progress',
        hint: 'The main obstacles, with an idea for dealing with each.',
        max: 1000,
      },
      {
        key: 'assumptions',
        label: 'Assumptions to test',
        hint: 'What you are taking for granted, with an idea for testing each.',
        max: 1000,
      },
    ],
  },
] as const satisfies readonly Section[]

/** Who counts as a decision maker, for the two numbers that ask about them. */
export const DECISION_MAKERS =
  'Decision makers are elected officials, ministers, senior civil servants, AI company CEOs and other influential public figures with the capacity to decide AI policy.'

/** Each definition follows the KPI glossary chapters report by, so that quarters compare. */
export const REPORT_NUMBERS = [
  {
    key: 'publicEvents',
    label: 'Public events held',
    definition:
      'Events open to the public, online or in person, with more than one volunteer taking part. Closed meetings do not count.',
  },
  {
    key: 'attendees',
    label: 'Total attendees',
    definition:
      'Everyone at those events added together. Someone who came to two events counts twice.',
  },
  {
    key: 'activeVolunteers',
    label: 'Active volunteers',
    definition:
      'People who took at least one meaningful action, such as a lobbying email, an event or organising, in the last 30 days of the quarter.',
  },
  {
    key: 'volunteersChurned',
    label: 'Volunteers churned',
    definition:
      'People who became inactive during the quarter, meaning they passed 45 days without being active or responsive. Count each person only in the quarter it happened. Chatting on Discord does not count as active.',
  },
  {
    key: 'decisionMakerMeetings',
    label: 'Decision-maker meetings held',
    definition: `Planned meetings with decision makers or their staff, formal or informal, in person or online. Chance conversations do not count. ${DECISION_MAKERS}`,
  },
  {
    key: 'decisionMakerEmails',
    label: 'Emails sent to decision makers',
    definition: `Emails to decision makers that came from your chapter's work, however they were sent: by hand, by supporters or through a campaign tool. Count them the same way each quarter. ${DECISION_MAKERS}`,
  },
  {
    key: 'mediaHits',
    label: 'Media hits',
    definition:
      'Mentions of PauseAI or its work that can be checked, in an article, a broadcast or a major online outlet.',
  },
  {
    key: 'partnersConfirmed',
    label: 'New partners confirmed',
    definition:
      'Outside organisations you formalised a relationship with during the quarter, with defined joint activities.',
  },
  {
    key: 'storiesCollected',
    label: 'Stories collected',
    definition:
      'Personal accounts gathered with permission to use them. Give the number only, not the stories.',
  },
] as const satisfies readonly NumberQuestion[]

/** How to fill in a report, shown folded away at the top of its form. */
export const REPORTING_GUIDANCE = [
  'We ask so that we can see progress across countries, learn what works, support chapters better, and give funders and partners accurate figures.',
  'The numbers show your chapter\'s growth, not how you compare with other chapters. Count the same way each quarter, and if you change how you count something, say so under "Anything else".',
  'Estimates are fine if you tick "Estimate". Do not round up to look better.',
  'Where you can, link to evidence, such as press coverage or event photos, under "Anything else".',
  'If you are stuck or running late, tell Global early. A partial report is better than none.',
  'Use "How Global can support you better" to flag what is blocking you.',
  "Leave out safeguarding or misconduct details, and private people's names.",
  'Figures are used in public only as totals, unless your chapter agrees to be featured.',
]

export const REPORT_TEXTS = [
  {
    key: 'wentWell',
    label: 'What went well',
    hint: 'The results or moments you would repeat.',
    max: 1500,
  },
  {
    key: 'didNotGoWell',
    label: 'What did not go well',
    hint: 'What fell short, and why you think it did.',
    max: 1500,
  },
  {
    key: 'globalSupport',
    label: 'How Global can support you better',
    hint: 'Anything that would help next quarter: materials, advice, contacts, money.',
    max: 1500,
  },
  {
    key: 'anythingElse',
    label: 'Anything else',
    hint: 'Whatever the questions above missed, and links to evidence such as press coverage or event photos.',
    max: 1500,
  },
] as const satisfies readonly TextQuestion[]

export type PlanKey = (typeof PLAN_SECTIONS)[number]['questions'][number]['key']
export type ReportNumberKey = (typeof REPORT_NUMBERS)[number]['key']
export type ReportTextKey = (typeof REPORT_TEXTS)[number]['key']

export const PLAN_QUESTIONS: readonly TextQuestion<PlanKey>[] = PLAN_SECTIONS.flatMap(
  (s): readonly TextQuestion<PlanKey>[] => s.questions,
)

/** The largest number a report takes: far above any real one, and within the column. */
export const REPORT_NUMBER_MAX = 10_000_000

const textAnswer = ({ label, max }: TextQuestion) =>
  z
    .string()
    .trim()
    .max(max, `${label}: ${max} characters or fewer`)
    .transform((v) => v || null)
    .nullable()

/** What a form accepts for `questions`: an answer to each, blank ones as null. */
function answersSchema<K extends string>(questions: readonly TextQuestion<K>[]) {
  return z.object(
    Object.fromEntries(questions.map((q) => [q.key, textAnswer(q)])) as Record<
      K,
      ReturnType<typeof textAnswer>
    >,
  )
}

export const PlanAnswersSchema = answersSchema(PLAN_QUESTIONS)

const REPORT_NUMBER_KEYS = REPORT_NUMBERS.map((q) => q.key)

export const ReportAnswersSchema = answersSchema<ReportTextKey>(REPORT_TEXTS)
  .extend(
    Object.fromEntries(
      REPORT_NUMBERS.map((q) => [
        q.key,
        z
          .number()
          .int(`${q.label}: whole numbers only`)
          .min(0, `${q.label}: 0 or more`)
          .max(REPORT_NUMBER_MAX, `${q.label}: ${REPORT_NUMBER_MAX} or fewer`)
          .nullable(),
      ]),
    ) as Record<ReportNumberKey, z.ZodNullable<z.ZodNumber>>,
  )
  .extend({ estimated: z.array(z.enum(REPORT_NUMBER_KEYS)) })
  // A blank number is not an estimate of anything.
  .transform((a) => ({
    ...a,
    estimated: REPORT_NUMBER_KEYS.filter((k) => a.estimated.includes(k) && a[k] !== null),
  }))

export type PlanAnswers = z.output<typeof PlanAnswersSchema>
export type ReportAnswers = z.output<typeof ReportAnswersSchema>

/** Whether a plan says anything at all; one with every answer cleared is no plan. */
export const planSaysSomething = (plan: PlanAnswers) =>
  PLAN_QUESTIONS.some((q) => plan[q.key] !== null)

/** The answers that differ between two versions of a plan, with null for no version at all. */
export function changedAnswers(before: PlanAnswers | null, after: PlanAnswers) {
  return PLAN_QUESTIONS.flatMap(({ key, label }) => {
    const [was, is] = [before?.[key] ?? null, after[key]]
    if (was === is) return []
    return [{ key, label, change: was === null ? 'added' : is === null ? 'cleared' : 'changed' }]
  })
}

/** Whether a report says anything at all, which it must before it is submitted. */
export const hasAnyAnswer = (a: Omit<ReportAnswers, 'estimated'>) =>
  [...REPORT_NUMBERS, ...REPORT_TEXTS].some((q) => a[q.key] !== null)

/**
 * Where a chapter stands with one quarter's report. `late` is past the deadline: still owed, or
 * submitted after it. `not_expected` is a chapter opened once the quarter was over.
 */
export type ReportStatus = {
  state: 'not_expected' | 'not_started' | 'draft' | 'submitted'
  late: boolean
}

export function reportStatus(
  quarter: Quarter,
  chapter: { createdAt: Date },
  report: { submittedAt: Date | null } | null | undefined,
  now: Date,
): ReportStatus {
  const deadline = reportDeadline(quarter)
  const expected = chapter.createdAt < quarterEnd(quarter)
  if (report?.submittedAt) {
    return { state: 'submitted', late: expected && report.submittedAt >= deadline }
  }
  if (!report && !expected) return { state: 'not_expected', late: false }
  return { state: report ? 'draft' : 'not_started', late: expected && now >= deadline }
}

/** A status in words, for its badge and the CSV. */
export function reportStatusLabel({ state, late }: ReportStatus): string {
  if (state === 'submitted') return late ? 'Submitted late' : 'Submitted'
  if (state === 'not_expected') return 'Not expected'
  const label = state === 'draft' ? 'Draft' : 'Not started'
  return late ? `Late: ${label.toLowerCase()}` : label
}
