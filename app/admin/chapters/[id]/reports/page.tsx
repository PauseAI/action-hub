'use client'

import Link from 'next/link'
import { use } from 'react'
import { useQuery } from '@tanstack/react-query'
import Button from '@/components/Button'
import ChapterFormPage, { ChapterFormUnavailable } from '@/components/ChapterFormPage'
import { H2 } from '@/components/Heading'
import ReportStatusBadge from '@/components/ReportStatusBadge'
import { P } from '@/components/Text'
import { formatDate, formatUtcDate, savedBy } from '@/lib/format-date'
import { useRequireStaff } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { SECTION_CARD } from '@/lib/ui-classes'

/** One chapter's plan and its report for each quarter. */
export default function ChapterReportsPage({ params }: { params: Promise<{ id: string }> }) {
  const chapterId = Number(use(params).id)
  const { user, loading } = useRequireStaff()
  const { data, error } = useQuery({
    ...orpc.admin.chapterReports.forChapter.queryOptions({ input: { chapterId } }),
    enabled: !!user,
  })
  if (loading || !user) return null
  if (!data) return <ChapterFormUnavailable error={error} />

  const { chapter, plan, published, draft, quarters } = data
  const base = `/admin/chapters/${chapter.id}`
  return (
    <ChapterFormPage
      back={
        user.access.globalAdmin
          ? { href: '/admin/chapter-reports', label: 'Chapter plans and reports' }
          : { href: base, label: `${chapter.name} chapter` }
      }
      title={`${chapter.name}: plan and reports`}
    >
      <P className="text-text-light">Seen only by the lead, deputies and global admins.</P>

      <section className={`card ${SECTION_CARD} mb-5`}>
        <H2 className="mt-0">Chapter plan</H2>
        <P>
          {plan
            ? `Published ${savedBy(plan.publishedAt!, plan.updatedBy)}.`
            : published
              ? 'No current plan.'
              : 'None published yet.'}{' '}
          {draft && `Draft last saved ${savedBy(draft.updatedAt, draft.updatedBy)}.`}
        </P>
        {published || draft ? (
          <Button href={`${base}/plan`} variant="outline">
            Open plan
          </Button>
        ) : (
          chapter.canEdit && <Button href={`${base}/plan/edit`}>Start plan</Button>
        )}
      </section>

      <section className={`card ${SECTION_CARD}`}>
        <H2 className="mt-0">Quarterly reports</H2>
        <P className="text-text-light">
          Due within 7 days of the quarter&apos;s end. A partial report is better than none.
        </P>
        <ul className="list-none p-0 m-0">
          {quarters.map((q) => (
            <li
              key={q.key}
              className="flex justify-between items-center gap-x-4 gap-y-2 flex-wrap border-t border-brand-border py-3"
            >
              <div>
                <Link href={`${base}/reports/${q.key}`} className="font-semibold">
                  {q.label}
                </Link>
                <P className="text-text-light text-sm m-0">
                  {q.submittedAt
                    ? `Submitted ${formatDate(q.submittedAt)}`
                    : `Due ${formatUtcDate(q.dueDate)}`}
                </P>
              </div>
              <ReportStatusBadge status={q.status} />
            </li>
          ))}
        </ul>
      </section>
    </ChapterFormPage>
  )
}
