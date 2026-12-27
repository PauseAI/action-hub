import { z } from 'zod'

/**
 * "How we work": what a chapter uses for each of a fixed list of purposes, so its people can find
 * things and Global can see who has nothing for one. Each purpose offers a few tools, and any may
 * be answered with something else or with nothing yet.
 */
export const OTHER_TOOL = 'other'
export const NOTHING_YET = 'nothing_yet'

type Purpose = {
  key: string
  label: string
  hint: string
  tools: Record<string, string>
  /** Asked for the tool alone: a chat's link is an invite, which lets in whoever has it. */
  noLink?: boolean
}

export const PURPOSES = [
  {
    key: 'documents',
    label: 'Documents',
    hint: 'Where shared files live.',
    tools: {
      google_drive: 'Google Drive',
      notion: 'Notion',
      onedrive: 'OneDrive or SharePoint',
      nextcloud: 'Nextcloud',
    },
  },
  {
    key: 'chat',
    label: 'Chat',
    hint: 'Where volunteers talk day to day. Never paste an invite link here: anyone who has it can join.',
    tools: {
      signal: 'Signal',
      whatsapp: 'WhatsApp',
      discord: 'Discord',
      slack: 'Slack',
      telegram: 'Telegram',
    },
    noLink: true,
  },
  {
    key: 'tasks',
    label: 'Tasks and projects',
    hint: 'Where you keep track of who is doing what.',
    tools: {
      action_hub: 'Action Hub',
      notion: 'Notion',
      trello: 'Trello',
      asana: 'Asana',
      clickup: 'ClickUp',
    },
  },
  {
    key: 'meeting_notes',
    label: 'Meeting notes',
    hint: 'Where notes and decisions are written down.',
    tools: { google_docs: 'Google Docs', notion: 'Notion', hackmd: 'HackMD' },
  },
  {
    key: 'events',
    label: 'Events',
    hint: 'Where people sign up to come.',
    tools: {
      luma: 'Luma',
      eventbrite: 'Eventbrite',
      facebook: 'Facebook events',
      meetup: 'Meetup',
    },
  },
  {
    key: 'website',
    label: 'Website',
    hint: 'Your public page.',
    tools: {
      pauseai_page: 'A page on the PauseAI website',
      wordpress: 'WordPress',
      squarespace: 'Squarespace',
      wix: 'Wix',
    },
  },
  {
    key: 'newsletter',
    label: 'Mailing list or newsletter',
    hint: 'How you email supporters.',
    tools: { substack: 'Substack', mailchimp: 'Mailchimp', google_groups: 'Google Groups' },
  },
] as const satisfies readonly Purpose[]

export type PurposeKey = (typeof PURPOSES)[number]['key']

export const purposes: readonly (Purpose & { key: PurposeKey })[] = PURPOSES

export const TOOL_NAME_MAX = 60
export const TOOL_LINK_MAX = 500
export const TOOL_NOTE_MAX = 300

/** The choices for a purpose, in the order offered. */
export const toolOptions = ({ tools }: Purpose) => [
  ...Object.entries(tools).map(([value, label]) => ({ value, label })),
  { value: OTHER_TOOL, label: 'Other' },
  { value: NOTHING_YET, label: 'Nothing yet' },
]

/** Addresses that let whoever holds them join a group chat or message someone. */
const INVITE_ADDRESS =
  /(^|[^a-z0-9-])(chat\.whatsapp\.com|wa\.me|signal\.(group|me)|discord\.gg|discord(app)?\.com\/invite|t\.me|telegram\.(me|dog)|join\.slack\.com|matrix\.to)(?![a-z0-9-])/i

const NO_INVITES = 'Leave out invite links, as anyone who has one can join'

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `${max} characters or fewer`)
    .refine((v) => !INVITE_ADDRESS.test(v), NO_INVITES)
    .transform((v) => v || null)
    .nullable()

/** A whole address: without the slashes, a browser would open it as one of our own pages. */
function isPlainHttps(value: string): boolean {
  if (!/^https:\/\//i.test(value) || !URL.canParse(value)) return false
  const { username, password } = new URL(value)
  return !username && !password
}

/**
 * Text holding an address of any kind: one with its https://, one with a page after it, or a
 * host of three parts. A tool named after its site, such as "Element.io", is not one.
 */
const ANY_ADDRESS = /https?:\/\/|[a-z0-9-]\.[a-z]{2,}\/|[a-z0-9-]+\.[a-z0-9-]+\.[a-z]{2,}/i

/** The fields asked for once `tool` is chosen; the note always is. */
export const asksFor = (purpose: Purpose, tool: string) => ({
  otherName: tool === OTHER_TOOL,
  link: tool !== NOTHING_YET && !purpose.noLink,
})

function toolAnswer(purpose: Purpose) {
  return z
    .object({
      tool: z.enum(toolOptions(purpose).map((o) => o.value)),
      otherName: text(TOOL_NAME_MAX),
      link: text(TOOL_LINK_MAX).refine(
        (v) => v === null || isPlainHttps(v),
        'Give a full address starting with https://',
      ),
      note: text(TOOL_NOTE_MAX),
    })
    .superRefine((a, ctx) => {
      const refuse = (field: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: [field], message })
      if (a.tool === OTHER_TOOL && !a.otherName) refuse('otherName', 'Say what you use')
      if (purpose.noLink && a.link) refuse('link', NO_INVITES)
      for (const field of ['otherName', 'note'] as const) {
        if (purpose.noLink && ANY_ADDRESS.test(a[field] ?? '')) refuse(field, NO_INVITES)
      }
    })
    .transform((a) => ({
      ...a,
      otherName: asksFor(purpose, a.tool).otherName ? a.otherName : null,
      link: asksFor(purpose, a.tool).link ? a.link : null,
    }))
    .nullable()
}

/** An answer for each purpose, or null for one not answered. */
export const ToolAnswersSchema = z.object(
  Object.fromEntries(purposes.map((p) => [p.key, toolAnswer(p)])) as Record<
    PurposeKey,
    ReturnType<typeof toolAnswer>
  >,
)

/** What a chapter uses, in words. A tool since dropped from the list keeps its key. */
export function toolLabel(purpose: Purpose, answer: { tool: string; otherName: string | null }) {
  if (answer.tool === OTHER_TOOL && answer.otherName) return answer.otherName
  return toolOptions(purpose).find((o) => o.value === answer.tool)?.label ?? answer.tool
}

/** The purposes a chapter has nothing for, and those it has not answered. */
export function toolGaps(rows: readonly { purpose: string; tool: string }[]) {
  const toolFor = (key: string) => rows.find((r) => r.purpose === key)?.tool
  const labels = (matches: (tool: string | undefined) => boolean) =>
    purposes.filter((p) => matches(toolFor(p.key))).map((p) => p.label)
  return {
    nothingYet: labels((tool) => tool === NOTHING_YET),
    notAnswered: labels((tool) => tool === undefined),
  }
}
