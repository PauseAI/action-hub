'use client'

import { Suspense } from 'react'
import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import Button from '@/components/Button'
import ClaudeEndingNotice from '@/components/ClaudeEndingNotice'
import EmptyState from '@/components/EmptyState'
import FilterDropdown from '@/components/FilterDropdown'
import { H1, H2, H3 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import OpportunityAnswer, { answersFor } from '@/components/OpportunityAnswer'
import OpportunityFacts from '@/components/OpportunityFacts'
import OpportunityFilters from '@/components/OpportunityFilters'
import OpportunityRow from '@/components/OpportunityRow'
import PageLoading from '@/components/PageLoading'
import Tabs from '@/components/Tabs'
import { P } from '@/components/Text'
import Toggle from '@/components/Toggle'
import { useRequireOpportunities } from '@/lib/hooks/auth'
import { useOpportunityFilters } from '@/lib/hooks/opportunity-filters'
import { useUrlParam } from '@/lib/hooks/url-filters'
import { DOING_STATUSES, outcomeLine, todayUtc } from '@/lib/opportunities'
import { findOpportunities, SORT_OPTIONS, sortOpportunities } from '@/lib/opportunity-filters'
import { GROUP_OPTIONS, groupOpportunities, VIEWS } from '@/lib/opportunity-views'
import { orpc } from '@/lib/orpc'
import { canManageOpportunities } from '@/lib/permissions'
import { SECTION_CARD } from '@/lib/ui-classes'

type Opportunity = InferRouterOutputs<AppRouter>['opportunities']['list'][number]
type User = NonNullable<ReturnType<typeof useRequireOpportunities>['user']>
type Answerers = ReturnType<typeof answersFor>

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
  compact = false,
}: {
  id: string
  title: string
  hint?: string
  opportunities: Opportunity[]
  answerers: Answerers
  /** One line each, for a long list. */
  compact?: boolean
}) {
  const Item = compact ? OpportunityRow : OpportunityCard
  if (opportunities.length === 0) return null
  return (
    <section aria-labelledby={id} className="mt-6">
      <H2 id={id}>{title}</H2>
      {hint && <P className="text-text-light">{hint}</P>}
      <ul className={`list-none m-0 ${compact ? `${SECTION_CARD} sm:py-2` : 'p-0'}`}>
        {opportunities.map((o) => (
          <Item key={o.id} opportunity={o} answerers={answerers} />
        ))}
      </ul>
    </section>
  )
}

/** The pages beside the list, for whoever runs Opportunities and for a chapter's lead or deputy. */
const MANAGER_LINKS = [
  { href: '/opportunities/health', label: 'What needs work' },
  { href: '/opportunities/emails', label: 'Weekly emails' },
  { href: '/opportunities/countries', label: 'Countries' },
  { href: '/opportunities/connect-claude', label: 'Connect Claude' },
  { href: '/opportunities/import', label: 'Import' },
]
const CHAPTER_LINKS = [{ href: '/opportunities/countries', label: "Your country's profile" }]

const SORTED_TITLES = {
  '': 'Most urgent and important first',
  date: 'Soonest first',
  newest: 'Newest first',
}

/**
 * What chapters can act on. Someone who runs a chapter sees their country's first, then those for
 * every chapter, then the rest; whoever acts for PauseAI Global sees one list. Someone who does both
 * can switch between the two.
 */
