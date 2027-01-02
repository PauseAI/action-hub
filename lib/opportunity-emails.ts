import type { CountryRegion } from '@/generated/prisma/enums'
import {
  compareByLabel,
  dateLines,
  daysUntil,
  DOING_STATUSES,
  isPickedUp,
  lastDay,
  outcomeLine,
  placesOf,
  soonLabel,
} from './opportunities'
import { findOpportunities, type Findable } from './opportunity-filters'
import { REGION_LABELS } from './opportunity-labels'
import { HEALTH_CHECKS } from './opportunity-views'

/** What the emails read of an opportunity. */
export type EmailEntry = Omit<Findable, 'responses'> & {
  id: number
  commentMoment: boolean
  isNew: boolean
  responses: {
    chapterId: number | null
    chapterName: string
    status: string
    link: string | null
  }[]
}

const ACT_NOW_LINES = 6
const WORLD_LINES = 15
const SOON_DAYS = 8 * 7
const GONE_DAYS = 14

/** The Monday of the week `day` is in, both as `yyyy-mm-dd`. */
export function mondayOf(day: string): string {
  const date = new Date(day)
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return date.toISOString().slice(0, 10)
}

/** Text someone typed, on one line, with nothing in it read as Markdown or as a mention. */
const typed = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>#~|]/g, '\\$&')
    .replaceAll('@', '@\u200b')

const isDoing = (r: { status: string }) => DOING_STATUSES.includes(r.status)
const isGlobals = (o: EmailEntry) => o.level === 'GLOBAL' || o.allChapters

/** When it counts, and how soon: "Act by 12 Jan 2027, tomorrow". */
function when(o: EmailEntry, today: string): string {
  // The event's date once its deadline no longer counts.
  const [date] = dateLines(o.keyDate === o.actionDeadline ? o : { ...o, actionDeadline: null })
  const soon = soonLabel(o, today)
  return soon ? `${date}, ${soon[0].toLowerCase()}${soon.slice(1)}` : date
}

/** Who has taken it on, chapters first, and whether PauseAI Global has or might. */
function who(o: EmailEntry): string {
  const on = o.responses.filter((r) => r.status === 'DONE' || isDoing(r))
  const chapters = on.filter((r) => r.chapterId !== null).map((r) => typed(r.chapterName))
  const names = chapters.join(', ') || 'nobody yet'
  if (on.some((r) => r.chapterId === null)) return `${names}. PauseAI Global is on this`
  return isGlobals(o) ? `${names}. PauseAI Global may also act` : names
}

const byUrgency = (entries: EmailEntry[]) => entries.toSorted(compareByLabel)

const writer = (today: string, appUrl: string) => {
  const link = (o: EmailEntry) => `[${typed(o.title)}](${appUrl}/opportunities/${o.id})`
  return {
    /** One line. */
    line: (o: EmailEntry, extra = '') =>
      `- ${link(o)}: ${when(o, today)}. ${placesOf(o).map(typed).join(', ')}${extra && `. ${extra}`}`,
    /** All someone needs to decide. */
    card: (o: EmailEntry) =>
      [
        `### ${link(o)}`,
        '',
        `- **Where:** ${placesOf(o).map(typed).join(', ')}`,
        `- **When:** ${when(o, today)}`,
        ...(o.suggestedAction ? [`- **What to do:** ${typed(o.suggestedAction)}`] : []),
        `- **Guide:** ${o.hasGuide ? 'yes' : o.noGuideNeeded ? 'not needed' : 'not yet'}`,
        `- **Who's on it:** ${who(o)}`,
      ].join('\n'),
  }
}

/** The regions in the order the email takes them; null is Global. */
const AROUND: readonly (CountryRegion | null)[] = [
  null,
  ...(Object.keys(REGION_LABELS) as CountryRegion[]),
]
const roomFor = (region: CountryRegion | null) => (region === null || region === 'EUROPE' ? 3 : 2)

/**
 * A few from each region, Global first: High ones, then those due soon, new or regional. A region
 * with neither has its strongest Medium one.
 */
