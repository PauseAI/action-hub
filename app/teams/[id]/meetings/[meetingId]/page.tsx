'use client'

import { use, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ORPCError } from '@orpc/client'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import Button from '@/components/Button'
import { H1, H2 } from '@/components/Heading'
import Linkify from '@/components/Linkify'
import LoadFailed from '@/components/LoadFailed'
import Markdown from '@/components/Markdown'
import MeetingForm, { meetingInput } from '@/components/MeetingForm'
import NotFoundCard from '@/components/NotFoundCard'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import { formatDateTime } from '@/lib/format-date'
import { useRequireApproved } from '@/lib/hooks/auth'
import { MEETING_FIELDS, meetingValues, mergeMeeting, type MeetingField } from '@/lib/meetings'
import { failedToLoad } from '@/lib/opportunities'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Meeting = InferRouterOutputs<AppRouter>['meetings']['getById']

function EditMeeting({ meeting, onDone }: { meeting: Meeting; onDone: () => void }) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  // The version the writer has seen, which a save is checked against.
  const [base, setBase] = useState({
    values: meetingValues(meeting),
    updatedAt: meeting.updatedAt,
  })
  const [values, setValues] = useState(base.values)
  /** Someone else's save that came first, and the fields both changed. */
  const [theirs, setTheirs] = useState<{ meeting: Meeting; clashes: MeetingField[] } | null>(null)
  const query = orpc.meetings.getById.queryOptions({ input: { id: meeting.id } })

  const save = useMutation({
    mutationFn: async ({ stay }: { stay: boolean }) => {
      const sent = values
      try {
        const { updatedAt } = await orpc.meetings.save.call({
          id: meeting.id,
          basedOn: base.updatedAt,
          ...meetingInput(sent),
        })
        return { saved: { values: sent, updatedAt }, stay }
      } catch (err) {
        if (!(err instanceof ORPCError) || err.code !== 'CONFLICT') throw err
        return { latest: await queryClient.fetchQuery({ ...query, staleTime: 0 }) }
      }
    },
    onSuccess: async (result) => {
      if (result.latest) {
        const { latest } = result
        const latestValues = meetingValues(latest)
        const merged = mergeMeeting(base.values, values, latestValues)
        setValues(merged.values)
        setTheirs({ meeting: latest, clashes: merged.clashes })
        setBase({ values: latestValues, updatedAt: latest.updatedAt })
        return
      }
      setBase(result.saved)
      setTheirs(null)
      showToast('Saved', 'success')
      await queryClient.invalidateQueries({ queryKey: orpc.meetings.key() })
      if (!result.stay) onDone()
    },
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
  })

  return (
    <MeetingForm
      values={values}
      onChange={setValues}
      unsaved={values !== base.values}
      busy={save.isPending}
      locked={save.isPending && !save.variables.stay}
      onSave={() => save.mutate({ stay: false })}
      onSaveAndStay={() => save.mutate({ stay: true })}
      onCancel={onDone}
    >
      {theirs && (
        <div role="alert" className="rounded-lg border-2 border-error p-4">
          <P>
            <strong className="font-semibold">
              Not saved yet: {theirs.meeting.updatedBy ?? 'someone else'} saved this meeting while
              you were writing.
            </strong>{' '}
            {theirs.clashes.length
              ? 'You both changed what is below. Copy anything of theirs you want to keep into yours, then save again. Your text replaces theirs.'
              : 'Their changes are in the form with yours. Check it, then save again.'}
          </P>
          {theirs.clashes.map((field) => (
            <section key={field} aria-label={`Their ${MEETING_FIELDS[field]}`}>
              <P className="mb-1 text-sm font-semibold">Theirs: {MEETING_FIELDS[field]}</P>
              <pre className="mb-3 max-h-80 overflow-y-auto rounded-lg bg-accent p-3 text-sm whitespace-pre-wrap wrap-break-word">
                {(field === 'startsAt'
                  ? formatDateTime(theirs.meeting.startsAt)
                  : theirs.meeting[field]) || '(left empty)'}
              </pre>
            </section>
          ))}
        </div>
      )}
    </MeetingForm>
  )
}

