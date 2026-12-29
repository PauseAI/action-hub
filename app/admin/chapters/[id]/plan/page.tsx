'use client'

import Link from 'next/link'
import { use } from 'react'
import { useQuery } from '@tanstack/react-query'
import Button from '@/components/Button'
import ChapterFormPage, { ChapterFormUnavailable } from '@/components/ChapterFormPage'
import { H2 } from '@/components/Heading'
import PlanAnswersView from '@/components/PlanAnswersView'
import { P } from '@/components/Text'
import { planSaysSomething } from '@/lib/chapter-forms'
import { formatDateTime, savedBy } from '@/lib/format-date'
import { useRequireStaff } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { SECTION_CARD } from '@/lib/ui-classes'

/** One chapter's plan to read, the draft of its next version, and every version published. */
export default function ChapterPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const chapterId = Number(use(params).id)
  const { user, loading } = useRequireStaff()
  const { data, error } = useQuery({
    ...orpc.admin.chapterReports.plan.queryOptions({ input: { chapterId } }),
    enabled: !!user,
  })
  if (loading || !user) return null
  if (!data) return <ChapterFormUnavailable error={error} />

  const { chapter, current, draft, history } = data
  const base = `/admin/chapters/${chapter.id}`
  const versionHref = (id: number) => `${base}/plan/versions/${id}`
  return (
    <ChapterFormPage
      back={{ href: `${base}/reports`, label: 'Plan and reports' }}
      title={`${chapter.name}: chapter plan`}
    >
      <div className="flex justify-between items-center gap-x-4 gap-y-2 flex-wrap mb-5">
        <P className="text-text-light m-0">
          {!current
            ? 'None published yet.'
            : planSaysSomething(current)
              ? `Published ${savedBy(current.publishedAt!, current.updatedBy)}.`
              : 'No current plan: the last version published was empty.'}
        </P>
        {chapter.canEdit && (
          <Button href={`${base}/plan/edit`}>{draft ? 'Edit draft' : 'Edit'}</Button>
        )}
      </div>
      {draft && (
        <section className={`card ${SECTION_CARD} mb-5`}>
          <P className="m-0">
            A draft of the next version was last saved {savedBy(draft.updatedAt, draft.updatedBy)}.
            It changes nothing here until it is published.{' '}
            <Link className="text-primary-text underline" href={versionHref(draft.id)}>
              Read the draft
            </Link>
          </P>
        </section>
      )}
      {current && planSaysSomething(current) && <PlanAnswersView plan={current} />}
      {history.length > 0 && (
        <section className={`card ${SECTION_CARD}`}>
          <H2 className="mt-0">History</H2>
          <ul aria-label="History" className="list-none p-0 m-0">
            {history.map((v, i) => (
              <li key={v.id} className="border-t border-brand-border py-3">
                <Link className="text-primary-text underline" href={versionHref(v.id)}>
                  {savedBy(v.publishedAt!, v.updatedBy, formatDateTime)}
                </Link>
                {i === 0 && <span className="text-text-light text-sm"> · Current</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </ChapterFormPage>
  )
}
