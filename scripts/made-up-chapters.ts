import type { Client } from 'pg'
import { COLUMN_TREATMENT, REDACTED } from './anonymise-columns'

/**
 * Chapters of invented countries, with plans and reports in every state, so a preview or a dev
 * database shows the chapter forms filled in without anything a real chapter wrote.
 */
type MadeUpReport = {
  year: number
  quarter: number
  submittedAt: string | null
  answers: Record<string, string | number | string[]>
}

type MadeUpChapter = {
  country: string
  plan: Record<string, string> | null
  reports: MadeUpReport[]
  /** One with a link has a note or name too, which is how `dropRedacted` finds it. */
  tools: Record<string, string>[]
}

/** Answers are keyed by column. */
export const MADE_UP_CHAPTERS: MadeUpChapter[] = [
  {
    country: 'Ruritania',
    plan: {
      mission_fit:
        'Ruritania hosts the next regional technology summit and chairs its working group on AI. Its parliament is small, so a few well-prepared meetings go a long way.',
      country_context:
        'Coalition government, with a technology minister who answers letters\nGeneral election expected next autumn\nActive digital rights network in the capital\nTwo national papers cover AI every week',
      policy_in_force: 'A data protection act, and voluntary guidance on AI for public bodies.',
      policy_active_now:
        'A bill on automated decisions is in committee. Written evidence closes in March.',
      policy_deciders:
        'The technology ministry, and the parliamentary committee on digital affairs.',
      policy_international:
        'Usually follows its larger neighbours, and signed the summit declaration.',
      policy_leverage:
        'The committee stage of the bill. Arguments about public safety and national independence are likely to land.',
      risks:
        'An early election could stop the bill. Idea: brief every party, not only the government.',
      assumptions:
        'That the public already worries about AI. Idea: ask at street stalls and write down the answers.',
    },
    reports: [
      {
        year: 2026,
        quarter: 3,
        submittedAt: '2026-10-05T10:00:00Z',
        answers: {
          public_events: 4,
          attendees: 120,
          active_volunteers: 18,
          volunteers_churned: 3,
          decision_maker_meetings: 2,
          decision_maker_emails: 140,
          media_hits: 3,
          partners_confirmed: 1,
          stories_collected: 5,
          estimated: ['attendees', 'decisionMakerEmails'],
          went_well: 'Our first march in the capital, and a meeting with the committee chair.',
          did_not_go_well: 'Too few stewards on the day, so two people did everything.',
          global_support: 'A printable leaflet we can translate ourselves.',
        },
      },
      {
        year: 2026,
        quarter: 4,
        submittedAt: null,
        answers: { public_events: 2, went_well: 'A film night brought in six new volunteers.' },
      },
    ],
    tools: [
      {
        purpose: 'documents',
        tool: 'google_drive',
        link: 'https://drive.example.org/ruritania',
        note: 'Ask the lead for access.',
      },
      { purpose: 'chat', tool: 'signal', note: 'One group for each city, and one for organisers.' },
      { purpose: 'tasks', tool: 'action_hub' },
      { purpose: 'meeting_notes', tool: 'google_docs', note: 'In the shared folder, by date.' },
      {
        purpose: 'events',
        tool: 'luma',
        link: 'https://events.example.org/ruritania',
        note: 'Every public event is listed there.',
      },
      {
        purpose: 'website',
        tool: 'other',
        other_name: 'Hugo',
        link: 'https://ruritania.example.org',
      },
      { purpose: 'newsletter', tool: 'nothing_yet', note: 'Hoping to start one in spring.' },
    ],
  },
  {
    country: 'Genovia',
    plan: {
      mission_fit: 'A small country with an outsized voice in international talks.',
      country_context: 'Stable government\nNo AI law yet',
    },
    reports: [
      {
        year: 2026,
        quarter: 3,
        submittedAt: '2026-10-19T15:00:00Z',
        answers: {
          public_events: 1,
          attendees: 35,
          active_volunteers: 6,
          media_hits: 0,
          estimated: [],
          went_well: 'A public talk at the national library.',
          anything_else: 'We did not count emails this quarter.',
        },
      },
    ],
    tools: [
      { purpose: 'documents', tool: 'nothing_yet' },
      { purpose: 'chat', tool: 'whatsapp' },
      { purpose: 'website', tool: 'nothing_yet' },
    ],
  },
  {
    country: 'Freedonia',
    plan: null,
    reports: [
      {
        year: 2026,
        quarter: 3,
        submittedAt: null,
        answers: { public_events: 3, did_not_go_well: 'Still collecting numbers from two cities.' },
      },
    ],
    tools: [],
  },
  { country: 'Sylvania', plan: null, reports: [], tools: [] },
]

/** Adds a row built from `values`, unless the chapter already has one there. */
async function insertOnce(db: Client, table: string, values: Record<string, unknown>) {
  const columns = Object.keys(values)
  await db.query(
    `INSERT INTO ${table} (${columns.join(', ')})
     VALUES (${columns.map((_, i) => `$${i + 1}`).join(', ')})
     ON CONFLICT DO NOTHING`,
    Object.values(values),
  )
}

/** Removes a chapter's rows that the anonymiser has blanked, for the seed to write afresh. */
async function dropRedacted(db: Client, table: string, chapterId: number) {
  const texts = Object.keys(COLUMN_TREATMENT[table])
  await db.query(
    `DELETE FROM ${table} WHERE national_chapter_id = $1 AND $2 IN (${texts.join(', ')})`,
    [chapterId, REDACTED],
  )
}

/** Seeds one made-up chapter's plan and reports, leaving any it already has as they are. */
export async function seedMadeUpForms(
  db: Client,
  { plan, reports, tools }: MadeUpChapter,
  chapterId: number,
  leadId: number,
): Promise<void> {
  const by = { national_chapter_id: chapterId, updated_by_id: leadId }
  await dropRedacted(db, 'chapter_plans', chapterId)
  await dropRedacted(db, 'chapter_reports', chapterId)
  await dropRedacted(db, 'chapter_tools', chapterId)
  for (const tool of tools) await insertOnce(db, 'chapter_tools', { ...by, ...tool })
  if (plan) await insertOnce(db, 'chapter_plans', { ...by, ...plan })
  for (const { year, quarter, submittedAt, answers } of reports) {
    await insertOnce(db, 'chapter_reports', {
      ...by,
      year,
      quarter,
      ...answers,
      submitted_at: submittedAt,
      submitted_by_id: submittedAt ? leadId : null,
      ...(submittedAt && { updated_at: submittedAt }),
    })
  }
}
