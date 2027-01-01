'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { H1, H2 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import { friendlyDate } from '@/lib/format-date'
import { useRequireOpportunityManager } from '@/lib/hooks/auth'
import { lastOpportunityList } from '@/lib/hooks/opportunity-filters'
import { todayUtc } from '@/lib/opportunities'
import { findOpportunities, type Filters } from '@/lib/opportunity-filters'
import { orpc } from '@/lib/orpc'
import { SECTION_CARD } from '@/lib/ui-classes'

/** What should be looked at, each as filters of the list, so that a count is what its link opens. */
const CHECKS: { title: string; filters: Filters }[] = [
  { title: 'Urgent, with no guide', filters: { urgency: 'urgent', guide: 'needs' } },
  { title: 'Urgent, with nobody on it', filters: { urgency: 'urgent', who: 'nobody' } },
  { title: 'High importance, with no date', filters: { importance: 'HIGH', when: 'none' } },
]

/** What needs work across Opportunities, for whoever runs them. */
export default function OpportunityHealthPage() {
  const { user, loading } = useRequireOpportunityManager()
  const list = useQuery({
    ...orpc.opportunities.list.queryOptions({ input: { past: false } }),
    enabled: !!user,
  })
  const suggestions = useQuery({
    ...orpc.opportunities.suggestions.queryOptions(),
    enabled: !!user,
  })
  const health = useQuery({ ...orpc.opportunities.health.queryOptions(), enabled: !!user })
  if (loading || !user) return <PageLoading />
  const queries = [list, suggestions, health]
  const failed = queries.some((q) => q.isError && !q.data)
  if (!failed && queries.some((q) => !q.data)) return <PageLoading />

  const confirmed = list.data?.filter((o) => o.confirmedAt) ?? []
  // Someone who runs a chapter sees its list unless the address asks for the whole one.
  const whole: Record<string, string> = user.access.role ? { as: 'global' } : {}
  const counts = [
    ...CHECKS.map(({ title, filters }) => ({
      title,
      count: findOpportunities(confirmed, { search: '', filters }, todayUtc()).length,
      href: `/opportunities?${new URLSearchParams({ ...filters, ...whole })}`,
    })),
    { title: 'Suggestions to check', count: suggestions.data?.length ?? 0, href: '/opportunities' },
  ]
  return (
    <main className="container py-5 pb-15">
      <Link href={lastOpportunityList()} className="mb-4 block text-sm text-primary-text underline">
        ← All opportunities
      </Link>
      <H1>What needs work</H1>
      {failed || !health.data ? (
        <LoadFailed
          what="what needs work"
          onRetry={() => queries.forEach((q) => void q.refetch())}
        />
      ) : (
        <>
          <ul className="m-0 mb-5 grid list-none gap-3 p-0 sm:grid-cols-2 xl:grid-cols-4">
            {counts.map(({ title, count, href }) => (
              <li key={title}>
                <Link
                  href={href}
                  aria-label={`${title}: ${count}`}
                  className="block h-full rounded-xl bg-surface p-4 no-underline shadow hover:bg-accent"
                >
                  <span className="block text-3xl font-bold text-heading">{count}</span>
                  <span className="text-brand-text">{title}</span>
                </Link>
              </li>
            ))}
          </ul>
          <section aria-labelledby="idle-chapters" className={`${SECTION_CARD} mb-5`}>
            <H2 id="idle-chapters">Chapters with nothing of their own</H2>
            <P className="text-text-light">
              No current opportunity names their country. Those for all chapters do not count.
            </P>
            {health.data.idleChapters.length === 0 ? (
              <P className="mb-0">Every chapter has one.</P>
            ) : (
              <ul
                aria-labelledby="idle-chapters"
                className="m-0 flex list-none flex-wrap gap-2 p-0"
              >
                {health.data.idleChapters.map((name) => (
                  <li key={name} className="rounded-full bg-chip px-3 py-1 text-sm text-chip-text">
                    {name}
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section aria-labelledby="scans" className={SECTION_CARD}>
            <H2 id="scans">Scans</H2>
            <P className="text-text-light">
              When each last connected. A scan can connect and then fail before it saves anything.
            </P>
            {health.data.scans.length === 0 ? (
              <P className="mb-0">No Claude or API token can add opportunities at the moment.</P>
            ) : (
              <ul aria-labelledby="scans" className="m-0 list-none p-0">
                {health.data.scans.map((s) => (
                  <li key={s.key} className="mb-2 flex flex-wrap justify-between gap-x-4">
                    <span>{s.name}</span>
                    <span className="text-text-light">
                      {s.lastConnected ? friendlyDate(s.lastConnected) : 'Not connected yet'}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </main>
  )
}
