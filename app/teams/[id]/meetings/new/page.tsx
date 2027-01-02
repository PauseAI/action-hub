'use client'

import { use, useState } from 'react'
import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { OpenActionPoints } from '@/components/ActionPoints'
import { H1 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import MeetingForm from '@/components/MeetingForm'
import NotFoundCard from '@/components/NotFoundCard'
import PageLoading from '@/components/PageLoading'
import UnsavedMeeting from '@/components/UnsavedMeeting'
import { useRequireApproved } from '@/lib/hooks/auth'
import { draftKey, dropDraft, readDraft } from '@/lib/meeting-draft'
import {
  DEFAULT_TEMPLATE,
  meetingInput,
  nextStart,
  sameMeeting,
  toLocalInput,
  type MeetingValues,
} from '@/lib/meetings'
import { failedToLoad } from '@/lib/opportunities'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

function NewMeetingForm({
  teamId,
  userId,
  people,
  template,
  last,
}: {
  teamId: number
  userId: number
  people: { id: number; name: string }[]
  /** What the notes start with. */
  template: string
  /** The meeting this one follows. */
  last?: { title: string; startsAt: Date; place: string | null }
}) {
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [opened] = useState<MeetingValues>(() => ({
    title: last?.title ?? '',
    startsAt: toLocalInput(nextStart(last?.startsAt)),
    place: last?.place ?? '',
    // Nobody has come yet.
    attendees: '',
    notes: template,
  }))
  const [values, setValues] = useState(opened)
  const draftAs = draftKey(userId, `team-${teamId}`)
  const [left, setLeft] = useState(() => readDraft(draftAs))
  const create = useMutation({
    ...orpc.meetings.create.mutationOptions(),
    onSuccess: ({ id }) => {
      dropDraft(draftAs)
      showToast('Meeting added', 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.meetings.key() })
      router.replace(`/teams/${teamId}/meetings/${id}`)
    },
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
  })
  if (left) {
    return (
      <UnsavedMeeting
        onResume={() => {
          setValues(left.values)
          setLeft(null)
        }}
        onDiscard={() => {
          dropDraft(draftAs)
          setLeft(null)
        }}
      />
    )
  }
  return (
    <MeetingForm
      values={values}
      onChange={setValues}
      people={people}
      unsaved={!sameMeeting(values, opened) && !create.isSuccess}
      draftAs={draftAs}
      busy={create.isPending || create.isSuccess}
      locked={create.isPending || create.isSuccess}
      onSave={() => create.mutate({ teamId, ...meetingInput(values) })}
      onCancel={() => router.push(`/teams/${teamId}?tab=meetings`)}
    />
  )
}

/** A new meeting, or with `?from=` the one after that, which starts from its details. */
export default function NewMeetingPage({ params }: { params: Promise<{ id: string }> }) {
  const teamId = Number(use(params).id)
  const from = Number(useSearchParams().get('from')) || null
  const { user, loading } = useRequireApproved()
  const team = useQuery({
    ...orpc.meetings.list.queryOptions({ input: { teamId } }),
    enabled: !!user && Number.isInteger(teamId),
  })
  const last = useQuery({
    ...orpc.meetings.getById.queryOptions({ input: { id: from ?? 0 } }),
    enabled: !!user && from !== null,
  })
  // The form copies the template when it opens, so it waits for one fetched since.
  const fetching = team.isLoading || (team.isFetching && !team.isFetchedAfterMount)
  if (loading || !user || fetching || last.isLoading) return <PageLoading />
  const failed = [team, last].find((q) => !q.data && failedToLoad(q.error))
  if (failed) {
    return (
      <main className="container py-5 pb-15">
        <LoadFailed what="this team's meetings" onRetry={() => failed.refetch()} />
      </main>
    )
  }
  if (!team.data) {
    return (
      <NotFoundCard
        title="Team not found"
        message="This team doesn't exist, or its meetings are for its members only."
      />
    )
  }
  return (
    <main className="container max-w-2xl py-5 pb-15">
      <Link
        href={`/teams/${teamId}?tab=meetings`}
        className="mb-4 block text-sm text-primary-text underline"
      >
        ← {team.data.team.name} meetings
      </Link>
      <H1>New meeting</H1>
      <div className={SECTION_CARD}>
        <NewMeetingForm
          teamId={teamId}
          userId={user.id}
          people={team.data.people}
          template={team.data.team.meetingTemplate ?? DEFAULT_TEMPLATE}
          last={last.data}
        />
      </div>
      {last.data && <OpenActionPoints meetingId={last.data.id} />}
    </main>
  )
}
