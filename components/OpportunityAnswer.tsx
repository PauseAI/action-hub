'use client'

import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { OpportunityStatus } from '@/generated/prisma/enums'
import type { AppRouter } from '@/server/router'
import { Badge } from '@/components/Badge'
import Button from '@/components/Button'
import FormLabel from '@/components/FormLabel'
import { P } from '@/components/Text'
import Textarea from '@/components/ui/Textarea'
import type { ChapterAccess } from '@/lib/chapter-access'
import { ANSWER_LABELS, ANSWER_VARIANTS } from '@/lib/opportunity-labels'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'

type Opportunity = InferRouterOutputs<AppRouter>['opportunities']['list'][number]
type Answered = Pick<Opportunity, 'id' | 'title' | 'responses'>

/** Who a person answers for: the chapter they run, PauseAI Global as a global admin, or both. */
export function answersFor(user: {
  chapter: { id: number; name: string } | null
  access: ChapterAccess
}): { chapterId: number | null; name: string }[] {
  const answerers = []
  if (user.access.role && user.chapter) {
    answerers.push({ chapterId: user.chapter.id, name: user.chapter.name })
  }
  if (user.access.globalAdmin) answerers.push({ chapterId: null, name: 'PauseAI Global' })
  return answerers
}

/** One chapter's answer to an opportunity, with one click to give it, change it or take it back. */
export default function OpportunityAnswer({
  opportunity,
  chapterId,
  name,
  withNote = false,
}: {
  opportunity: Answered
  /** Null: PauseAI Global. */
  chapterId: number | null
  name: string
  /** Offers a note beside an answer already given. */
  withNote?: boolean
}) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  // Held here, so that it outlives a new version of the answer. Null while nothing is typed.
  const [draft, setDraft] = useState<string | null>(null)
  const current = opportunity.responses.find((r) => r.chapterId === chapterId)
  const mutation = useMutation({
    ...orpc.opportunities.answer.mutationOptions(),
    onSuccess: (r) => showToast(r.message, 'success'),
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error'),
    // After a refusal too, which means the answer shown is out of date.
    onSettled: () => queryClient.invalidateQueries({ queryKey: orpc.opportunities.key() }),
  })
  const answer = (status: OpportunityStatus, note: string | null = null, onSaved?: () => void) =>
    mutation.mutate(
      { opportunityId: opportunity.id, chapterId, basedOn: current?.id ?? null, status, note },
      { onSuccess: onSaved },
    )
  const button = (
    label: string,
    status: OpportunityStatus,
    variant: 'primary' | 'secondary' | 'ghost',
    note?: string | null,
  ) => (
    <Button
      size="sm"
      variant={variant}
      disabled={mutation.isPending}
      aria-label={`${label}: ${opportunity.title}`}
      onClick={() => answer(status, note)}
    >
      {label}
    </Button>
  )

  return (
    <div role="group" aria-label={`${name}'s answer`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{name}:</span>
        {current && (
          <Badge variant={ANSWER_VARIANTS[current.status]}>{ANSWER_LABELS[current.status]}</Badge>
        )}
        {current?.status === 'DOING' && button('Mark as done', 'DONE', 'secondary', current.note)}
        {current?.status !== 'DOING' &&
          current?.status !== 'DONE' &&
          button("We're doing this", 'DOING', 'primary')}
        {!current && button('Not for us', 'NOT_FOR_US', 'secondary')}
        {current && button('Take back answer', 'WITHDRAWN', 'ghost')}
      </div>
      {withNote && current && (
        <NoteForm
          id={`answer-note-${chapterId ?? 'global'}`}
          text={draft ?? current.note ?? ''}
          saved={current.note ?? ''}
          busy={mutation.isPending}
          onChange={setDraft}
          onSave={(note) => answer(current.status, note, () => setDraft(null))}
        />
      )}
    </div>
  )
}

function NoteForm({
  id,
  text,
  saved,
  busy,
  onChange,
  onSave,
}: {
  id: string
  text: string
  saved: string
  busy: boolean
  onChange: (text: string) => void
  onSave: (note: string) => void
}) {
  return (
    <form
      className="mt-3"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(text)
      }}
    >
      <FormLabel htmlFor={id}>Note for other chapters</FormLabel>
      <Textarea
        id={id}
        className="min-h-20"
        maxLength={2000}
        value={text}
        onChange={(e) => onChange(e.target.value)}
      />
      <P className="text-sm text-text-light mt-1">
        Such as who is working on it. Leads and deputies everywhere can read it.
      </P>
      <Button type="submit" size="sm" variant="secondary" disabled={busy || text.trim() === saved}>
        Save note
      </Button>
    </form>
  )
}
