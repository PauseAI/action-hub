'use client'

import { use, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ORPCError } from '@orpc/client'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import { H1 } from '@/components/Heading'
import { useLeaveGuard } from '@/components/LeaveGuard'
import LoadFailed from '@/components/LoadFailed'
import NotFoundCard from '@/components/NotFoundCard'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import Textarea from '@/components/ui/Textarea'
import { useRequireApproved } from '@/lib/hooks/auth'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { DEFAULT_TEMPLATE } from '@/lib/meetings'
import { failedToLoad } from '@/lib/opportunities'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

function TemplateForm({ teamId, stored }: { teamId: number; stored: string | null }) {
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  // The template the writer has seen, which a save is checked against.
  const [base, setBase] = useState(stored)
  const [text, setText] = useState(stored ?? DEFAULT_TEMPLATE)
  /** What someone else saved first. */
  const [theirs, setTheirs] = useState<string | null>(null)
  const back = () => router.push(`/teams/${teamId}?tab=meetings`)
  const save = useMutation({
    mutationFn: async () => {
      try {
        return await orpc.meetings.saveTemplate.call({
          teamId,
          basedOn: { meetingTemplate: base },
          meetingTemplate: text,
        })
      } catch (err) {
        if (!(err instanceof ORPCError) || err.code !== 'CONFLICT') throw err
        const query = orpc.meetings.list.queryOptions({ input: { teamId } })
        const { team } = await queryClient.fetchQuery({ ...query, staleTime: 0 })
        return { latest: team.meetingTemplate }
      }
    },
    onSuccess: async (result) => {
      if ('latest' in result) {
        setBase(result.latest)
        setTheirs(result.latest ?? DEFAULT_TEMPLATE)
        return
      }
      showToast(result.message, 'success')
      await queryClient.invalidateQueries({ queryKey: orpc.meetings.list.key() })
      back()
    },
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
  })
  const saved = save.isSuccess && !('latest' in save.data)
  const guard = useLeaveGuard(text !== (base ?? DEFAULT_TEMPLATE) && !saved)
  return (
    <>
      <form
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault()
          save.mutate()
        }}
      >
        <div>
          <FormLabel htmlFor="meeting-template">Template</FormLabel>
          <Textarea
            id="meeting-template"
            rows={14}
            maxLength={LONGER_FIELDS.meetingTemplate}
            disabled={save.isPending}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <P className="mt-1 mb-0 text-sm text-text-light">
            Markdown works here: headings, lists, bold and links.
          </P>
        </div>
        {theirs !== null && (
          <div role="alert" className="rounded-lg border-2 border-error p-4">
            <P>
              <strong className="font-semibold">
                Not saved yet: someone else changed the template while you were writing.
              </strong>{' '}
              Copy anything of theirs you want to keep into yours, then save again. Your text
              replaces theirs.
            </P>
            <section aria-label="Their version">
              <pre className="m-0 max-h-80 overflow-y-auto rounded-lg bg-accent p-3 text-sm whitespace-pre-wrap wrap-break-word">
                {theirs || '(left empty)'}
              </pre>
            </section>
          </div>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={save.isPending}>
            Save
          </Button>
          <Button
            type="button"
            variant="secondary"
            disabled={save.isPending}
            onClick={() => guard.leave(back)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={save.isPending || text === DEFAULT_TEMPLATE}
            onClick={() => setText(DEFAULT_TEMPLATE)}
          >
            Use the default
          </Button>
        </div>
      </form>
      {guard.dialog}
    </>
  )
}

/** What a team's new meetings have in their notes to start with. */
export default function MeetingTemplatePage({ params }: { params: Promise<{ id: string }> }) {
  const teamId = Number(use(params).id)
  const { user, loading } = useRequireApproved()
  const { data, isLoading, error, refetch } = useQuery({
    ...orpc.meetings.list.queryOptions({ input: { teamId } }),
    enabled: !!user && Number.isInteger(teamId),
  })
  if (loading || !user || isLoading) return <PageLoading />
  if (!data && failedToLoad(error)) {
    return (
      <main className="container py-5 pb-15">
        <LoadFailed what="the template" onRetry={refetch} />
      </main>
    )
  }
  if (!data) {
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
        ← {data.team.name} meetings
      </Link>
      <H1>Notes template</H1>
      <P className="text-text-light">
        Every new meeting of the team starts with this in its notes. Meetings already added stay as
        they are.
      </P>
      <div className={SECTION_CARD}>
        <TemplateForm teamId={teamId} stored={data.team.meetingTemplate} />
      </div>
    </main>
  )
}
