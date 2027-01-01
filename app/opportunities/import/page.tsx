'use client'

import { useState } from 'react'
import Link from 'next/link'
import { ORPCError } from '@orpc/client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import { H1, H2, H3 } from '@/components/Heading'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import { useRequireOpportunityManager } from '@/lib/hooks/auth'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { FIELD_LABELS } from '@/lib/opportunity-labels'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

/** How long to wait for an answer, well over what the largest file tried takes. */
const LIMIT_MS = 120_000

/** Whether a request failed with no word from Action Hub on what became of it. */
const unanswered = (err: unknown) =>
  err !== null && !(err instanceof ORPCError && err.status >= 400 && err.status < 500)

type Entry = InferRouterOutputs<AppRouter>['admin']['opportunities']['previewImport'][number]

/** Each outcome's heading before and after the import, those needing a look first. */
const OUTCOMES: { result: Entry['result']; before: string; after: string }[] = [
  { result: 'problem', before: 'Cannot be imported', after: 'Not imported' },
  {
    result: 'skipped',
    before: 'Will be skipped: edited in Action Hub',
    after: 'Skipped: edited in Action Hub',
  },
  { result: 'updated', before: 'Will be updated', after: 'Updated' },
  { result: 'added', before: 'Will be added', after: 'Added' },
  { result: 'unchanged', before: 'No change', after: 'No change' },
]

const name = (e: Entry) =>
  [e.externalRef, e.title].filter(Boolean).join(': ') || 'An entry with no reference or title'

/** A line about an entry: which fields differ, whose answers are added, and anything unmatched. */
const details = (e: Entry) =>
  [
    e.fields.length > 0 && `Differs in: ${e.fields.map((f) => FIELD_LABELS[f]).join(', ')}`,
    e.answersAdded.length > 0 && `Answers from: ${e.answersAdded.join(', ')}`,
    ...e.notes,
  ]
    .filter(Boolean)
    .join('. ')

function Entries({ id, title, entries }: { id: string; title: string; entries: Entry[] }) {
  if (entries.length === 0) return null
  return (
    <section aria-labelledby={id} className="mt-5">
      <H3 id={id}>
        {title} ({entries.length})
      </H3>
      <ul className="m-0 max-h-96 list-none overflow-y-auto p-0 text-sm">
        {entries.map((e, i) => (
          <li key={i} className="mb-2 wrap-break-word">
            {name(e)}
            {details(e) && <span className="block text-text-light">{details(e)}</span>}
          </li>
        ))}
      </ul>
    </section>
  )
}

/** Uploads an opportunities file, shows what importing it would do, and imports it once told to. */
export default function ImportOpportunitiesPage() {
  const { user, loading } = useRequireOpportunityManager()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [file, setFile] = useState('')
  const [fileName, setFileName] = useState('')
  const onError = (err: unknown) => {
    // The page itself says so, and for longer than a toast would.
    if (!unanswered(err)) showToast((err as Error).message, 'error')
  }
  const preview = useMutation({
    mutationFn: (input: { file: string }) =>
      orpc.admin.opportunities.previewImport.call(input, {
        signal: AbortSignal.timeout(LIMIT_MS),
      }),
    // Offline, a mutation otherwise waits without limit for a connection.
    networkMode: 'always',
    onError,
  })
  const run = useMutation({
    mutationFn: (input: { file: string }) =>
      orpc.admin.opportunities.runImport.call(input, {
        signal: AbortSignal.timeout(LIMIT_MS),
      }),
    networkMode: 'always',
    onSuccess: () => {
      showToast('Import finished', 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.opportunities.key() })
    },
    onError,
  })
  if (loading || !user) return <PageLoading />

  async function choose(chosen: File | undefined) {
    preview.reset()
    run.reset()
    if (!chosen) return
    const text = await chosen.text()
    if (text.length > LONGER_FIELDS.file) {
      showToast('That file is over 2 MB. Split it into smaller ones.', 'error')
      return
    }
    setFile(text)
    setFileName(chosen.name)
    preview.mutate({ file: text })
  }

  // After an import with no answer, what the check found may no longer be so.
  const report = unanswered(run.error) ? undefined : (run.data ?? preview.data)
  const writes = report?.filter(
    (e) => e.result === 'added' || e.result === 'updated' || e.answersAdded.length > 0,
  ).length
  const unassigned = report?.filter((e) => e.unassignedStatus) ?? []

  return (
    <main className="container py-5 pb-15">
      <Link href="/opportunities" className="mb-4 block text-sm text-primary-text underline">
        ← All opportunities
      </Link>
      <H1>Import opportunities</H1>
      <div className={SECTION_CARD}>
        <P>
          Choose an export file to see what it would add, update and skip. Nothing is saved until
          you import it. Entries edited in Action Hub and answers chapters gave here are left as
          they are, so a file can be imported again.
        </P>
        <FormLabel htmlFor="opportunities-file">Export file (JSON)</FormLabel>
        <input
          id="opportunities-file"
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
        {fileName && <P className="mt-2 mb-0 text-sm">Chosen: {fileName}</P>}
        {preview.isPending && (
          <P role="status" className="mt-4 mb-0 text-text-light">
            Checking the file…
          </P>
        )}
        {unanswered(preview.error) && (
          <P role="alert" className="mt-4 mb-0 text-error">
            There was no answer, so checking was stopped. Nothing was imported. Reload this page,
            then choose the file again. If it happens again with a large file, split it into smaller
            ones.
          </P>
        )}
        {unanswered(run.error) && (
          <P role="alert" className="mt-4 mb-0 text-error">
            There was no answer. Some or all of the file may have been imported, and the import may
            still be going. Wait a few minutes, reload this page, then choose the same file again to
            see what is left. It is safe to import twice.
          </P>
        )}
        {report && (
          <section aria-labelledby="import-report" className="mt-6">
            <H2 id="import-report">{run.data ? 'What was imported' : 'What this would do'}</H2>
            {!run.data && (
              <Button disabled={!writes || run.isPending} onClick={() => run.mutate({ file })}>
                {run.isPending ? 'Importing…' : writes ? `Import ${writes}` : 'Nothing to import'}
              </Button>
            )}
            {OUTCOMES.map(({ result, before, after }) => (
              <Entries
                key={result}
                id={`import-${result}`}
                title={run.data ? after : before}
                entries={report.filter((e) => e.result === result)}
              />
            ))}
            {unassigned.length > 0 && (
              <section aria-labelledby="import-unassigned" className="mt-5">
                <H3 id="import-unassigned">Statuses that name no chapter ({unassigned.length})</H3>
                <P className="text-sm text-text-light">
                  These are not imported. Ask whoever is on it to answer for their chapter.
                </P>
                <ul className="m-0 max-h-96 list-none overflow-y-auto p-0 text-sm">
                  {unassigned.map((e) => (
                    <li key={e.externalRef} className="mb-2 wrap-break-word">
                      {name(e)}
                      <span className="block text-text-light">{e.unassignedStatus}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </section>
        )}
      </div>
    </main>
  )
}
