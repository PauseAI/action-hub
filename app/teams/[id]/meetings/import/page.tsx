'use client'

import { use, useState } from 'react'
import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import { H1, H2, H3 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import NotFoundCard from '@/components/NotFoundCard'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import { formatDateTime } from '@/lib/format-date'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { failedToLoad } from '@/lib/opportunities'
import { orpc } from '@/lib/orpc'
import { browserTimeZone, zoneLabel } from '@/lib/time-zone'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Entry = InferRouterOutputs<AppRouter>['meetings']['previewImport'][number]

/** Each outcome's heading before and after the import, those needing a look first. */
const OUTCOMES: { result: Entry['result']; before: string; after: string }[] = [
  { result: 'problem', before: 'Problems to fix', after: 'Problems to fix' },
  { result: 'added', before: 'Will be added', after: 'Added' },
  {
    result: 'here',
    before: 'Already here, and left as they are',
    after: 'Already here, and left as they were',
  },
]

function Entries({ id, title, entries }: { id: string; title: string; entries: Entry[] }) {
  if (entries.length === 0) return null
  return (
    <section aria-labelledby={id} className="mt-5">
      <H3 id={id}>
        {title} ({entries.length})
      </H3>
      <ul className="m-0 max-h-96 list-none overflow-y-auto p-0 text-sm">
        {entries.map((e) => (
          <li key={e.number} className="mb-2 wrap-break-word">
            {e.number}. {e.title ?? 'A meeting with no title'}
            {e.startsAt && <span className="text-text-light"> · {formatDateTime(e.startsAt)}</span>}
            {e.reason && <span className="block text-error">{e.reason}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

function ImportForm({ teamId, teamName }: { teamId: number; teamName: string }) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [file, setFile] = useState({ name: '', text: '' })
  const onError = (err: unknown) => showToast((err as Error).message, 'error')
  const preview = useMutation({ ...orpc.meetings.previewImport.mutationOptions(), onError })
  const run = useMutation({
    ...orpc.meetings.runImport.mutationOptions(),
    onSuccess: (report) => {
      if (!report.some((e) => e.result === 'problem')) showToast('Import finished', 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.meetings.key() })
    },
    onError,
  })

  async function choose(chosen: File | undefined) {
    preview.reset()
    run.reset()
    if (!chosen) return
    const text = await chosen.text()
    if (text.length > LONGER_FIELDS.file) {
      showToast('That file is over 2 MB. Split it into smaller ones.', 'error')
      return
    }
    setFile({ name: chosen.name, text })
    preview.mutate({ teamId, file: text })
  }

  const report = run.data ?? preview.data
  const zone = browserTimeZone()
  const count = (result: Entry['result']) => report?.filter((e) => e.result === result).length ?? 0
  return (
    <>
      <FormLabel htmlFor="meetings-file">Meetings file (JSON)</FormLabel>
      <input
        id="meetings-file"
        type="file"
        accept="application/json,.json"
        className="max-w-full cursor-pointer text-sm text-transparent file:mr-3 file:cursor-pointer file:rounded-lg file:border-2 file:border-solid file:border-text-light file:bg-transparent file:px-4 file:py-2 file:font-bold file:text-brand-text"
        disabled={preview.isPending || run.isPending}
        onChange={(e) => {
          const chosen = e.target.files?.[0]
          // So that choosing the same file again, once corrected, counts as a change.
          e.target.value = ''
          void choose(chosen)
        }}
      />
      {file.name && <P className="mt-2 mb-0 text-sm">Chosen: {file.name}</P>}
      {run.isError && (
        <P role="alert" className="mt-4 mb-0 text-error">
          The import may not have finished. Choose the same file again to see what is left: it is
          safe to import twice.
        </P>
      )}
      {report && !run.isError && (
        <section aria-labelledby="import-report" className="mt-6">
          <H2 id="import-report">
            {run.data && !count('problem') ? 'What was imported' : 'What this would do'}
          </H2>
          {count('problem') > 0 ? (
            <P>Nothing can be imported until every meeting in the file is right.</P>
          ) : (
            !run.data && (
              <Button
                disabled={!count('added') || run.isPending}
                onClick={() => run.mutate({ teamId, file: file.text })}
              >
                {run.isPending
                  ? 'Importing…'
                  : count('added')
                    ? `Import ${count('added')} into ${teamName}`
                    : 'Nothing to import'}
              </Button>
            )
          )}
          <P className="mt-4 mb-0 text-sm text-text-light">
            Times are in your own time zone{zone && `, ${zoneLabel(zone)}`}.
          </P>
          {OUTCOMES.map(({ result, before, after }) => (
            <Entries
              key={result}
              id={`import-${result}`}
              title={
                count('problem') && result === 'added'
                  ? 'Ready, once the problems are fixed'
                  : run.data
                    ? after
                    : before
              }
              entries={report.filter((e) => e.result === result)}
            />
          ))}
        </section>
      )}
    </>
  )
}

/** Brings a team's past meetings in from a file, once whoever chose it has seen what it would do. */
export default function ImportMeetingsPage({ params }: { params: Promise<{ id: string }> }) {
  const teamId = Number(use(params).id)
  const { user, loading } = useRequireAdmin()
  const { data, isLoading, error, refetch } = useQuery({
    ...orpc.meetings.list.queryOptions({ input: { teamId } }),
    enabled: !!user?.isAdmin && Number.isInteger(teamId),
  })
  if (loading || !user?.isAdmin || isLoading) return <PageLoading />
  if (!data && failedToLoad(error)) {
    return (
      <main className="container py-5 pb-15">
        <LoadFailed what="this team" onRetry={refetch} />
      </main>
    )
  }
  if (!data) return <NotFoundCard title="Team not found" message="It may have been deleted." />
  return (
    <main className="container max-w-2xl py-5 pb-15">
      <Link
        href={`/teams/${teamId}?tab=meetings`}
        className="mb-4 block text-sm text-primary-text underline"
      >
        ← {data.team.name} meetings
      </Link>
      <H1>Import meetings</H1>
      <div className={SECTION_CARD}>
        <P>
          They go into <strong className="font-semibold">{data.team.name}</strong>. Choose a file to
          see what it would add. Nothing is saved until you import it, and nobody is told. A meeting
          already here, with the same title and start time, is left as it is.
        </P>
        <ImportForm teamId={teamId} teamName={data.team.name} />
      </div>
    </main>
  )
}
