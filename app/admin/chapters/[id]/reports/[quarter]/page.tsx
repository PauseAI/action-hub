'use client'

import { use, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import {
  NumberField,
  TextAnswer,
  TextField,
  type FieldValues,
} from '@/components/ChapterFormFields'
import ChapterFormPage, { ChapterFormUnavailable, freshAnswers } from '@/components/ChapterFormPage'
import { H2 } from '@/components/Heading'
import ReportStatusBadge from '@/components/ReportStatusBadge'
import { P } from '@/components/Text'
import {
  NO_NAMES_NOTICE,
  REPORTING_GUIDANCE,
  REPORT_NUMBERS,
  REPORT_TEXTS,
  type ReportAnswers,
  type ReportNumberKey,
} from '@/lib/chapter-forms'
import type { client } from '@/lib/client'
import { formatDate, formatUtcDate } from '@/lib/format-date'
import { useRequireStaff } from '@/lib/hooks/auth'
import { useKeepUnsaved } from '@/lib/hooks/leaving'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Report = Awaited<ReturnType<typeof client.admin.chapterReports.report>>['report']

/** One quarter's report: a form for the chapter's staff, and the answers for a global admin. */
export default function ChapterReportPage({
  params,
}: {
  params: Promise<{ id: string; quarter: string }>
}) {
  const { id, quarter: key } = use(params)
  const chapterId = Number(id)
  const { user, loading } = useRequireStaff()
  const query = useQuery({
    ...orpc.admin.chapterReports.report.queryOptions({ input: { chapterId, quarter: key } }),
    enabled: !!user,
  })
  if (loading || !user) return null
  const data = freshAnswers(query)
  if (!data) return <ChapterFormUnavailable error={query.error} />

  const { chapter, quarter, status, report } = data
  const submittedAt = report?.submittedAt
  const edited = submittedAt && report.updatedAt > submittedAt
  return (
    <ChapterFormPage
      back={{ href: `/admin/chapters/${chapter.id}/reports`, label: 'Plan and reports' }}
      title={`${chapter.name}: report for ${quarter.label}`}
    >
      <div className="flex items-center gap-3 flex-wrap mb-3">
        <ReportStatusBadge status={status} />
        <span className="text-text-light">
          {submittedAt
            ? `Submitted ${formatDate(submittedAt)}${report.submittedBy ? ` by ${report.submittedBy.name}` : ''}${edited ? `, last edited ${formatDate(report.updatedAt)}` : ''}`
            : `Due ${formatUtcDate(quarter.dueDate)}`}
        </span>
      </div>
      {!quarter.ended && !submittedAt && (
        <P>This quarter has not ended yet. You can start a draft now and submit it when it has.</P>
      )}
      {chapter.canEdit ? (
        <ReportForm chapterId={chapter.id} quarter={quarter} report={report} />
      ) : (
        <ReportAnswersView report={report} />
      )}
    </ChapterFormPage>
  )
}

function ReportAnswersView({ report }: { report: Report }) {
  return (
    <>
      <section className={`card ${SECTION_CARD} mb-5`}>
        <H2 className="mt-0">Numbers</H2>
        <dl className="m-0 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {REPORT_NUMBERS.map((q) => (
            <div key={q.key}>
              <dt className="font-medium">{q.label}</dt>
              <dd className="m-0">
                {report?.[q.key] ?? <span className="text-text-light">Not given</span>}
                {report?.estimated.includes(q.key) && ' (estimate)'}
              </dd>
            </div>
          ))}
        </dl>
      </section>
      <section className={`card ${SECTION_CARD}`}>
        <H2 className="mt-0">In words</H2>
        <dl className="m-0">
          {REPORT_TEXTS.map((q) => (
            <TextAnswer key={q.key} question={q} value={report?.[q.key] ?? null} />
          ))}
        </dl>
      </section>
    </>
  )
}

type Fields = { numbers: FieldValues; texts: FieldValues; estimated: ReportNumberKey[] }

const fieldsOf = (report: Report): Fields => ({
  numbers: Object.fromEntries(REPORT_NUMBERS.map((q) => [q.key, String(report?.[q.key] ?? '')])),
  texts: Object.fromEntries(REPORT_TEXTS.map((q) => [q.key, report?.[q.key] ?? ''])),
  estimated: REPORT_NUMBERS.map((q) => q.key).filter((k) => report?.estimated.includes(k)),
})

