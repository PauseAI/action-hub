'use client'

import { use, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import ChapterFormPage, { ChapterFormUnavailable, freshAnswers } from '@/components/ChapterFormPage'
import ChapterTools from '@/components/ChapterTools'
import FormLabel from '@/components/FormLabel'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { NO_NAMES_NOTICE } from '@/lib/chapter-forms'
import {
  TOOL_LINK_MAX,
  TOOL_NAME_MAX,
  TOOL_NOTE_MAX,
  ToolAnswersSchema,
  asksFor,
  purposes,
  toolOptions,
  type PurposeKey,
} from '@/lib/chapter-tools'
import type { client } from '@/lib/client'
import { formatDate } from '@/lib/format-date'
import { useRequireStaff } from '@/lib/hooks/auth'
import { useKeepUnsaved } from '@/lib/hooks/leaving'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Tools = Awaited<ReturnType<typeof client.admin.chapterReports.tools>>

/** What one chapter uses for each purpose: a form for its lead and deputies. */
export default function HowWeWorkPage({ params }: { params: Promise<{ id: string }> }) {
  const chapterId = Number(use(params).id)
  const { user, loading } = useRequireStaff()
  const query = useQuery({
    ...orpc.admin.chapterReports.tools.queryOptions({ input: { chapterId } }),
    enabled: !!user,
  })
  if (loading || !user) return null
  const data = freshAnswers(query)
  if (!data) return <ChapterFormUnavailable error={query.error} />

  const { chapter, updatedAt, updatedBy } = data
  return (
    <ChapterFormPage
      back={{ href: `/admin/chapters/${chapter.id}`, label: `${chapter.name} chapter` }}
      title={`${chapter.name}: how we work`}
    >
      <P className="text-text-light">
        {updatedAt
          ? `Last updated ${formatDate(updatedAt)}${updatedBy ? ` by ${updatedBy.name}` : ''}.`
          : 'Not filled in yet.'}
      </P>
      {chapter.canEdit ? <ToolsForm data={data} /> : <ChapterTools chapterId={chapter.id} />}
    </ChapterFormPage>
  )
}

/** One purpose as its fields hold it; a tool of '' is a purpose not answered. */
type Fields = { tool: string; otherName: string; link: string; note: string }
type Values = Record<PurposeKey, Fields>

const valuesOf = ({ tools }: Tools) =>
  Object.fromEntries(
    purposes.map((purpose) => {
      const answer = tools.find((t) => t.purpose === purpose.key)?.answer
      // A tool since dropped from the list is asked for again.
      const offered = toolOptions(purpose).some((o) => o.value === answer?.tool)
      return [
        purpose.key,
        {
          tool: offered ? answer?.tool : '',
          otherName: answer?.otherName ?? '',
          link: answer?.link ?? '',
          note: answer?.note ?? '',
        },
      ]
    }),
  ) as Values

function ToolsForm({ data }: { data: Tools }) {
  const chapterId = data.chapter.id
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [basedOn, setBasedOn] = useState<Date | null>(data.updatedAt)
  const [saved, setSaved] = useState(() => valuesOf(data))
  const [values, setValues] = useState(saved)
  /** What is wrong with a field, by its id. */
  const [problems, setProblems] = useState<Record<string, string>>({})
  useKeepUnsaved(JSON.stringify(values) !== JSON.stringify(saved))

  const save = useMutation({
    ...orpc.admin.chapterReports.saveTools.mutationOptions(),
    onSuccess: ({ message, updatedAt }) => {
      setBasedOn(updatedAt)
      setSaved(values)
      showToast(message, 'success')
      void queryClient.invalidateQueries({ queryKey: orpc.admin.chapterReports.key() })
    },
    onError: (err: Error) => showToast(err.message, 'error'),
  })

  const submit = () => {
    const answers = Object.fromEntries(
      purposes.map((purpose) => {
        const v = values[purpose.key]
        const asked = asksFor(purpose, v.tool)
        // What was typed in a field since hidden is neither checked nor sent.
        const shown = {
          ...v,
          otherName: asked.otherName ? v.otherName : '',
          link: asked.link ? v.link : '',
        }
        return [purpose.key, v.tool ? shown : null]
      }),
    )
    const parsed = ToolAnswersSchema.safeParse(answers)
    if (parsed.success) {
      setProblems({})
      save.mutate({ chapterId, basedOn, answers: parsed.data })
      return
    }
    const found = Object.fromEntries(
      parsed.error.issues.map((issue) => [issue.path.join('-'), issue.message]).reverse(),
    )
    setProblems(found)
    document.getElementById(parsed.error.issues[0].path.join('-'))?.focus()
  }

  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
    >
      <P>
        Say what you use today; there is no right answer. &quot;Nothing yet&quot; is useful too, as
        it shows where Global could help. Links are only shown here: they give nobody access.{' '}
        {NO_NAMES_NOTICE}
      </P>
      <fieldset disabled={save.isPending} className="border-0 p-0 m-0 min-w-0">
        {purposes.map((purpose) => {
          const { key } = purpose
          const value = values[key]
          const asked = asksFor(purpose, value.tool)
          const field = (name: keyof Fields, label: string, max: number) => {
            const id = `${key}-${name}`
            return (
              <div>
                <FormLabel htmlFor={id}>{label}</FormLabel>
                <Input
                  id={id}
                  type={name === 'link' ? 'url' : 'text'}
                  maxLength={max}
                  value={value[name]}
                  aria-invalid={id in problems}
                  aria-describedby={id in problems ? `${id}-problem` : undefined}
                  onChange={(e) =>
                    setValues((v) => ({ ...v, [key]: { ...v[key], [name]: e.target.value } }))
                  }
                />
                {id in problems && (
                  <P id={`${id}-problem`} className="text-error text-sm m-0 mt-1">
                    {problems[id]}
                  </P>
                )}
              </div>
            )
          }
          return (
            <section
              key={key}
              role="group"
              aria-labelledby={`${key}-title`}
              className={`card ${SECTION_CARD} mb-5`}
            >
              <H2 id={`${key}-title`} className="mt-0">
                {purpose.label}
              </H2>
              <P className="text-text-light">{purpose.hint}</P>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <FormLabel htmlFor={`${key}-tool`}>What you use</FormLabel>
                  <Select
                    id={`${key}-tool`}
                    value={value.tool}
                    onChange={(e) =>
                      setValues((v) => ({ ...v, [key]: { ...v[key], tool: e.target.value } }))
                    }
                  >
                    <option value="">Not answered</option>
                    {toolOptions(purpose).map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </div>
                {asked.otherName && field('otherName', 'Its name', TOOL_NAME_MAX)}
                {value.tool && asked.link && field('link', 'Link (optional)', TOOL_LINK_MAX)}
                {value.tool && field('note', 'Note (optional)', TOOL_NOTE_MAX)}
              </div>
            </section>
          )
        })}
        <Button type="submit">Save</Button>
      </fieldset>
    </form>
  )
}
