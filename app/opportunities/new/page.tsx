'use client'

import { useRouter } from 'next/navigation'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { H1 } from '@/components/Heading'
import OpportunityForm, { EMPTY_OPPORTUNITY } from '@/components/OpportunityForm'
import PageLoading from '@/components/PageLoading'
import { useRequireOpportunityManager } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'

export default function NewOpportunityPage() {
  const { user, loading } = useRequireOpportunityManager()
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const create = useMutation({
    ...orpc.admin.opportunities.create.mutationOptions(),
    onSuccess: ({ id }) => {
      showToast('Opportunity added', 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.opportunities.key() })
      router.push(`/opportunities/${id}`)
    },
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error'),
  })
  if (loading || !user) return <PageLoading />
  return (
    <main className="container py-5 pb-15">
      <H1>Add an opportunity</H1>
      <OpportunityForm
        initial={EMPTY_OPPORTUNITY}
        submitLabel="Add opportunity"
        cancelHref="/opportunities"
        busy={create.isPending || create.isSuccess}
        onSubmit={(input) => create.mutate(input)}
      />
    </main>
  )
}
