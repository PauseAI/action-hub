'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import Button from '@/components/Button'
import EmptyState from '@/components/EmptyState'
import LoadFailed from '@/components/LoadFailed'
import { P } from '@/components/Text'
import { useAuth } from '@/lib/auth-context'
import { formatDateTime } from '@/lib/format-date'
import { orpc } from '@/lib/orpc'
import { SECTION_CARD } from '@/lib/ui-classes'

/** A team's meetings, newest first, on its page's Meetings tab. */
export default function TeamMeetings({ teamId }: { teamId: number }) {
  const { user } = useAuth()
  const { data, isError, refetch } = useQuery(
    orpc.meetings.list.queryOptions({ input: { teamId } }),
  )
  if (isError && !data) return <LoadFailed what="this team's meetings" onRetry={refetch} />
  if (!data) return <P className="text-text-light">Loading…</P>
  const path = `/teams/${teamId}/meetings`
  const [last] = data.meetings
  const more = (
    <>
      <Button href={`${path}/template`} variant="ghost">
        Edit template
      </Button>
      {user?.access.globalAdmin && (
        <Button href={`${path}/import`} variant="ghost">
          Import
        </Button>
      )}
    </>
  )
  if (!last) {
    return (
      <EmptyState
        title="No meetings yet"
        body="Keep the team's agendas and notes here. Only the team, and those who run it, can read them."
        action={
          <div className="flex flex-wrap justify-center gap-2">
            <Button href={`${path}/new`}>Add a meeting</Button>
            {more}
          </div>
        }
      />
    )
  }
  return (
    <>
      <div className="mb-4 flex flex-wrap gap-2">
        <Button href={`${path}/new?from=${last.id}`}>Start the next one</Button>
        <Button href={`${path}/new`} variant="secondary">
          Add a meeting
        </Button>
        {more}
      </div>
      <ul
        aria-label="Meetings"
        className={`${SECTION_CARD} m-0 flex list-none flex-col gap-3 wrap-break-word`}
      >
        {data.meetings.map((m) => (
          <li key={m.id}>
            <Link className="text-primary-text underline" href={`${path}/${m.id}`}>
              {m.title}
            </Link>
            <div className="text-sm text-text-light">{formatDateTime(m.startsAt)}</div>
          </li>
        ))}
      </ul>
    </>
  )
}
