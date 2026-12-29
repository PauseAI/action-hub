'use client'

import { use } from 'react'
import { useQuery } from '@tanstack/react-query'
import ChapterFormPage, { ChapterFormUnavailable } from '@/components/ChapterFormPage'
import PlanAnswersView from '@/components/PlanAnswersView'
import { P } from '@/components/Text'
import { savedBy } from '@/lib/format-date'
import { useRequireStaff } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'

/** One version of a chapter's plan to read: one from its history, or the draft. */
export default function PlanVersionPage({
  params,
}: {
  params: Promise<{ id: string; version: string }>
}) {
  const { id, version: versionId } = use(params)
  const { user, loading } = useRequireStaff()
  const { data, error } = useQuery({
    ...orpc.admin.chapterReports.planVersion.queryOptions({
      input: { chapterId: Number(id), versionId: Number(versionId) },
    }),
    enabled: !!user,
  })
  if (loading || !user) return null
  if (!data) return <ChapterFormUnavailable error={error} />

  const { chapter, version } = data
  return (
    <ChapterFormPage
      back={{ href: `/admin/chapters/${chapter.id}/plan`, label: 'Chapter plan' }}
      title={`${chapter.name}: ${version.publishedAt ? 'plan as published' : 'draft plan'}`}
    >
      <P className="text-text-light">
        {version.publishedAt
          ? `Published ${savedBy(version.publishedAt, version.updatedBy)}.`
          : `Not published. Last saved ${savedBy(version.updatedAt, version.updatedBy)}.`}
      </P>
      <PlanAnswersView plan={version} />
    </ChapterFormPage>
  )
}
