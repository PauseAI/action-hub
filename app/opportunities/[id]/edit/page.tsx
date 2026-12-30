'use client'

import { use } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { H1 } from '@/components/Heading'
import NotFoundCard from '@/components/NotFoundCard'
import OpportunityForm, { toInput, type OpportunityValues } from '@/components/OpportunityForm'
import PageLoading from '@/components/PageLoading'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'

/** The fields of `input` that differ, so a save leaves alone what someone else changed meanwhile. */
const changed = <T extends object>(input: T, initial: T) =>
  Object.fromEntries(
    Object.entries(input).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(initial[key as keyof T]),
    ),
  ) as Partial<T>

export default function EditOpportunityPage({ params }: { params: Promise<{ id: string }> }) {
  const id = Number(use(params).id)
  const { user, loading } = useRequireAdmin()
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const { data: o, isLoading } = useQuery({
    ...orpc.opportunities.getById.queryOptions({ input: { id } }),
    enabled: !!user?.isAdmin && Number.isInteger(id),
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
  if (loading || !user?.isAdmin || isLoading) return <PageLoading />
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
  }
  return (
    <main className="container py-5 pb-15">
      <H1>Edit opportunity</H1>
      <OpportunityForm
        initial={initial}
        submitLabel="Save"
        cancelHref={`/opportunities/${id}`}
        withOutcome
        busy={update.isPending}
        onSubmit={(input) => update.mutate({ id, ...changed(input, toInput(initial)) })}
      />
    </main>
  )
}
