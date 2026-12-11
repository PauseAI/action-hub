'use client'

import Link from 'next/link'
import { useMutation, useQuery } from '@tanstack/react-query'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { formatDate } from '@/lib/format-date'
import { plural } from '@/lib/plural'
import { SECTION_CARD } from '@/lib/ui-classes'
import type { UnconfirmedAccount } from '@/lib/unconfirmed-emails'
import Button from '@/components/Button'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'

/** Sends the person a fresh confirmation link through the same route as their own "Send it again". */
function Resend({ email }: { email: string }) {
  const resend = useMutation(orpc.auth.resendVerification.mutationOptions())
  return (
    <div className="flex items-center gap-3">
      <Button
        size="sm"
        variant="outline"
        disabled={resend.isPending || resend.isSuccess}
        onClick={() => resend.mutate({ email })}
      >
        {resend.isSuccess ? 'Sent' : 'Resend confirmation email'}
      </Button>
      {resend.isError && (
        <span role="alert" className="text-sm text-error">
          {resend.error instanceof Error ? resend.error.message : 'Could not send it'}
        </span>
      )}
    </div>
  )
}

const when = (date: Date | null) => (date ? formatDate(date) : 'never')

/** What they are part of that a confirmed-email requirement would stop. */
function involvement(person: UnconfirmedAccount): string[] {
  const parts: string[] = []
  if (person.roles.length) parts.push(person.roles.join(', '))
  if (person.tasksLeading) parts.push(`leads ${plural(person.tasksLeading, 'open task')}`)
  if (person.tasksHelping) parts.push(`helps on ${plural(person.tasksHelping, 'open task')}`)
  for (const project of person.projects) parts.push(`${project.role} of ${project.title}`)
  for (const team of person.teams) parts.push(`${team.name}${team.leader ? ' (leader)' : ''}`)
  return parts
}

/**
 * Who a confirmed-email requirement would stop: approved, live accounts whose email is not
 * confirmed, and what they are part of. A report only; it changes no requirement.
 */
export default function AdminUnconfirmedEmailsPage() {
  const { user, loading } = useRequireAdmin()
  const { data: people } = useQuery({
    ...orpc.admin.unconfirmedEmails.list.queryOptions(),
    enabled: !!user?.isAdmin,
  })
  if (loading || !user?.isAdmin) return null

  const involved = people?.filter((p) => involvement(p).length > 0).length ?? 0

  return (
    <main className="container py-5 pb-15">
      <H1>Unconfirmed emails</H1>
      <P className="text-text-light max-w-3xl">
        Approved accounts whose email address is not confirmed. Today a confirmed email is needed
        only for projects, calls for volunteers and contact requests; this lists who a wider
        requirement would stop, most recently active first.
      </P>
      {people && (
        <P role="status" className="font-semibold">
          {plural(people.length, 'account')}, {involved} of them part of open work, a team or a
          role.
        </P>
      )}
      <ul className="list-none p-0 m-0 grid gap-3">
        {people?.map((person) => {
          const parts = involvement(person)
          return (
            <li
              key={person.id}
              className={SECTION_CARD}
              aria-labelledby={`unconfirmed-${person.id}`}
            >
              <H2 id={`unconfirmed-${person.id}`} className="mt-0 mb-1 text-lg">
                <Link
                  className="text-primary-text underline"
                  href={`/admin/volunteers/${person.id}`}
                >
                  {person.name}
                </Link>
              </H2>
              <P className="text-sm text-text-light m-0">
                {[person.email, person.chapter ?? 'Holding pool'].filter(Boolean).join(' · ')}
              </P>
              <P className="text-sm m-0 mt-1">
                Joined {when(person.joinedAt)} · last active {when(person.lastActiveAt)} · last
                signed in {when(person.lastSignInAt)}
              </P>
              <P className="text-sm m-0 mt-1">
                {parts.length ? parts.join(' · ') : 'Not part of any open work, team or role.'}
              </P>
              {person.email && (
                <div className="mt-3">
                  <Resend email={person.email} />
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {people?.length === 0 && <P className="text-text-light">Everyone has confirmed.</P>}
    </main>
  )
}
