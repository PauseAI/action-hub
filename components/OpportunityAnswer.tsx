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
import Input from '@/components/ui/Input'
import Textarea from '@/components/ui/Textarea'
import type { ChapterAccess } from '@/lib/chapter-access'
import { DOING_STATUSES } from '@/lib/opportunities'
import { ANSWER_LABELS, ANSWER_VARIANTS } from '@/lib/opportunity-labels'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'

type Opportunity = InferRouterOutputs<AppRouter>['opportunities']['list'][number]
type Answered = Pick<Opportunity, 'id' | 'title' | 'level' | 'responses'>
/** What goes with an answer. */
type Details = { note: string; link: string }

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
  withDetails = false,
}: {
  opportunity: Answered
  /** Null: PauseAI Global. */
  chapterId: number | null
  name: string
  /** Offers every answer, and a note and link beside one already given. */
  withDetails?: boolean
}) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  // Held here, so that it outlives a new version of the answer. Null while nothing is typed.
  const [draft, setDraft] = useState<Details | null>(null)
  const current = opportunity.responses.find((r) => r.chapterId === chapterId)
  const mutation = useMutation({
    ...orpc.opportunities.answer.mutationOptions(),
    onSuccess: (r) => showToast(r.message, 'success'),
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error'),
    // After a refusal too, which means the answer shown is out of date.
    onSettled: () => queryClient.invalidateQueries({ queryKey: orpc.opportunities.key() }),
  })
  const saved = { note: current?.note ?? '', link: current?.link ?? '' }
  const answer = (
    status: OpportunityStatus,
    details: Details = { note: '', link: '' },
    onSaved?: () => void,
  ) =>
    mutation.mutate(
      {
        opportunityId: opportunity.id,
        chapterId,
        basedOn: current?.id ?? null,
        status,
        ...details,
      },
      { onSuccess: onSaved },
    )
  const regional =
    withDetails || opportunity.level === 'REGIONAL' || opportunity.level === 'COUNTRY_AND_REGIONAL'
  const button = (
    label: string,
    status: OpportunityStatus,
    variant: 'primary' | 'secondary' | 'ghost',
    details?: Details,
  ) => (
    <Button
      size="sm"
      variant={variant}
      disabled={mutation.isPending}
      aria-label={`${label}: ${opportunity.title}`}
      onClick={() => answer(status, details)}
    >
      {label}
    </Button>
  )

  const doing = current !== undefined && DOING_STATUSES.includes(current.status)
  const done = current?.status === 'DONE'

  return (
    <div role="group" aria-label={`${name}'s answer`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">{name}:</span>
        {current && (
          <Badge variant={ANSWER_VARIANTS[current.status]}>{ANSWER_LABELS[current.status]}</Badge>
        )}
        {doing && button('Mark as done', 'DONE', 'secondary', saved)}
        {!doing && !done && button("We're doing this", 'DOING', 'primary')}
        {regional &&
          !done &&
          // A global admin's PauseAI Global answer is for no region.
          chapterId !== null &&
          current?.status !== 'DOING_REGIONAL' &&
          button('Doing it with our region', 'DOING_REGIONAL', 'secondary', saved)}
        {!current && button('Not for us', 'NOT_FOR_US', 'secondary')}
        {current && button('Take back answer', 'WITHDRAWN', 'ghost')}
      </div>
      {withDetails && current && (
        <DetailsForm
          id={`answer-${chapterId ?? 'global'}`}
          details={draft ?? saved}
          saved={saved}
          busy={mutation.isPending}
          onChange={setDraft}
          onSave={(details) => answer(current.status, details, () => setDraft(null))}
        />
      )}
    </div>
  )
}

function DetailsForm({
  id,
  details,
  saved,
  busy,
  onChange,
  onSave,
}: {
  id: string
  details: Details
  saved: Details
  busy: boolean
  onChange: (details: Details) => void
  onSave: (details: Details) => void
}) {
  const unchanged = details.note.trim() === saved.note && details.link.trim() === saved.link
  return (
    <form
      className="mt-3 flex flex-col gap-3"
      onSubmit={(e) => {
        e.preventDefault()
        onSave(details)
      }}
    >
      <div>
        <FormLabel htmlFor={`${id}-note`}>Note for other chapters</FormLabel>
        <Textarea
          id={`${id}-note`}
          className="min-h-20"
          maxLength={2000}
          value={details.note}
          onChange={(e) => onChange({ ...details, note: e.target.value })}
        />
        <P className="text-sm text-text-light mt-1 mb-0">
          Such as who is working on it. Leads and deputies everywhere can read it.
        </P>
      </div>
      <div>
        <FormLabel htmlFor={`${id}-link`}>Link to what you sent</FormLabel>
        <Input
          id={`${id}-link`}
          type="url"
          placeholder="https://"
          maxLength={2000}
          value={details.link}
          onChange={(e) => onChange({ ...details, link: e.target.value })}
        />
      </div>
      <div>
        <Button type="submit" size="sm" variant="secondary" disabled={busy || unchanged}>
          Save note and link
        </Button>
      </div>
    </form>
  )
}
