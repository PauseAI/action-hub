'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import TextLink from '@/components/TextLink'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { BLEED } from '@/lib/ui-classes'

/** The first steps an admin set for this person (lib/first-steps.ts), until each is settled. */
export default function FirstSteps() {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const { data: steps = [] } = useQuery(orpc.firstSteps.mine.queryOptions())
  const settle = useMutation({
    ...orpc.firstSteps.settle.mutationOptions(),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: orpc.firstSteps.mine.key() }),
    onError: (err) => {
      showToast(err instanceof Error ? err.message : 'Something went wrong', 'error')
      void queryClient.invalidateQueries({ queryKey: orpc.firstSteps.mine.key() })
    },
  })

  if (steps.length === 0) return null

  return (
    <section
      aria-labelledby="first-steps"
      className={`bg-surface shadow p-4 sm:p-5 mb-6 wrap-break-word ${BLEED}`}
    >
      <H2 id="first-steps" className="text-lg mt-0 mb-3">
        First steps
      </H2>
      <ol className="list-none p-0 m-0 flex flex-col gap-3">
        {steps.map((step) => (
          <li key={step.id} className="flex flex-wrap items-start gap-x-3 gap-y-1">
            <span
              aria-hidden="true"
              className={step.done ? 'text-success font-bold' : 'text-text-light'}
            >
              {step.done ? '✔' : '○'}
            </span>
            <div className="min-w-0 flex-1">
              <TextLink
                href={step.url}
                target="_blank"
                rel="noopener noreferrer"
                className={step.done ? 'text-text-light' : undefined}
              >
                {step.title}
              </TextLink>
              <span className="sr-only">{step.done ? ' (done)' : ' (to do)'}</span>
              {step.body && <P className="text-sm text-text-light m-0">{step.body}</P>}
            </div>
            {!step.done && (
              <div className="flex gap-1 shrink-0 w-full pl-3 sm:w-auto sm:pl-0">
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={settle.isPending}
                  aria-label={`Mark done: ${step.title}`}
                  onClick={() => settle.mutate({ id: step.id, outcome: 'DONE' })}
                >
                  Done
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  disabled={settle.isPending}
                  aria-label={`Dismiss: ${step.title}`}
                  onClick={() => settle.mutate({ id: step.id, outcome: 'DISMISSED' })}
                >
                  Dismiss
                </Button>
              </div>
            )}
          </li>
        ))}
      </ol>
    </section>
  )
}
