'use client'

import { useRouter } from 'next/navigation'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H1 } from '@/components/Heading'
import NotFoundCard from '@/components/NotFoundCard'
import OpportunityForm, { EMPTY_OPPORTUNITY } from '@/components/OpportunityForm'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import { useRequireOpportunities } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'

/** Where a chapter's lead or deputy suggests an opportunity for their country. */
export default function SuggestOpportunityPage() {
  const { user, loading } = useRequireOpportunities()
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const suggest = useMutation({
    ...orpc.opportunities.suggest.mutationOptions(),
    onSuccess: ({ id }) => {
      showToast('Thank you. PauseAI Global will check it', 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.opportunities.key() })
      router.push(`/opportunities/${id}`)
    },
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
  })
  if (loading || !user) return <PageLoading />
  if (!user.access.role || !user.chapter) {
    return (
      <NotFoundCard
        title="Suggestions come from chapters"
        message="You can add an opportunity yourself."
      >
        <Button href="/opportunities/new">Add an opportunity</Button>
      </NotFoundCard>
    )
  }
  return (
    <main className="container py-5 pb-15">
      <H1>Suggest an opportunity</H1>
      <P className="text-text-light">
        For {user.chapter.name}. Your chapter sees it straight away, and others once PauseAI Global
        has checked it.
      </P>
      <OpportunityForm
        initial={EMPTY_OPPORTUNITY}
        submitLabel="Send suggestion"
        cancelHref="/opportunities"
        suggesting
        busy={suggest.isPending || suggest.isSuccess}
        onSubmit={({ title, summary, suggestedAction, sourceUrl, type, ...dates }) =>
          suggest.mutate({
            title,
            summary,
            suggestedAction,
            sourceUrl,
            type,
            actionDeadline: dates.actionDeadline,
            eventStart: dates.eventStart,
            eventEnd: dates.eventEnd,
          })
        }
      />
    </main>
  )
}
