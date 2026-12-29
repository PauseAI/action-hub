'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import Button from '@/components/Button'
import FilterDropdown from '@/components/FilterDropdown'
import { H1, H2 } from '@/components/Heading'
import ReportStatusBadge from '@/components/ReportStatusBadge'
import { P } from '@/components/Text'
import { PURPOSES } from '@/lib/chapter-tools'
import { downloadCsv } from '@/lib/download'
import { formatDate, formatUtcDate } from '@/lib/format-date'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { plural } from '@/lib/plural'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

/** Which chapters have a plan and have reported for a quarter, and what the reports add up to. */
export default function ChapterReportsOverviewPage() {
  const { user, loading } = useRequireAdmin()
  const showToast = useToast()
  const [chosen, setChosen] = useState<string>()
  const { data, error, refetch, isPlaceholderData } = useQuery({
    ...orpc.admin.chapterReports.overview.queryOptions({ input: { quarter: chosen } }),
    enabled: !!user?.isAdmin,
    placeholderData: (previous) => previous,
  })
  const download = useMutation({
    ...orpc.admin.chapterReports.exportCsv.mutationOptions(),
    onSuccess: (csv, { quarter }) => downloadCsv(`chapter-reports-${quarter}.csv`, csv),
    onError: (err: Error) => showToast(err.message, 'error'),
  })
  if (loading || !user?.isAdmin) return null
  if (!data) {
    if (!error) return null
    return (
      <main className="container py-5 pb-15">
        <H1>Chapter plans and reports</H1>
        <P>The reports could not load.</P>
        <Button variant="secondary" onClick={() => void refetch()}>
          Try again
        </Button>
      </main>
    )
  }

  const { quarter, quarters, chapters, totals, submittedCount } = data
  const late = chapters.filter((c) => c.status.late && c.status.state !== 'submitted').length
  const noPlan = chapters.filter((c) => !c.planUpdatedAt).length

  return (
    <main className="container py-5 pb-15">
      <H1>Chapter plans and reports</H1>
      <div className="flex gap-3 items-end flex-wrap mb-5">
        <FilterDropdown
          id="report-quarter"
          label="Quarter"
          ariaLabel="Quarter"
          value={chosen ?? quarter.key}
          options={quarters.map((q) => ({ value: q.key, label: q.label }))}
          onChange={setChosen}
        />
        <Button
          variant="secondary"
          disabled={download.isPending || isPlaceholderData}
          onClick={() => download.mutate({ quarter: quarter.key })}
        >
          Download CSV
        </Button>
      </div>

      {/* Faded while another quarter loads, as these are still the last one's. */}
      <div className={isPlaceholderData ? 'opacity-50' : undefined} aria-busy={isPlaceholderData}>
        <section className={`card ${SECTION_CARD} mb-5`}>
          <H2 className="mt-0">Chapters</H2>
          <P>
            Reports due {formatUtcDate(quarter.dueDate)}. {submittedCount} submitted, {late} late.{' '}
            {plural(noPlan, 'chapter')} without a plan.
          </P>
          <ul className="list-none p-0 m-0">
            {chapters.map((c) => (
              <li
                key={c.id}
                className="flex justify-between items-center gap-x-4 gap-y-2 flex-wrap border-t border-brand-border py-3"
              >
                <div>
                  <Link href={`/admin/chapters/${c.id}/reports`} className="font-semibold">
                    {c.name}
                  </Link>
                  <P className="text-text-light text-sm m-0">
                    {c.planUpdatedAt ? `Plan updated ${formatDate(c.planUpdatedAt)}` : 'No plan'}
                    {c.planDrafted && ' · Plan draft in progress'}
                    {c.submittedAt && ` · Report sent ${formatDate(c.submittedAt)}`}
                  </P>
                  {c.toolGaps.nothingYet.length > 0 && (
                    <P className="text-sm m-0">
                      Nothing yet for: {c.toolGaps.nothingYet.join(', ')}
                    </P>
                  )}
                  {c.toolGaps.notAnswered.length > 0 && (
                    <P className="text-text-light text-sm m-0">
                      {c.toolGaps.notAnswered.length === PURPOSES.length
                        ? 'Has not said how it works'
                        : `Has not said for: ${c.toolGaps.notAnswered.join(', ')}`}
                    </P>
                  )}
                </div>
                <ReportStatusBadge status={c.status} />
              </li>
            ))}
          </ul>
        </section>

        <section className={`card ${SECTION_CARD}`}>
          <H2 className="mt-0">Totals</H2>
          <P className="text-text-light">
            From the {plural(submittedCount, 'report')} submitted. Drafts are not counted.
          </P>
          <dl className="m-0 grid gap-5 grid-cols-2 lg:grid-cols-3">
            {totals.map((t) => (
              <div key={t.key} className="flex flex-col">
                <dt>{t.label}</dt>
                <dd className="m-0 mt-auto">
                  <span className="text-3xl font-bold">
                    {t.given ? t.total.toLocaleString('en-GB') : '–'}
                  </span>
                  <span className="block text-text-light text-sm">
                    {t.given ? `from ${plural(t.given, 'chapter')}` : 'not given'}
                    {t.estimated && ', part estimated'}
                  </span>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </main>
  )
}
