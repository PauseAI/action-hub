'use client'

import { use, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import { TextAnswer, TextField, type FieldValues } from '@/components/ChapterFormFields'
import ChapterFormPage, { ChapterFormNotFound } from '@/components/ChapterFormPage'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import {
  NO_NAMES_NOTICE,
  PLAN_QUESTIONS,
  PLAN_SECTIONS,
  type PlanAnswers,
  type TextQuestion,
} from '@/lib/chapter-forms'
import type { client } from '@/lib/client'
import { formatDate } from '@/lib/format-date'
import { useRequireStaff } from '@/lib/hooks/auth'
import { useWarnBeforeLeaving } from '@/lib/hooks/leaving'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Plan = Awaited<ReturnType<typeof client.admin.chapterReports.plan>>['plan']

/** One chapter's plan: a form for its lead and deputies, and the answers for a global admin. */
export default function ChapterPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const chapterId = Number(use(params).id)
  const { user, loading } = useRequireStaff()
  const { data, error, isFetchedAfterMount } = useQuery({
    ...orpc.admin.chapterReports.plan.queryOptions({ input: { chapterId } }),
    enabled: !!user,
  })
  if (loading || !user) return null
  if (error) return <ChapterFormNotFound />
  // The form keeps the answers it starts with, so it must not start from an old cached copy.
  if (!data || !isFetchedAfterMount) return null

  const { chapter, plan } = data
  return (
    <ChapterFormPage
      back={{ href: `/admin/chapters/${chapter.id}/reports`, label: 'Plan and reports' }}
      title={`${chapter.name}: chapter plan`}
    >
      <P className="text-text-light">
        {plan
          ? `Last updated ${formatDate(plan.updatedAt)}${plan.updatedBy ? ` by ${plan.updatedBy.name}` : ''}.`
          : 'Not started yet.'}
      </P>
      {chapter.canEdit ? (
        <PlanForm chapterId={chapter.id} plan={plan} />
      ) : (
        PLAN_SECTIONS.map((section) => (
          <section key={section.title} className={`card ${SECTION_CARD} mb-5`}>
            <H2 className="mt-0">{section.title}</H2>
            <dl className="m-0">
              {section.questions.map((q) => (
                <TextAnswer key={q.key} question={q} value={plan?.[q.key] ?? null} />
              ))}
            </dl>
          </section>
        ))
      )}
    </ChapterFormPage>
  )
}

function PlanForm({ chapterId, plan }: { chapterId: number; plan: Plan }) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [basedOn, setBasedOn] = useState(plan?.updatedAt ?? null)
  const [saved, setSaved] = useState<FieldValues>(() =>
    Object.fromEntries(PLAN_QUESTIONS.map((q) => [q.key, plan?.[q.key] ?? ''])),
  )
  const [values, setValues] = useState(saved)
  useWarnBeforeLeaving(PLAN_QUESTIONS.some((q) => values[q.key] !== saved[q.key]))

  const save = useMutation({
    ...orpc.admin.chapterReports.savePlan.mutationOptions(),
    onSuccess: ({ message, updatedAt }) => {
      setBasedOn(updatedAt)
      setSaved(values)
      showToast(message, 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.admin.chapterReports.key() })
    },
    onError: (err: Error) => showToast(err.message, 'error'),
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate({ chapterId, basedOn, answers: values as PlanAnswers })
      }}
    >
      <P>Leave anything you are not sure of blank and come back to it. {NO_NAMES_NOTICE}</P>
      <fieldset disabled={save.isPending} className="border-0 p-0 m-0 min-w-0">
        {PLAN_SECTIONS.map((section) => (
          <section key={section.title} className={`card ${SECTION_CARD} mb-5`}>
            <H2 className="mt-0">{section.title}</H2>
            {section.questions.map((q: TextQuestion) => (
              <TextField
                key={q.key}
                question={q}
                value={values[q.key]}
                onChange={(value) => setValues((v) => ({ ...v, [q.key]: value }))}
              />
            ))}
          </section>
        ))}
        <Button type="submit">Save plan</Button>
      </fieldset>
    </form>
  )
}
