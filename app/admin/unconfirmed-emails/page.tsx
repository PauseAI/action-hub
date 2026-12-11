'use client'

import Link from 'next/link'
import { useQuery } from '@tanstack/react-query'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { formatDate } from '@/lib/format-date'
import { plural } from '@/lib/plural'
import { SECTION_CARD } from '@/lib/ui-classes'
import type { UnconfirmedAccount } from '@/lib/unconfirmed-emails'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'

const when = (date: Date | null) => (date ? formatDate(date) : 'never')

function involvement(person: UnconfirmedAccount): string[] {
  const parts: string[] = []
  if (person.roles.length) parts.push(person.roles.join(', '))
  if (person.tasksLeading) parts.push(`leads ${plural(person.tasksLeading, 'open task')}`)
  if (person.tasksHelping) parts.push(`helps on ${plural(person.tasksHelping, 'open task')}`)
  for (const project of person.projects) parts.push(`${project.role} of ${project.title}`)
  for (const team of person.teams) parts.push(`${team.name}${team.leader ? ' (leader)' : ''}`)
  return parts
}

/** The report from unconfirmedAccounts (lib/unconfirmed-emails.ts); it changes no requirement. */
export default function AdminUnconfirmedEmailsPage() {
  const { user, loading } = useRequireAdmin()
  const { data, isError } = useQuery({
    ...orpc.admin.unconfirmedEmails.list.queryOptions(),
    enabled: !!user?.isAdmin,
  })
  if (loading || !user?.isAdmin) return null

  const people = data?.people ?? []
  const involved = people.filter((p) => involvement(p).length > 0).length

  return (
    <main className="container py-5 pb-15">
      <H1>Unconfirmed emails</H1>
      <P className="text-text-light max-w-3xl">
        Approved accounts whose email address is not confirmed, most recently active first. Today a
        confirmed email is needed only for projects, calls for volunteers and contact requests; this
        shows who a wider requirement would stop, and what they are part of.
      </P>
      {isError && (
        <P role="alert" className="text-error">
          The report could not be loaded. Try again in a moment.
        </P>
      )}
      {data && (
        <P role="status" className="font-semibold">
          {plural(data.total, 'account')}
          {people.length < data.total &&
            ` (the ${people.length} most recently active listed)`}, {involved} of those listed part
          of open work, a team or a role.
        </P>
      )}
      <ul className="list-none p-0 m-0 grid gap-3">
        {people.map((person) => {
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
                Joined {when(person.joinedAt)} · last active {when(person.lastActiveAt)}
              </P>
              <P className="text-sm m-0 mt-1">
                {parts.length ? parts.join(' · ') : 'Not part of any open work, team or role.'}
              </P>
            </li>
          )
        })}
      </ul>
      {data?.total === 0 && <P className="text-text-light">Everyone has confirmed.</P>}
    </main>
  )
}
