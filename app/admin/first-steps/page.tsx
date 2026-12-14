'use client'

import Link from 'next/link'
import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import FilterDropdown from '@/components/FilterDropdown'
import { H1 } from '@/components/Heading'
import FirstStepEditor from '@/components/FirstStepEditor'
import { P } from '@/components/Text'
import { useRequireAdmin } from '@/lib/hooks/auth'
import { useCountries } from '@/lib/hooks/countries'
import { orpc } from '@/lib/orpc'
import type { FirstStepScope } from '@/lib/first-steps'
import { SECTION_CARD } from '@/lib/ui-classes'

const EVERYONE = 'everyone'

/** A scope as a picker value: "everyone", "country:UK" or "chapter:3". */
const scopeKey = (scope: FirstStepScope) =>
  scope.kind === 'everyone'
    ? EVERYONE
    : scope.kind === 'country'
      ? `country:${scope.country}`
      : `chapter:${scope.chapterId}`

function scopeFromKey(key: string): FirstStepScope {
  const [kind, value] = key.split(/:(.*)/)
  if (kind === 'country') return { kind: 'country', country: value }
  if (kind === 'chapter') return { kind: 'chapter', chapterId: Number(value) }
  return { kind: 'everyone' }
}

/** First steps for everyone, a country or a chapter, for global admins. */
export default function AdminFirstStepsPage() {
  const { user, loading } = useRequireAdmin()
  const [key, setKey] = useState(EVERYONE)
  const { countries } = useCountries()
  const enabled = !!user?.isAdmin
  const { data: chapters } = useQuery({ ...orpc.admin.chapters.list.queryOptions(), enabled })
  const { data: scopes = [] } = useQuery({
    ...orpc.admin.firstSteps.scopes.queryOptions(),
    enabled,
  })
  if (loading || !user?.isAdmin) return null

  const counts = new Map(scopes.map((s) => [scopeKey(s.scope), s.count]))
  const withCount = (value: string, label: string) => {
    const n = counts.get(value)
    return { value, label: n ? `${label} (${n})` : label }
  }
  const options = [
    withCount(EVERYONE, 'Everyone'),
    ...(chapters?.chapters ?? []).map((c) =>
      withCount(`chapter:${c.id}`, `${c.name} chapter members`),
    ),
    ...countries.map((c) => withCount(`country:${c.code}`, `People in ${c.name}`)),
  ]

  return (
    <main className="container py-5 pb-15">
      <P className="text-sm m-0">
        <Link className="text-primary-text underline" href="/admin">
          Admin
        </Link>
      </P>
      <H1>First steps</H1>
      <P className="text-text-light">
        First steps on a volunteer&apos;s Home. They see the tasks for everyone, for their country
        and for their chapter, and can tick off or dismiss each. A chapter&apos;s lead and deputies
        edit their chapter&apos;s on its chapter page.
      </P>
      <div className="mb-5 max-w-md">
        <FilterDropdown
          id="first-step-scope"
          label="Shown to"
          ariaLabel="Shown to"
          value={key}
          options={options}
          onChange={setKey}
          searchable
        />
      </div>
      <section className={SECTION_CARD}>
        <FirstStepEditor key={key} scope={scopeFromKey(key)} />
      </section>
    </main>
  )
}
