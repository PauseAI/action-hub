import type { ReactNode } from 'react'
import Link from 'next/link'
import { ORPCError } from '@orpc/client'
import { H1 } from '@/components/Heading'
import { P } from '@/components/Text'

/** The frame of a chapter's form pages: the way back, and the title. */
export default function ChapterFormPage({
  back,
  title,
  children,
}: {
  back: { href: string; label: string }
  title: string
  children?: ReactNode
}) {
  return (
    <main className="container py-5 pb-15">
      <P className="text-sm m-0">
        <Link className="text-primary-text underline" href={back.href}>
          {back.label}
        </Link>
      </P>
      <H1>{title}</H1>
      {children}
    </main>
  )
}

/**
 * What a page shows until its form has loaded: nothing at first, then why it could not be. A
 * chapter someone may not read is not found, whether or not there is one.
 */
export function ChapterFormUnavailable({ error }: { error: unknown }) {
  if (!error) return null
  // A mangled address asks for something no id could name, which is refused as a bad request.
  const missing = error instanceof ORPCError && ['NOT_FOUND', 'BAD_REQUEST'].includes(error.code)
  return (
    <ChapterFormPage
      back={{ href: '/admin', label: 'Back to admin' }}
      title={missing ? 'Page not found' : 'This page could not load'}
    >
      {!missing && <P>Check your connection, then reload the page.</P>}
    </ChapterFormPage>
  )
}

/**
 * A form's saved answers, once fetched since the page opened. The form keeps the answers it
 * starts with, so starting from an older cached copy would have its save refused.
 */
export const freshAnswers = <T,>(query: { data: T | undefined; isFetchedAfterMount: boolean }) =>
  query.isFetchedAfterMount ? query.data : undefined
