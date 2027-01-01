import type { ClaudeConnection, Prisma } from '@/generated/prisma/client'
import { formatDate } from './format-date'
import { clearNotifications, notifyUser } from './notify'
import { plural } from './plural'
import { prisma } from './prisma'

/** What people are told about their connections to Claude (lib/claude-connections.ts). */
const NOTICE = 'claude_connection'
const PAGE = '/opportunities/connect-claude'

/** The connections Claude can still use. */
export const usableConnections = (now: Date): Prisma.ClaudeConnectionWhereInput => ({
  refreshExpiresAt: { gt: now },
  approvedUntil: { gt: now },
})

export type EndedConnection = Pick<ClaudeConnection, 'id' | 'volunteerId' | 'createdAt'>

/** Takes away what was said about a connection that it no longer fits. */
export const clearClaudeNotices = (id: number) => clearNotifications(NOTICE, id)

/** Whether the same person has another connection that works. */
const hasAnother = async ({ id, volunteerId }: EndedConnection) =>
  (await prisma.claudeConnection.count({
    where: { volunteerId, id: { not: id }, ...usableConnections(new Date()) },
  })) > 0

const tell = (to: EndedConnection, title: string, body: string) =>
  notifyUser(to.volunteerId, NOTICE, title, body, PAGE, undefined, to.id)

/** Warns someone that a connection ends in `days`, and how to keep it. */
export async function tellEnding(connection: EndedConnection, days: number): Promise<void> {
  const keep =
    'To keep it, open Connect Claude and choose Keep for another year. There is nothing to do in ' +
    'Claude.'
  if (await hasAnother(connection)) {
    await tell(
      connection,
      `One of your Claude connections ends in ${plural(days, 'day')}`,
      `It is the one you allowed on ${formatDate(connection.createdAt)}. You have another, so if ` +
        `you no longer use this one there is nothing to do. ${keep}`,
    )
    return
  }
  await tell(
    connection,
    `Claude will be disconnected in ${plural(days, 'day')}`,
    'It is nearly a year since you let Claude into Action Hub, and its scheduled tasks will stop ' +
      `working then. ${keep}`,
  )
}

/** Tells someone that connections of theirs have ended, other than by their own Disconnect. */
export async function tellEnded(ended: EndedConnection[], why: string): Promise<void> {
  for (const connection of ended) await clearClaudeNotices(connection.id)
  // Several that end together are one piece of news.
  const [connection] = ended
  if (!connection) return
  if (await hasAnother(connection)) {
    await tell(
      connection,
      'One of your Claude connections has ended',
      `${why} It was the one you allowed on ${formatDate(connection.createdAt)}. Another is still ` +
        'working.',
    )
    return
  }
  await tell(
    connection,
    'Claude is disconnected from Action Hub',
    `${why} Its scheduled tasks can't reach Action Hub until you connect it again.`,
  )
}
