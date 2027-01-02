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
  shortList,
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

/** What to say when nothing shows whether an email went. */
export const UNCLEAR_SEND =
  'No clear answer came back. It may have gone. Check the group before sending it again.'

/** The Monday of the week `day` is in, both as `yyyy-mm-dd`. */
export function mondayOf(day: string): string {
  const date = new Date(day)
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return date.toISOString().slice(0, 10)
}

/** A web or email address, without a full stop or bracket that ends the sentence around it. */
const ADDRESS = /(https?:\/\/[^\s<>]*[^\s<>.,;:!?)'"]|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)/

/** Text someone typed, on one line: addresses are links, and nothing else is read as Markdown. */
const typed = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .split(ADDRESS)
    .map((part, i) => (i % 2 === 1 ? `<${part}>` : part.replace(/[\\`*_[\]<>#~|]/g, '\\$&')))
    .join('')

/** A title, which is itself a link, so an address in it is only text. */
const title = (text: string) =>
  text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[\\`*_[\]<>#~|]/g, '\\$&')

/** The same where an @ would ping people. */
const onDiscord = (text: string) => title(text).replaceAll('@', '@\u200b')

const isDoing = (r: { status: string }) => DOING_STATUSES.includes(r.status)
const isGlobals = (o: EmailEntry) => o.level === 'GLOBAL' || o.allChapters

/** When it counts: a date alone, as the email may go out days after it is written. */
const when = (o: EmailEntry): string =>
  // The event's date once its deadline no longer counts.
  dateLines(o.keyDate === o.actionDeadline ? o : { ...o, actionDeadline: null })[0]

/** Who has taken it on, chapters first, and whether PauseAI Global has or might. */
function who(o: EmailEntry): string {
  const on = o.responses.filter((r) => r.status === 'DONE' || isDoing(r))
  const chapters = on.filter((r) => r.chapterId !== null).map((r) => title(r.chapterName))
  const globals = on.find((r) => r.chapterId === null)
  const names = chapters.join(', ') || (globals ? 'no chapter yet' : 'nobody yet')
  if (globals) return `${names}. PauseAI Global ${isDoing(globals) ? 'is on' : 'has done'} this`
  return isGlobals(o) ? `${names}. PauseAI Global may also act` : names
}

const byUrgency = (entries: EmailEntry[]) => entries.toSorted(compareByLabel)

const writer = (appUrl: string) => {
  const link = (o: EmailEntry) => `[${title(o.title)}](${appUrl}/opportunities/${o.id})`
  return {
    /** One line. */
    line: (o: EmailEntry, extra = '') =>
      `- ${link(o)}: ${when(o)}. ${placesOf(o).map(title).join(', ')}${extra && `. ${extra}`}`,
    /** All someone needs to decide. */
    card: (o: EmailEntry) =>
      [
        `### ${link(o)}`,
        '',
        `- **Where:** ${placesOf(o).map(title).join(', ')}`,
        `- **When:** ${when(o)}`,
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
    return { region: region === null ? 'Global' : REGION_LABELS[region], chosen }
  }).filter(({ chosen }) => chosen.length > 0)
}

/** The email to chapters' leads, with a shorter version for Discord. */
export function writeLeadsEmail(entries: EmailEntry[], today: string, appUrl: string) {
  const { card, line } = writer(appUrl)
  const open = entries.filter((o) => !o.past && !o.commentMoment)
  const urgent = byUrgency(open.filter((o) => o.label === 1))
  const act = urgent.slice(0, ACT_NOW_LINES)
  const more = urgent.length - act.length
  const world = aroundTheWorld(
    open.filter((o) => !act.includes(o)),
    today,
  )
  const body = [
    '## Act now',
    ...(act.length > 0 ? act.map(card) : ['Nothing is both urgent and important this week.']),
    ...(more > 0
      ? [
          `[${more} more ${more === 1 ? 'is' : 'are'} urgent and important](${appUrl}/opportunities?importance=HIGH&urgency=urgent)`,
        ]
      : []),
    ...(world.length > 0 ? ['## Around the world'] : []),
    ...world.map(({ region, chosen }) =>
      [`**${region}**`, '', ...chosen.map((o) => line(o))].join('\n'),
    ),
    '---',
    'Some of these were found and written with the help of AI, so check the source before you act.',
    `[See every opportunity](${appUrl}/opportunities). To say what your chapter is doing, open one and answer there.`,
  ].join('\n\n')
  const discordText = [
    '**Opportunities this week**',
    ...(act.length > 0
      ? act.map(
          (o) => `- **${onDiscord(o.title)}**: ${when(o)}. ${onDiscord(shortList(placesOf(o)))}`,
        )
      : ['Nothing is both urgent and important this week.']),
    '',
    `Everything, with guides and who is on what: <${appUrl}/opportunities>`,
  ].join('\n')
  return {
    subject:
      urgent.length > 0
        ? `Opportunities this week: ${urgent.length} to act on now`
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
  const { line } = writer(appUrl)
  const ours = entries.filter(
    (o) => !o.commentMoment && (isGlobals(o) || o.countries.some((c) => c.name === 'China')),
  )
  const isFinished = (o: EmailEntry) =>
    o.responses.some((r) => r.chapterId === null && r.status === 'DONE')
  const open = byUrgency(ours.filter((o) => !o.past && !isFinished(o)))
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
  const part = (heading: string, lines: string[]) =>
    lines.length > 0 ? [`## ${heading}\n\n${lines.join('\n')}`] : []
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
          (check) =>
            `- ${check.title}: ${findOpportunities(current, { search: '', filters: check.filters }, today).length}`,
        ),
        `- Suggestions to check: ${suggestionsWaiting}`,
      ]),
      `[See what needs work](${appUrl}/opportunities/health)`,
    ].join('\n\n'),
  }
}
