'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { describeOther } from '@/lib/claude-other-connection'
import { formatDate } from '@/lib/format-date'
import { orpc } from '@/lib/orpc'

/** Tells someone whose Claude is about to be disconnected, while there is time to keep it. */
export default function ClaudeEndingNotice() {
  const { data } = useQuery(orpc.claude.connections.queryOptions())
  const ending = data?.connections.filter((c) => c.endsSoon) ?? []
  if (ending.length === 0) return null
  const first = ending.reduce((a, b) => (a.approvedUntil < b.approvedUntil ? a : b))
  const other = describeOther(data!.connections.filter((c) => c.id !== first.id))
  return (
    <div
      role="status"
      className="mb-5 rounded-lg bg-orange-100 p-4 text-orange-800 dark:bg-orange-950 dark:text-orange-300"
    >
      {other
        ? `One of your Claude connections, allowed on ${formatDate(first.createdAt)}, ends on ${formatDate(first.approvedUntil)}. ${other} If your scheduled tasks use this one, keep it.`
        : `Claude will be disconnected from Action Hub on ${formatDate(first.approvedUntil)}, and its scheduled tasks will stop working.`}{' '}
      <Link href="/opportunities/connect-claude" className="underline">
        Keep it connected
      </Link>
    </div>
  )
}