function aroundTheWorld(entries: EmailEntry[], today: string) {
  const taken = new Set<EmailEntry>()
  let room = WORLD_LINES
  return AROUND.map((region) => {
    const here = byUrgency(
      entries.filter(
        (o) =>
          !taken.has(o) &&
          (region === null
            ? isGlobals(o)
            : !isGlobals(o) && o.countries.some((c) => c.region === region)),
      ),
    )
    const isNear = (o: EmailEntry) =>
      (o.keyDate !== null && daysUntil(o.keyDate, today) <= SOON_DAYS) ||
      o.isNew ||
      o.level === 'REGIONAL' ||
      o.level === 'COUNTRY_AND_REGIONAL'
    const high = here.filter((o) => o.importance === 'HIGH')
    const near = here.filter((o) => o.importance !== 'HIGH' && isNear(o))
    const medium = here.filter((o) => o.importance === 'MEDIUM')
    const worth = high.length + near.length > 0 ? [...high, ...near] : medium.slice(0, 1)
    const chosen = worth.slice(0, Math.min(roomFor(region), room))
    chosen.forEach((o) => taken.add(o))
    room -= chosen.length
    return { title: region === null ? 'Global' : REGION_LABELS[region], chosen }
  }).filter(({ chosen }) => chosen.length > 0)
}

/** The email to chapters' leads, with a shorter version for Discord. */
export function writeLeadsEmail(entries: EmailEntry[], today: string, appUrl: string) {
  const { card, line } = writer(today, appUrl)
  const open = entries.filter((o) => !o.past && !o.commentMoment)
  const act = byUrgency(open.filter((o) => o.label === 1)).slice(0, ACT_NOW_LINES)
  const world = aroundTheWorld(
    open.filter((o) => !act.includes(o)),
    today,
  )
  const body = [
    '## Act now',
    ...(act.length > 0 ? act.map(card) : ['Nothing is both urgent and important this week.']),
    ...(world.length > 0 ? ['## Around the world'] : []),
    ...world.map(({ title, chosen }) =>
      [`**${title}**`, '', ...chosen.map((o) => line(o))].join('\n'),
    ),
    '---',
    'Some of these were found and written with the help of AI, so check the source before you act.',
    `[See every opportunity](${appUrl}/opportunities). To say what your chapter is doing, open one and answer there.`,
  ].join('\n\n')
  const discordText = [
    '**Opportunities this week**',
    ...(act.length > 0
      ? act.map((o) => `- **${typed(o.title)}**: ${when(o, today)}. ${placesOf(o)[0]}`)
      : ['Nothing is both urgent and important this week.']),
    '',
    `Everything, with guides and who is on what: <${appUrl}/opportunities>`,
  ].join('\n')
  return {
    subject:
      act.length > 0
        ? `Opportunities this week: ${act.length} to act on now`
        : 'Opportunities this week',
    body,
    discordText,
  }
}

/** The email to PauseAI Global, of what it could act on: every chapter's, Global's own, and China's. */
export function writeGlobalEmail(
  entries: EmailEntry[],
  suggestionsWaiting: number,
  today: string,
  appUrl: string,
) {
  const { line } = writer(today, appUrl)
  const ours = entries.filter(
    (o) => !o.commentMoment && (isGlobals(o) || o.countries.some((c) => c.name === 'China')),
  )
  const open = byUrgency(ours.filter((o) => !o.past))
  const labelled = (label: number) => open.filter((o) => o.label === label)
  const act = labelled(1).toSorted((a, b) => Number(isPickedUp(a)) - Number(isPickedUp(b)))
  const moments = byUrgency(
    entries.filter(
      (o) =>
        o.commentMoment &&
        !o.past &&
        o.keyDate !== null &&
        daysUntil(o.keyDate, today) <= SOON_DAYS,
    ),
  )
  const gone = ours.filter((o) => o.past && daysUntil(lastDay(o, today)!, today) >= -GONE_DAYS)
  const withWho = (o: EmailEntry) => line(o, `On it: ${who(o)}`)
  const part = (title: string, lines: string[]) =>
    lines.length > 0 ? [`## ${title}\n\n${lines.join('\n')}`] : []
  const current = entries.filter((o) => !o.past)
  return {
    subject: `Opportunities for PauseAI Global${act.length > 0 ? `: ${act.length} to do now` : ''}`,
    body: [
      ...(act.length > 0 ? part('Do now', act.map(withWho)) : ['Nothing to do now.']),
      ...part('Plan ahead', labelled(2).map(withWho)),
      ...part('Quick, or to hand on', labelled(3).map(withWho)),
      ...part(
        'Comment moments',
        moments.map((o) => line(o)),
      ),
      ...part(
        'What happened',
        gone.map((o) => line(o, typed(outcomeLine(o.responses)))),
      ),
      ...part('What needs work', [
        ...HEALTH_CHECKS.map(
          ({ title, filters }) =>
            `- ${title}: ${findOpportunities(current, { search: '', filters }, today).length}`,
        ),
        `- Suggestions to check: ${suggestionsWaiting}`,
      ]),
      `[See what needs work](${appUrl}/opportunities/health)`,
    ].join('\n\n'),
  }
}
