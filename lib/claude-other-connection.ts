import { formatDate } from './format-date'

type Dates = { createdAt: Date; lastUsedAt: Date | null }

/**
 * What can be said of someone's other connections to Claude: the dates of the one used last.
 * Claude doesn't say when it drops a connection, so none can be called working. Null with none.
 */
export function describeOther(others: Dates[]): string | null {
  if (others.length === 0) return null
  const used = (c: Dates) => c.lastUsedAt?.getTime() ?? 0
  const { createdAt, lastUsedAt } = others.reduce((a, b) => (used(b) > used(a) ? b : a))
  const use = lastUsedAt ? `last used on ${formatDate(lastUsedAt)}` : 'not used yet'
  return `You have another connection, allowed on ${formatDate(createdAt)} and ${use}.`
}
