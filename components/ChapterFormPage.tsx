import type { ReactNode } from 'react'
import Link from 'next/link'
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

/** What someone sees at a form they may not open, whether or not there is one. */
export const ChapterFormNotFound = () => (
  <ChapterFormPage back={{ href: '/admin', label: 'Back to admin' }} title="Page not found" />
)
