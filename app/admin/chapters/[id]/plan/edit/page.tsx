'use client'

import { useRouter } from 'next/navigation'
import { use, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import { TextField, type FieldValues } from '@/components/ChapterFormFields'
import ChapterFormPage, { ChapterFormUnavailable, freshAnswers } from '@/components/ChapterFormPage'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import {
  NO_NAMES_NOTICE,
  PLAN_QUESTIONS,
  PLAN_SECTIONS,
  changedAnswers,
  type PlanAnswers,
  type TextQuestion,
} from '@/lib/chapter-forms'
import type { client } from '@/lib/client'
import { savedBy } from '@/lib/format-date'
import { useRequireStaff } from '@/lib/hooks/auth'
import { useKeepUnsaved } from '@/lib/hooks/leaving'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Plans = Awaited<ReturnType<typeof client.admin.chapterReports.plan>>

/** The draft of a chapter's next plan, for its lead and deputies to work on and publish. */
export default function EditPlanPage({ params }: { params: Promise<{ id: string }> }) {
  const chapterId = Number(use(params).id)
  const { user, loading } = useRequireStaff()
  const query = useQuery({
    ...orpc.admin.chapterReports.plan.queryOptions({ input: { chapterId } }),
    enabled: !!user,
  })
  if (loading || !user) return null
  const data = freshAnswers(query)
  if (!data) return <ChapterFormUnavailable error={query.error} />

  const { chapter, current, draft } = data
  return (
    <ChapterFormPage
      back={{ href: `/admin/chapters/${chapter.id}/plan`, label: 'Chapter plan' }}
      title={`${chapter.name}: edit chapter plan`}
    >
      {chapter.canEdit ? (
        <>
          <P className="text-text-light">
            {draft
              ? `Draft last saved ${savedBy(draft.updatedAt, draft.updatedBy)}.`
              : current
                ? `No draft yet. You are starting from the plan published ${savedBy(current.publishedAt!, current.updatedBy)}.`
                : 'No draft yet.'}
          </P>
          <PlanForm plans={data} />
        </>
      ) : (
        <P>Only the chapter&apos;s lead and deputies can edit its plan.</P>
      )}
    </ChapterFormPage>
  )
}

const fieldsOf = (plan: PlanAnswers | null): FieldValues =>
  Object.fromEntries(PLAN_QUESTIONS.map((q) => [q.key, plan?.[q.key] ?? '']))

/** The fields as they would be stored: trimmed, and null where blank. */
const answersOf = (fields: FieldValues) =>
  Object.fromEntries(
    PLAN_QUESTIONS.map((q) => [q.key, fields[q.key].trim() || null]),
  ) as PlanAnswers

function PlanForm({ plans: { chapter, current, draft } }: { plans: Plans }) {
  const chapterId = chapter.id
  const router = useRouter()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [basedOn, setBasedOn] = useState((draft ?? current)?.updatedAt ?? null)
  const [saved, setSaved] = useState(() => fieldsOf(draft ?? current))
  const [fields, setFields] = useState(saved)
  const [asking, setAsking] = useState<'publish' | 'discard' | null>(null)
  const unsaved = PLAN_QUESTIONS.some((q) => fields[q.key] !== saved[q.key])
  useKeepUnsaved(unsaved)

  const refresh = () => queryClient.invalidateQueries({ queryKey: orpc.admin.chapterReports.key() })
  const onError = (err: Error) => {
    setAsking(null)
    showToast(err.message, 'error')
  }
  /** Back to the plan, once its page would show the change. */
  const finish = async ({ message }: { message: string }) => {
    setAsking(null)
    await refresh()
    showToast(message, 'success')
    router.push(`/admin/chapters/${chapterId}/plan`)
  }
  const saveDraft = useMutation({
    ...orpc.admin.chapterReports.savePlanDraft.mutationOptions(),
    onSuccess: ({ message, updatedAt }) => {
      setBasedOn(updatedAt)
      setSaved(fields)
      showToast(message, 'success')
      return refresh()
    },
    onError,
  })
  const publish = useMutation({
    ...orpc.admin.chapterReports.publishPlan.mutationOptions(),
    onSuccess: finish,
    onError,
  })
  const discard = useMutation({
    ...orpc.admin.chapterReports.discardPlanDraft.mutationOptions(),
    onSuccess: finish,
    onError,
  })

  const answers = answersOf(fields)
  const changes = changedAnswers(current, answers)
  // Still busy once published or discarded, until the plan's page replaces this one.
  const busy = saveDraft.isPending || [publish, discard].some((m) => m.isPending || m.isSuccess)
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          saveDraft.mutate({ chapterId, basedOn, answers })
        }}
      >
        <P>
          Save a draft as often as you like: the lead and deputies share it, and the published plan
          stays as it is until you publish. Global admins can read a draft too. {NO_NAMES_NOTICE}
        </P>
        <fieldset disabled={busy} className="border-0 p-0 m-0 min-w-0">
          {PLAN_SECTIONS.map((section) => (
            <section key={section.title} className={`card ${SECTION_CARD} mb-5`}>
              <H2 className="mt-0">{section.title}</H2>
              {section.questions.map((q: TextQuestion) => (
                <TextField
                  key={q.key}
                  question={q}
                  value={fields[q.key]}
                  onChange={(value) => setFields((f) => ({ ...f, [q.key]: value }))}
                />
              ))}
            </section>
          ))}
          {changes.length === 0 && (
            <P className="text-text-light">
              {current
                ? 'Nothing to publish: this is the same as the published plan.'
                : 'Nothing to publish yet.'}
            </P>
          )}
          <div className="flex gap-3 flex-wrap">
            <Button type="submit" variant="secondary" disabled={!unsaved}>
              Save draft
            </Button>
            <Button
              type="button"
              disabled={changes.length === 0}
              onClick={() => setAsking('publish')}
            >
              Publish changes
            </Button>
            {draft && (
              <Button type="button" variant="danger" onClick={() => setAsking('discard')}>
                Discard draft
              </Button>
            )}
          </div>
        </fieldset>
      </form>
      {/* Outside the form, whose submit is Save draft: a dialog's buttons must not press it. */}
      <ConfirmDialog
        id="publish-plan"
        isOpen={asking === 'publish'}
        title="Publish these changes?"
        body={
          <>
            <ul className="mt-0 mb-3 pl-5 list-disc">
              {changes.map((c) => (
                <li key={c.key}>
                  {c.label}: {c.change}
                </li>
              ))}
            </ul>
            <P className="m-0">
              This becomes the chapter&apos;s current plan and adds a version to its history.
            </P>
          </>
        }
        confirmLabel="Publish"
        busy={publish.isPending}
        busyLabel="Publishing…"
        onConfirm={() => publish.mutate({ chapterId, basedOn, answers })}
        onClose={() => setAsking(null)}
      />
      <ConfirmDialog
        id="discard-draft"
        isOpen={asking === 'discard'}
        title="Discard this draft?"
        body="The draft is deleted for everyone in the chapter, and cannot be brought back. The published plan stays as it is."
        confirmLabel="Discard draft"
        danger
        busy={discard.isPending}
        onConfirm={() => discard.mutate({ chapterId, basedOn })}
        onClose={() => setAsking(null)}
      />
    </>
  )
}
