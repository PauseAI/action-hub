'use client'

import { useQuery } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import TextLink from '@/components/TextLink'
import { purposes, toolLabel } from '@/lib/chapter-tools'
import { orpc } from '@/lib/orpc'
import { SECTION_CARD } from '@/lib/ui-classes'

/** How a chapter works, on its page: what it uses for each purpose and where to find it. */
export default function ChapterTools({ chapterId }: { chapterId: number }) {
  const { data, error } = useQuery(
    orpc.admin.chapterReports.tools.queryOptions({ input: { chapterId } }),
  )
  if (!data) {
    if (!error) return null
    return (
      <section className={`card ${SECTION_CARD} mb-5`}>
        <H2 className="mt-0">How we work</H2>
        <P className="m-0">This could not load. Reload the page to try again.</P>
      </section>
    )
  }
  const { chapter, tools, updatedAt } = data
  return (
    <section className={`card ${SECTION_CARD} mb-5`}>
      <H2 className="mt-0">How we work</H2>
      <P className="text-text-light">
        What this chapter uses, so people can find things. Seen only by the lead, deputies and
        global admins.
      </P>
      {updatedAt ? (
        <dl className="m-0 mb-4 grid gap-4 sm:grid-cols-2">
          {purposes.map((purpose) => {
            const answer = tools.find((t) => t.purpose === purpose.key)?.answer
            return (
              <div key={purpose.key} className="wrap-break-word min-w-0">
                <dt className="font-medium">{purpose.label}</dt>
                <dd className="m-0">
                  {!answer ? (
                    <span className="text-text-light">Not answered</span>
                  ) : answer.link ? (
                    <TextLink href={answer.link} target="_blank" rel="noopener noreferrer">
                      {toolLabel(purpose, answer)}
                    </TextLink>
                  ) : (
                    toolLabel(purpose, answer)
                  )}
                  {answer?.note && (
                    <span className="block text-text-light text-sm">{answer.note}</span>
                  )}
                </dd>
              </div>
            )
          })}
        </dl>
      ) : (
        <P>Not filled in yet.</P>
      )}
      {chapter.canEdit && (
        <Button href={`/admin/chapters/${chapter.id}/how-we-work`} variant="outline">
          {updatedAt ? 'Update how we work' : 'Fill in how we work'}
        </Button>
      )}
    </section>
  )
}