function MeetingDetails({ meeting, onEdit }: { meeting: Meeting; onEdit: () => void }) {
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [confirming, setConfirming] = useState(false)
  const list = `/teams/${meeting.team.id}?tab=meetings`
  const remove = useMutation({
    ...orpc.meetings.remove.mutationOptions(),
    onSuccess: (r) => {
      showToast(r.message, 'success')
      router.replace(list)
      void queryClient.invalidateQueries({ queryKey: orpc.meetings.list.key() })
    },
    onError: (err: unknown) => {
      setConfirming(false)
      showToast((err as Error).message, 'error')
    },
  })
  return (
    <>
      <H1 className="wrap-break-word">{meeting.title}</H1>
      <dl className="mb-4 flex flex-col gap-2 wrap-break-word [&_dd]:m-0 [&_dt]:text-sm [&_dt]:text-text-light">
        <div>
          <dt>When</dt>
          <dd>{formatDateTime(meeting.startsAt)}</dd>
        </div>
        {meeting.place && (
          <div>
            <dt>{MEETING_FIELDS.place}</dt>
            <dd>
              <Linkify text={meeting.place} />
            </dd>
          </div>
        )}
        {meeting.attendees && (
          <div>
            <dt>{MEETING_FIELDS.attendees}</dt>
            <dd className="whitespace-pre-line">{meeting.attendees}</dd>
          </div>
        )}
      </dl>
      <div className="mb-5 flex flex-wrap gap-2">
        <Button onClick={onEdit}>Edit</Button>
        <Button
          variant="secondary"
          href={`/teams/${meeting.team.id}/meetings/new?from=${meeting.id}`}
        >
          Start the next one
        </Button>
        {meeting.canDelete && (
          <Button variant="danger" onClick={() => setConfirming(true)}>
            Delete
          </Button>
        )}
      </div>
      <section
        aria-labelledby="meeting-notes"
        className={`${SECTION_CARD} overflow-hidden [&_strong]:font-semibold`}
      >
        <H2 id="meeting-notes">Notes</H2>
        {meeting.notes ? (
          <Markdown text={meeting.notes} />
        ) : (
          <P className="text-text-light">No notes yet. Press Edit to write them.</P>
        )}
      </section>
      {meeting.updatedBy && (
        <P className="mt-4 text-sm text-text-light">
          Last changed by {meeting.updatedBy}, {formatDateTime(meeting.updatedAt)}.
        </P>
      )}
      <ConfirmDialog
        isOpen={confirming}
        title="Delete this meeting?"
        body="Its notes go too. This cannot be undone."
        confirmLabel="Delete meeting"
        danger
        busy={remove.isPending}
        onConfirm={() => remove.mutate({ id: meeting.id })}
        onClose={() => setConfirming(false)}
      />
    </>
  )
}

/** One meeting of a team, with its notes, to read and edit. */
export default function MeetingPage({
  params,
}: {
  params: Promise<{ id: string; meetingId: string }>
}) {
  const id = Number(use(params).meetingId)
  const { user, loading } = useRequireApproved()
  const [editing, setEditing] = useState(false)
  const {
    data: meeting,
    isLoading,
    error,
    refetch,
  } = useQuery({
    ...orpc.meetings.getById.queryOptions({ input: { id } }),
    enabled: !!user && Number.isInteger(id),
  })
  if (loading || !user || isLoading) return <PageLoading />
  if (!meeting && failedToLoad(error)) {
    return (
      <main className="container py-5 pb-15">
        <LoadFailed what="this meeting" onRetry={refetch} />
      </main>
    )
  }
  if (!meeting) {
    return (
      <NotFoundCard
        title="Meeting not found"
        message="It may have been deleted, or it is for its team's members only."
      />
    )
  }
  return (
    <main className="container max-w-2xl py-5 pb-15">
      <Link
        href={`/teams/${meeting.team.id}?tab=meetings`}
        className="mb-4 block text-sm text-primary-text underline"
      >
        ← {meeting.team.name} meetings
      </Link>
      {editing ? (
        <>
          <H1>Edit meeting</H1>
          <div className={SECTION_CARD}>
            <EditMeeting meeting={meeting} onDone={() => setEditing(false)} />
          </div>
        </>
      ) : (
        <MeetingDetails meeting={meeting} onEdit={() => setEditing(true)} />
      )}
    </main>
  )
}