function Opportunities({ user }: { user: User }) {
  const manages = canManageOpportunities(user)
  const view = useOpportunityFilters({ manages })
  const { past, sort, show } = view
  const [elsewhere, setElsewhere] = useUrlParam('elsewhere')
  const [seenAs, setSeenAs] = useUrlParam('as')
  const { data, isLoading, isError, refetch } = useQuery(
    orpc.opportunities.list.queryOptions({ input: { past: show === 'all' ? null : past } }),
  )

  // Kept apart from the list, so that none is missed for its date, a filter or the view.
  const { data: suggestions } = useQuery({
    ...orpc.opportunities.suggestions.queryOptions(),
    enabled: manages,
  })

  const runs = user.access.role ? user.chapter : null
  const chapter = manages && seenAs === 'global' ? null : runs
  // Seen as a chapter, a card offers what its lead or deputies would see.
  const answerers = answersFor(user).filter((a) => !runs || a.chapterId === (chapter?.id ?? null))
  const listed = (data ?? []).filter(
    (o) => (!chapter || !o.commentMoment) && (!manages || o.confirmedAt),
  )
  const found = findOpportunities(listed, view, todayUtc())
  // Past ones come latest first.
  const shown = past && !sort ? found : sortOpportunities(found, sort)
  const of = (relevance: Opportunity['relevance']) => shown.filter((o) => o.relevance === relevance)
  const others = of('other')
  // What someone is looking for may be another country's.
  const othersOpen = elsewhere !== '' || view.narrowed
  const global = answersFor(user).filter((a) => a.chapterId === null)
  const main = shown.filter((o) => !o.commentMoment)
  const clearButton = (
    <Button variant="outline" size="sm" onClick={view.clear}>
      Clear filters
    </Button>
  )

  return (
    <main className="container py-5 pb-15">
      {canManageOpportunities(user) && <ClaudeEndingNotice />}
      <div className="mb-3 flex items-center justify-between gap-3">
        <H1 className="m-0">Opportunities</H1>
        {/* Short on a phone, where it shares a line with the title. */}
        <Button
          href={manages ? '/opportunities/new' : '/opportunities/suggest'}
          aria-label={manages ? 'Add an opportunity' : 'Suggest an opportunity'}
          className="gap-1!"
        >
          {manages ? 'Add' : 'Suggest'}
          <span className="hidden sm:inline">an opportunity</span>
        </Button>
      </div>
      <P className="hidden text-text-light sm:block">
        Consultations, elections, conferences and other moments a chapter can act on. Say which you
        are doing, so others can see who is on what.
      </P>
      <nav aria-label="More about opportunities" className="mb-3 flex flex-wrap gap-x-4">
        {(manages ? MANAGER_LINKS : CHAPTER_LINKS).map(({ href, label }) => (
          <Link key={href} href={href} className="py-1 text-sm text-primary-text underline">
            {label}
          </Link>
        ))}
      </nav>
      {runs && manages && (
        <div className="mb-4">
          <Toggle checked={!chapter} onChange={(e) => setSeenAs(e.target.checked ? 'global' : '')}>
            See PauseAI Global&apos;s view
          </Toggle>
        </div>
      )}
      {!past && (
        <Group
          id="suggestions"
          title="Suggestions to check"
          hint="From chapters. No other chapter sees one until it is confirmed."
          opportunities={suggestions ?? []}
          answerers={global}
          compact
        />
      )}
      <Tabs
        role="tablist"
        className="mb-4"
        tabs={[
          { key: '', label: 'Current' },
          { key: 'past', label: 'Past' },
          { key: 'all', label: 'All' },
        ]}
        activeTab={show}
        onChange={(key) => view.set('show', key)}
      />
      <OpportunityFilters view={view} found={found.length} />
      {listed.length > 0 && (
        <div className="flex flex-wrap items-center gap-3">
          <P role="status" className="m-0">
            {view.narrowed
              ? `${found.length} of ${listed.length} match`
              : `${listed.length} ${listed.length === 1 ? 'opportunity' : 'opportunities'}`}
          </P>
          {view.narrowed && clearButton}
          <div className="ml-auto flex flex-wrap items-center gap-2">
            {!chapter && (
              <>
                <FilterDropdown
                  id="opportunities-views"
                  label="Views"
                  ariaLabel="Views"
                  value=""
                  options={VIEWS}
                  onChange={view.open}
                  compact
                />
                <FilterDropdown
                  id="opportunities-group"
                  label="Group by"
                  ariaLabel="Group by"
                  value={view.group ?? ''}
                  options={GROUP_OPTIONS}
                  onChange={(value) => view.set('group', value)}
                  compact
                />
              </>
            )}
            <div className="flex items-center gap-2">
              <span aria-hidden="true" className="text-sm text-text-light">
                Sort by
              </span>
              <FilterDropdown
                id="opportunities-sort"
                label={past ? 'Latest' : SORT_OPTIONS[0].label}
                ariaLabel="Sort by"
                value={sort}
                options={view.sorts.map((s) => (past && !s.value ? { ...s, label: 'Latest' } : s))}
                onChange={(value) => view.set('sort', value)}
                compact
              />
            </div>
          </div>
        </div>
      )}
      {isLoading ? (
        <P role="status" className="mt-6 text-text-light">
          Loading…
        </P>
      ) : isError && !data ? (
        <LoadFailed what="opportunities" onRetry={refetch} />
      ) : listed.length > 0 && found.length === 0 ? (
        <div className="mt-6">
          <EmptyState
            title="Nothing matches"
            body="Try fewer filters or other words. Finished ones are under Past."
            action={clearButton}
          />
        </div>
      ) : listed.length === 0 ? (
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
          {others.length > 0 && !othersOpen && (
            <Button variant="outline" className="mt-6" onClick={() => setElsewhere('1')}>
              Show {others.length} for other countries and PauseAI Global
            </Button>
          )}
          {othersOpen && (
            <Group
              id="other-opportunities"
              title="For other countries and PauseAI Global"
              opportunities={others}
              answerers={answerers}
            />
          )}
        </>
      ) : (
        <>
          {view.group &&
            groupOpportunities(main, view.group, todayUtc(), {
              keepOrder: past || sort !== '',
            }).map((g) => (
              <Group
                key={g.key}
                id={`group-${g.key}`}
                title={g.title}
                opportunities={g.opportunities}
                answerers={answerers}
                compact
              />
            ))}
          {!view.group && (
            <Group
              id="every-opportunity"
              title={past && !sort ? 'Latest first' : SORTED_TITLES[sort]}
              opportunities={main}
              answerers={answerers}
              compact
            />
          )}
        </>
      )}
      {!chapter && (
        <Group
          id="comment-moments"
          title="Comment moments"
          hint="Something in the news for PauseAI Global to comment on. Chapters do not see these."
          opportunities={shown.filter((o) => o.commentMoment)}
          answerers={global}
          compact
        />
      )}
    </main>
  )
}

export default function OpportunitiesPage() {
  const { user, loading } = useRequireOpportunities()
  if (loading || !user) return <PageLoading />
  return (
    <Suspense fallback={<PageLoading />}>
      <Opportunities user={user} />
    </Suspense>
  )
}
