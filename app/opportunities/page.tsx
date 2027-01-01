'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import Button from '@/components/Button'
import EmptyState from '@/components/EmptyState'
import FilterDropdown, { useFilterOptions } from '@/components/FilterDropdown'
import { H1, H2, H3 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import OpportunityAnswer, { answersFor } from '@/components/OpportunityAnswer'
import OpportunityFacts from '@/components/OpportunityFacts'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import { useRequireOpportunities } from '@/lib/hooks/auth'
import { compareByLabel, DOING_STATUSES, isPickedUp, outcomeLine } from '@/lib/opportunities'
import { orpc } from '@/lib/orpc'
import { canManageOpportunities } from '@/lib/permissions'
import { SECTION_CARD } from '@/lib/ui-classes'

type Opportunity = InferRouterOutputs<AppRouter>['opportunities']['list'][number]
type Answerers = ReturnType<typeof answersFor>

const SHOW = [
  { value: 'current', label: 'Everything to come' },
  { value: 'unclaimed', label: 'Urgent, nobody on it' },
  { value: 'past', label: 'Past' },
] as const

function OpportunityCard({
  opportunity: o,
  answerers,
}: {
  opportunity: Opportunity
  answerers: Answerers
}) {
  const doing = o.responses.filter(
    (r) => DOING_STATUSES.includes(r.status) && !answerers.some((a) => a.chapterId === r.chapterId),
  )
  return (
    <li className={`${SECTION_CARD} mb-4 overflow-hidden wrap-break-word`}>
      <H3>
        <Link href={`/opportunities/${o.id}`} className="underline">
          {o.title}
        </Link>
      </H3>
      <OpportunityFacts opportunity={o} />
      <P className="line-clamp-3">{o.summary}</P>
      {o.past && <P className="text-sm">{outcomeLine(o.responses)}</P>}
      {!o.past && doing.length > 0 && (
        <P className="text-sm">Also doing this: {doing.map((r) => r.chapterName).join(', ')}</P>
      )}
      <div className="flex flex-col gap-2">
        {answerers.map((a) => (
          <OpportunityAnswer key={a.name} opportunity={o} {...a} />
        ))}
      </div>
    </li>
  )
}

function Group({
  id,
  title,
  hint,
  opportunities,
  answerers,
}: {
  id: string
  title: string
  hint?: string
  opportunities: Opportunity[]
  answerers: Answerers
}) {
  if (opportunities.length === 0) return null
  return (
    <section aria-labelledby={id} className="mt-6">
      <H2 id={id}>{title}</H2>
      {hint && <P className="text-text-light">{hint}</P>}
      <ul className="list-none p-0 m-0">
        {opportunities.map((o) => (
          <OpportunityCard key={o.id} opportunity={o} answerers={answerers} />
        ))}
      </ul>
    </section>
  )
}

/**
 * What chapters can act on. Someone who runs a chapter sees their country's first, then those for
 * every chapter, then the rest; whoever acts for PauseAI Global sees one list. Someone who does both
 * can switch between the two.
 */
export default function OpportunitiesPage() {
  const { user, loading } = useRequireOpportunities()
  const show = useFilterOptions(SHOW, 'current')
  const [elsewhere, setElsewhere] = useState(false)
  const [seenAs, setSeenAs] = useState<'chapter' | 'global'>('chapter')
  const past = show.value === 'past'
  const { data, isLoading, isError, refetch } = useQuery({
    ...orpc.opportunities.list.queryOptions({ input: { past } }),
    enabled: !!user,
  })
  if (loading || !user) return <PageLoading />

  const shown = (data ?? []).filter(
    (o) => show.value !== 'unclaimed' || (o.urgent && !isPickedUp(o)),
  )
  const runs = user.access.role ? user.chapter : null
  const chapter = seenAs === 'chapter' ? runs : null
  // Seen as a chapter, a card offers what its lead or deputies would see.
  const answerers = answersFor(user).filter((a) => !runs || a.chapterId === (chapter?.id ?? null))
  const of = (relevance: Opportunity['relevance']) => shown.filter((o) => o.relevance === relevance)
  const others = of('other').filter((o) => !o.commentMoment)
  const chapterOnes = shown.filter((o) => !o.commentMoment)
  const commentMoments = shown.filter((o) => o.commentMoment)
  const global = answersFor(user).filter((a) => a.chapterId === null)

  return (
    <main className="container py-5 pb-15">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <H1>Opportunities</H1>
        {canManageOpportunities(user) && (
          <div className="flex flex-wrap gap-2">
            <Button href="/opportunities/import" variant="secondary">
              Import
            </Button>
            <Button href="/opportunities/new">Add an opportunity</Button>
          </div>
        )}
      </div>
      <P className="text-text-light">
        Consultations, elections, conferences and other moments a chapter can act on. Say which you
        are doing, so others can see who is on what.
      </P>
      <div className="grid max-w-3xl gap-4 sm:grid-cols-2">
        <FilterDropdown id="opportunities-show" label="Show" ariaLabel="Show" {...show} />
        {runs && canManageOpportunities(user) && (
          <FilterDropdown
            id="opportunities-seen-as"
            label="See it as"
            ariaLabel="See it as"
            value={seenAs}
            onChange={setSeenAs}
            options={[
              { value: 'chapter', label: `${runs.name}'s lead or deputy` },
              { value: 'global', label: 'PauseAI Global' },
            ]}
          />
        )}
      </div>
      {isLoading ? (
        <P role="status" className="mt-6 text-text-light">
          Loading…
        </P>
      ) : isError && !data ? (
        <LoadFailed what="opportunities" onRetry={refetch} />
      ) : (chapter ? chapterOnes : shown).length === 0 ? (
        <div className="mt-6">
          <EmptyState title="Nothing here right now" />
        </div>
      ) : chapter ? (
        <>
          <Group
            id="own-opportunities"
            title={`For ${chapter.name}`}
            opportunities={of('own')}
            answerers={answerers}
          />
          <Group
            id="all-chapters-opportunities"
            title="For all chapters"
            opportunities={of('allChapters')}
            answerers={answerers}
          />
          {others.length > 0 && !elsewhere && (
            <Button variant="outline" className="mt-6" onClick={() => setElsewhere(true)}>
              Show {others.length} for other countries and PauseAI Global
            </Button>
          )}
          {elsewhere && (
            <Group
              id="other-opportunities"
              title="For other countries and PauseAI Global"
              opportunities={others}
              answerers={answerers}
            />
          )}
        </>
      ) : (
        <Group
          id="every-opportunity"
          title={past ? 'Latest first' : 'Most urgent and important first'}
          opportunities={past ? chapterOnes : chapterOnes.toSorted(compareByLabel)}
          answerers={answerers}
        />
      )}
      {!chapter && (
        <Group
          id="comment-moments"
          title="Comment moments"
          hint="Something in the news for PauseAI Global to comment on. Chapters do not see these."
          opportunities={commentMoments}
          answerers={global}
        />
      )}
    </main>
  )
}
