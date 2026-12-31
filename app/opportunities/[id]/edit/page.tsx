'use client'

import { use } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { H1 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import NotFoundCard from '@/components/NotFoundCard'
import OpportunityForm, { type OpportunityValues } from '@/components/OpportunityForm'
import PageLoading from '@/components/PageLoading'
import { useRequireOpportunityManager } from '@/lib/hooks/auth'
import { failedToLoad } from '@/lib/opportunities'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'

export default function EditOpportunityPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number(use(params).id)
  const { user, loading } = useRequireOpportunityManager()
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const {
    data: o,
    isLoading,
    error,
    refetch,
  } = useQuery({
    ...orpc.opportunities.getById.queryOptions({ input: { id } }),
    enabled: !!user && Number.isInteger(id),
  })
  const update = useMutation({
    ...orpc.admin.opportunities.update.mutationOptions(),
    onSuccess: () => {
      showToast('Opportunity saved', 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.opportunities.key() })
      router.push(`/opportunities/${id}`)
    },
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error'),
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
      <NotFoundCard title="Opportunity not found" message="It may have been given a wrong link." />
    )
  }
  const initial: OpportunityValues = {
    title: o.title,
    summary: o.summary,
    suggestedAction: o.suggestedAction ?? '',
    guide: o.guide ?? '',
    sourceUrl: o.sourceUrl ?? '',
    type: o.type,
    importance: o.importance,
    level: o.level,
    allChapters: o.allChapters,
    countries: o.countries.map((c) => c.code),
    actionDeadline: o.actionDeadline ?? '',
    eventStart: o.eventStart ?? '',
    eventEnd: o.eventEnd ?? '',
    outcomeNote: o.outcomeNote ?? '',
    accessPoints: o.accessPoints,
    sharedDraftPlanned: o.sharedDraftPlanned,
    sharedDraftUrl: o.sharedDraftUrl ?? '',
    noGuideNeeded: o.noGuideNeeded,
  }
  return (
    <main className="container py-5 pb-15">
      <H1>Edit opportunity</H1>
      <OpportunityForm
        initial={initial}
        submitLabel="Save"
        cancelHref={`/opportunities/${id}`}
        withOutcome
        busy={update.isPending || update.isSuccess}
        onSubmit={(_, changed) => update.mutate({ id, ...changed })}
      />
    </main>
  )
}
