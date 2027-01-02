'use client'

import { use, useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { Badge } from '@/components/Badge'
import Button from '@/components/Button'
import { H1, H2 } from '@/components/Heading'
import Linkify from '@/components/Linkify'
import Markdown from '@/components/Markdown'
import LoadFailed from '@/components/LoadFailed'
import NotFoundCard from '@/components/NotFoundCard'
import OpportunityAnswer, { answersFor } from '@/components/OpportunityAnswer'
import OpportunityFacts from '@/components/OpportunityFacts'
import PageLoading from '@/components/PageLoading'
import SuggestionCheck from '@/components/SuggestionCheck'
import { P } from '@/components/Text'
import TextLink from '@/components/TextLink'
import { formatDateTime } from '@/lib/format-date'
import { useRequireOpportunities } from '@/lib/hooks/auth'
import { lastOpportunityList } from '@/lib/hooks/opportunity-filters'
import { ACCESS_POINT_LABELS, ANSWER_LABELS, ANSWER_VARIANTS } from '@/lib/opportunity-labels'
import { failedToLoad } from '@/lib/opportunities'
import { orpc } from '@/lib/orpc'
import { canManageOpportunities } from '@/lib/permissions'
import { SECTION_CARD } from '@/lib/ui-classes'

const CARD = `${SECTION_CARD} mb-5 overflow-hidden wrap-break-word`

const AnswerLink = ({ href }: { href: string }) => (
  <TextLink href={href} target="_blank" rel="noopener noreferrer">
    What they sent
  </TextLink>
)

/** Every version of every chapter's answer, fetched once someone asks for it. */
function AnswerHistory({ opportunityId }: { opportunityId: number }) {
  const [open, setOpen] = useState(false)
  const { data, isError, refetch } = useQuery({
    ...orpc.opportunities.answerHistory.queryOptions({ input: { opportunityId } }),
    enabled: open,
  })
  return (
    <div className="mt-3">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="cursor-pointer border-0 bg-transparent p-0 text-sm text-primary-text underline"
      >
        History of answers
      </button>
      {open && isError && !data && <LoadFailed what="the history" onRetry={refetch} />}
      {open && data?.length === 0 && <P className="mt-3 text-sm">No answers so far.</P>}
      {open && data && data.length > 0 && (
        <ol aria-label="History of answers" className="mt-3 list-none p-0 text-sm">
          {data.map((a) => (
            <li key={a.id} className="mb-2">
              <strong className="font-semibold">{a.chapterName}</strong>: {ANSWER_LABELS[a.status]}
              {a.note && <> · {a.note}</>}
              {a.link && (
                <>
                  {' · '}
                  <AnswerLink href={a.link} />
                </>
              )}
              <span className="block text-text-light">
                {a.respondedBy && `${a.respondedBy}, `}
                {formatDateTime(a.answeredAt)}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export default function OpportunityPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number(use(params).id)
  const { user, loading } = useRequireOpportunities()
  const {
    data: o,
    isLoading,
    error,
    refetch,
  } = useQuery({
    ...orpc.opportunities.getById.queryOptions({ input: { id } }),
    enabled: !!user && Number.isInteger(id),
  })
  if (loading || !user || isLoading) return <PageLoading />
  if (!o && failedToLoad(error)) {
    return (
      <main className="container py-5 pb-15">
        <LoadFailed what="this opportunity" onRetry={refetch} />
      </main>
    )
  }
  if (!o) {
    return (
      <NotFoundCard title="Opportunity not found" message="It may have been given a wrong link.">
        <Button href={lastOpportunityList()} variant="outline">
          All opportunities
        </Button>
      </NotFoundCard>
    )
  }

  const answerers = answersFor(user)
  return (
    <main className="container py-5 pb-15">
      <Link href={lastOpportunityList()} className="mb-4 block text-sm text-primary-text underline">
        ← All opportunities
      </Link>
      <div className={CARD}>
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <H1 className="m-0 min-w-0">{o.title}</H1>
          {canManageOpportunities(user) && (
            <Button href={`/opportunities/${o.id}/edit`} variant="secondary" size="sm">
              Edit
            </Button>
          )}
        </div>
        <OpportunityFacts opportunity={o} />
        <P className="whitespace-pre-line">
          <Linkify text={o.summary} />
        </P>
        {o.accessPoints.length > 0 && (
          <P className="text-sm text-text-light">
            Ways in: {o.accessPoints.map((p) => ACCESS_POINT_LABELS[p]).join(', ')}
          </P>
        )}
        {o.sourceUrl && (
          <P className="mb-0">
            <TextLink href={o.sourceUrl} target="_blank" rel="noopener noreferrer">
              Read the source
            </TextLink>
          </P>
        )}
      </div>

      {!o.confirmedAt && canManageOpportunities(user) && (
        <SuggestionCheck id={o.id} suggestedBy={o.suggestedBy} />
      )}

      <section aria-labelledby="who-is-on-it" className={CARD}>
        <H2 id="who-is-on-it">Who is on it</H2>
        <div className="mb-4 flex flex-col gap-4">
          {answerers.map((a) => (
            <OpportunityAnswer key={a.name} opportunity={o} {...a} withDetails />
          ))}
        </div>
        {o.responses.length === 0 ? (
          <P className="text-text-light">Nobody has answered yet.</P>
        ) : (
          <ul aria-label="Answers" className="list-none p-0 m-0">
            {o.responses.map((r) => (
              <li key={r.id} className="mb-2">
                <strong className="mr-2 font-semibold">{r.chapterName}</strong>
                <Badge variant={ANSWER_VARIANTS[r.status]}>{ANSWER_LABELS[r.status]}</Badge>
                {r.note && <P className="m-0 text-sm whitespace-pre-line">{r.note}</P>}
                {r.link && (
                  <P className="m-0 text-sm">
                    <AnswerLink href={r.link} />
                  </P>
                )}
              </li>
            ))}
          </ul>
        )}
        <AnswerHistory opportunityId={o.id} />
      </section>

      {o.suggestedAction && (
        <section aria-labelledby="what-to-do" className={CARD}>
          <H2 id="what-to-do">What to do next</H2>
          <P className="mb-0 whitespace-pre-line">
            <Linkify text={o.suggestedAction} />
          </P>
        </section>
      )}
      {(o.sharedDraftUrl || o.sharedDraftPlanned) && (
        <section aria-labelledby="shared-draft" className={CARD}>
          <H2 id="shared-draft">Shared draft</H2>
          <P className="mb-0">
            {o.sharedDraftUrl ? (
              <TextLink href={o.sharedDraftUrl} target="_blank" rel="noopener noreferrer">
                Open the draft to share or adapt
              </TextLink>
            ) : (
              'PauseAI is writing a draft for chapters to share. It will be linked here.'
            )}
          </P>
        </section>
      )}
      {o.guide && (
        <section aria-labelledby="guide" className={CARD}>
          <H2 id="guide">Step-by-step guide</H2>
          <Markdown text={o.guide} />
        </section>
      )}
      {o.outcomeNote && (
        <section aria-labelledby="outcome" className={CARD}>
          <H2 id="outcome">What came of it</H2>
          <P className="mb-0 whitespace-pre-line">{o.outcomeNote}</P>
        </section>
      )}
    </main>
  )
}