const answersOf = ({ numbers, texts, estimated }: Fields) =>
  ({
    ...Object.fromEntries(
      REPORT_NUMBERS.map((q) => [q.key, numbers[q.key] === '' ? null : Number(numbers[q.key])]),
    ),
    ...texts,
    estimated,
  }) as ReportAnswers

function ReportForm({
  chapterId,
  quarter,
  report,
}: {
  chapterId: number
  quarter: { key: string; ended: boolean }
  report: Report
}) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [basedOn, setBasedOn] = useState(report?.updatedAt ?? null)
  const [saved, setSaved] = useState(() => fieldsOf(report))
  const [fields, setFields] = useState(saved)
  useKeepUnsaved(JSON.stringify(fields) !== JSON.stringify(saved))

  const save = useMutation({
    ...orpc.admin.chapterReports.saveReport.mutationOptions(),
    onSuccess: ({ message, updatedAt }) => {
      setBasedOn(updatedAt)
      setSaved(fields)
      showToast(message, 'success')
      // Held until the page shows the new status, so its buttons are never a step behind.
      return queryClient.invalidateQueries({ queryKey: orpc.admin.chapterReports.key() })
    },
    onError: (err: Error) => showToast(err.message, 'error'),
  })

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const { submitter } = e.nativeEvent as SubmitEvent
        const submit = submitter?.getAttribute('value') === 'submit'
        save.mutate({
          chapterId,
          quarter: quarter.key,
          basedOn,
          submit,
          answers: answersOf(fields),
        })
      }}
    >
      <details className={`card ${SECTION_CARD} mb-5`}>
        <summary className="cursor-pointer font-bold">How to report well</summary>
        <ul className="mt-3 mb-0 pl-5 list-disc grid gap-1.5">
          {REPORTING_GUIDANCE.map((point) => (
            <li key={point}>{point}</li>
          ))}
        </ul>
      </details>
      <P>
        Leave blank any number you do not have; enter 0 only when it was none. Estimates are fine if
        you mark them. A partial report is better than none. {NO_NAMES_NOTICE}
      </P>
      {!report?.submittedAt && (
        <P>Global admins can read a draft, but it counts in no totals until you submit it.</P>
      )}
      <fieldset disabled={save.isPending} className="border-0 p-0 m-0 min-w-0">
        <section className={`card ${SECTION_CARD} mb-5`}>
          <H2 className="mt-0">Numbers</H2>
          <div className="grid gap-6 md:grid-cols-2">
            {REPORT_NUMBERS.map((q) => (
              <NumberField
                key={q.key}
                question={q}
                value={fields.numbers[q.key]}
                onChange={(value) =>
                  setFields((f) => ({ ...f, numbers: { ...f.numbers, [q.key]: value } }))
                }
                estimated={fields.estimated.includes(q.key)}
                onEstimated={(on) =>
                  setFields((f) => ({
                    ...f,
                    // Kept in the form's order, so that a tick undone is no change.
                    estimated: REPORT_NUMBERS.map((n) => n.key).filter((k) =>
                      k === q.key ? on : f.estimated.includes(k),
                    ),
                  }))
                }
              />
            ))}
          </div>
        </section>
        <section className={`card ${SECTION_CARD} mb-5`}>
          <H2 className="mt-0">In words</H2>
          {REPORT_TEXTS.map((q) => (
            <TextField
              key={q.key}
              question={q}
              value={fields.texts[q.key]}
              onChange={(value) =>
                setFields((f) => ({ ...f, texts: { ...f.texts, [q.key]: value } }))
              }
            />
          ))}
        </section>
        {/* Pressing Enter in a field uses the first button, which must never be Submit. */}
        <div className="flex gap-3 flex-wrap">
          {report?.submittedAt ? (
            <Button type="submit">Save changes</Button>
          ) : (
            <>
              <Button type="submit" variant="secondary">
                Save draft
              </Button>
              {quarter.ended && (
                <Button type="submit" value="submit">
                  Submit report
                </Button>
              )}
            </>
          )}
        </div>
      </fieldset>
    </form>
  )
}
