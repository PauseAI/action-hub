'use client'

import { Suspense, useEffect } from 'react'
import Link from 'next/link'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { useUrlParam } from '@/lib/hooks/url-filters'
import { DIRECTORY_PAGE_SIZE as PAGE_SIZE } from '@/lib/pagination'
import { orpc } from '@/lib/orpc'
import { formatDate } from '@/lib/format-date'
import { plural } from '@/lib/plural'
import { SECTION_CARD } from '@/lib/ui-classes'
import type { UnconfirmedAccount } from '@/lib/unconfirmed-emails'
import { runsTeam } from '@/lib/team-access'
import Button from '@/components/Button'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'

const when = (date: Date | null) => (date ? formatDate(date) : 'never')

function involvement(person: UnconfirmedAccount): string[] {
  const parts: string[] = []
  if (person.roles.length) parts.push(person.roles.join(', '))
  if (person.tasksLeading) parts.push(`leads ${plural(person.tasksLeading, 'open task')}`)
  if (person.tasksHelping) parts.push(`helps on ${plural(person.tasksHelping, 'open task')}`)
  for (const project of person.projects) parts.push(`${project.role} of ${project.title}`)
  for (const team of person.teams) {
    parts.push(runsTeam(team.role) ? `${team.name} (${team.role})` : team.name)
  }
  return parts
}

function UnconfirmedEmailsReport() {
  const { user, loading } = useRequireAdmin()
  const [pageParam, setPageParam] = useUrlParam('page')
  const page = Math.max(1, parseInt(pageParam, 10) || 1)
  const { data, isError, isPlaceholderData } = useQuery({
    ...orpc.admin.unconfirmedEmails.list.queryOptions({
      input: { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE },
    }),
    enabled: !!user?.isAdmin,
    placeholderData: keepPreviousData,
  })
  const lastPage = data && Math.max(1, Math.ceil(data.total / PAGE_SIZE))
  // A bookmarked page, or one emptied as people confirm, goes to the last page there is.
  useEffect(() => {
    if (lastPage && !isPlaceholderData && page > lastPage) {
      setPageParam(lastPage === 1 ? '' : String(lastPage))
    }
  }, [lastPage, isPlaceholderData, page, setPageParam])
  if (loading || !user?.isAdmin) return null

  const people = data?.people ?? []
  const involved = people.filter((p) => involvement(p).length > 0).length
  // Without a total (the page failed to load), still offer the way back.
  const totalPages = lastPage ?? page
  const first = (page - 1) * PAGE_SIZE + 1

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
          {/* While the next page loads, the rows on screen are still the last page's. */}
          {people.length > 0 &&
            !isPlaceholderData &&
            `; showing ${first} to ${first + people.length - 1}, ${involved} of them part of open work, a team or a role`}
          .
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
      {totalPages > 1 && (
        <nav aria-label="Pages" className="flex items-center justify-center gap-4 mt-6">
          <Button
            variant="outline"
            size="sm"
            disabled={page <= 1 || isPlaceholderData}
            onClick={() => setPageParam(page - 1 === 1 ? '' : String(page - 1))}
          >
            Previous
          </Button>
          <span className="text-sm text-text-light">
            Page {page} of {totalPages}
          </span>
          <Button
            variant="outline"
            size="sm"
            disabled={page >= totalPages || isPlaceholderData}
            onClick={() => setPageParam(String(page + 1))}
          >
            Next
          </Button>
        </nav>
      )}
    </main>
  )
}

/** The report from unconfirmedAccounts (lib/unconfirmed-emails.ts); it changes no requirement. */
export default function AdminUnconfirmedEmailsPage() {
  // The page number lives in the URL, which needs a Suspense boundary to read.
  return (
    <Suspense>
      <UnconfirmedEmailsReport />
    </Suspense>
  )
}
