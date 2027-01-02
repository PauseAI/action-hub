'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

/** What whoever runs Opportunities does with a chapter's suggestion: confirm it, or delete it. */
export default function SuggestionCheck({
  id,
  suggestedBy,
}: {
  id: number
  suggestedBy: string | null
}) {
  const showToast = useToast()
  const router = useRouter()
  const queryClient = useQueryClient()
  const [deleting, setDeleting] = useState(false)
  const onError = (err: unknown) => showToast((err as Error).message, 'error')
  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.opportunities.key() })
  const confirm = useMutation({
    ...orpc.admin.opportunities.confirm.mutationOptions(),
    onSuccess: (r) => showToast(r.message, 'success'),
    onError,
    onSettled: refresh,
  })
  const remove = useMutation({
    ...orpc.admin.opportunities.deleteSuggestion.mutationOptions(),
    onSuccess: (r) => {
      showToast(r.message, 'success')
      router.push('/opportunities')
      void refresh()
    },
    onError,
  })
  return (
    <section aria-labelledby="suggestion-check" className={`${SECTION_CARD} mb-5`}>
      <H2 id="suggestion-check">Suggested by {suggestedBy ?? 'a chapter'}</H2>
      <P>
        No other chapter sees this yet. Edit what needs changing, such as how important it is, then
        confirm it.
      </P>
      <div className="flex flex-wrap gap-2">
        <Button disabled={confirm.isPending} onClick={() => confirm.mutate({ id })}>
          Confirm
        </Button>
        <Button variant="ghost" onClick={() => setDeleting(true)}>
          Delete suggestion
        </Button>
      </div>
      <ConfirmDialog
        isOpen={deleting}
        title="Delete this suggestion?"
        body="It is deleted for good, and the chapter is not told."
        confirmLabel="Delete"
        danger
        busy={remove.isPending}
        onConfirm={() => remove.mutate({ id })}
        onClose={() => setDeleting(false)}
      />
    </section>
  )
}
