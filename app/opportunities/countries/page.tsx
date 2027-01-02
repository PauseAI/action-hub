'use client'

import { useState } from 'react'
import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { InferRouterOutputs } from '@orpc/server'
import type { AppRouter } from '@/server/router'
import AccessPointPicker from '@/components/AccessPointPicker'
import Button from '@/components/Button'
import EmptyState from '@/components/EmptyState'
import FilterDropdown from '@/components/FilterDropdown'
import FormLabel from '@/components/FormLabel'
import { H1, H2 } from '@/components/Heading'
import LoadFailed from '@/components/LoadFailed'
import PageLoading from '@/components/PageLoading'
import { P } from '@/components/Text'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import Textarea from '@/components/ui/Textarea'
import { useRequireOpportunities } from '@/lib/hooks/auth'
import { useCountries } from '@/lib/hooks/countries'
import { lastOpportunityList } from '@/lib/hooks/opportunity-filters'
import { ACCESS_POINT_LABELS } from '@/lib/opportunity-labels'
import { orpc } from '@/lib/orpc'
import { canManageOpportunities } from '@/lib/permissions'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

type Profile = InferRouterOutputs<AppRouter>['countryProfiles']['list'][number]
/** A profile, or a country about to be given one, which has no `updatedAt`. */
type Editable = Omit<Profile, 'updatedAt' | 'region'> & { updatedAt: Date | null }

const BLANK = {
  searchLanguages: null,
  targets: null,
  priorities: null,
  skip: null,
  accessPoints: [],
  updatedAt: null,
}

const TEXTS = [
  {
    key: 'searchLanguages',
    label: 'Languages to search in',
    hint: 'Such as English, Irish.',
  },
  {
    key: 'targets',
    label: 'Key targets',
    hint: 'The ministries, regulators or offices that decide.',
  },
  { key: 'priorities', label: 'Priorities', hint: 'What matters most there at the moment.' },
  { key: 'skip', label: 'What to skip', hint: 'What is not worth adding.' },
] as const

function ProfileForm({ profile, onDone }: { profile: Editable; onDone: () => void }) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  // Kept from when the form opened, so a fetch meanwhile cannot hide that someone else saved.
  const [opened] = useState(profile)
  const [values, setValues] = useState({
    searchLanguages: profile.searchLanguages ?? '',
    targets: profile.targets ?? '',
    priorities: profile.priorities ?? '',
    skip: profile.skip ?? '',
    accessPoints: profile.accessPoints,
  })
  const save = useMutation({
    ...orpc.countryProfiles.save.mutationOptions(),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: orpc.countryProfiles.key() })
      showToast(`${opened.name} saved`, 'success')
      onDone()
    },
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
  })
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(e) => {
        e.preventDefault()
        save.mutate({ country: opened.code, basedOn: opened.updatedAt, ...values })
      }}
    >
      {TEXTS.map(({ key, label, hint }) => (
        <div key={key}>
          <FormLabel htmlFor={`profile-${opened.code}-${key}`}>{label}</FormLabel>
          <Textarea
            id={`profile-${opened.code}-${key}`}
            className="min-h-16"
            maxLength={2000}
            value={values[key]}
            onChange={(e) => setValues((v) => ({ ...v, [key]: e.target.value }))}
          />
          <P className="mt-1 mb-0 text-sm text-text-light">{hint}</P>
        </div>
      ))}
      <AccessPointPicker
        chosen={values.accessPoints}
        onChange={(accessPoints) => setValues((v) => ({ ...v, accessPoints }))}
      />
      <div className="flex gap-2">
        <Button type="submit" disabled={save.isPending}>
          Save
        </Button>
        <Button type="button" variant="secondary" disabled={save.isPending} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  )
}

function ProfileCard({
  profile,
  manages,
  editing,
  busy,
  onEdit,
  onDone,
}: {
  profile: Editable
  manages: boolean
  editing: boolean
  /** Another profile's form is open. */
  busy: boolean
  onEdit: () => void
  onDone: () => void
}) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [removing, setRemoving] = useState(false)
  const remove = useMutation({
    ...orpc.countryProfiles.remove.mutationOptions(),
    onSuccess: () => showToast(`${profile.name} removed`, 'success'),
    onError: (err: unknown) => showToast((err as Error).message, 'error'),
    onSettled: () => {
      setRemoving(false)
      return queryClient.invalidateQueries({ queryKey: orpc.countryProfiles.key() })
    },
  })
  const shown = [
    ...TEXTS.map(({ key, label }) => ({ label, value: profile[key] })),
    {
      label: 'Ways in',
      value: profile.accessPoints.map((p) => ACCESS_POINT_LABELS[p]).join(', '),
    },
  ]
  return (
    <section
      aria-labelledby={`profile-${profile.code}`}
      className={`${SECTION_CARD} mb-4 wrap-break-word`}
    >
      <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
        <H2 id={`profile-${profile.code}`} className="m-0">
          {profile.name}
        </H2>
        {!editing && (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="secondary"
              aria-label={`Edit ${profile.name}`}
              disabled={busy}
              onClick={onEdit}
            >
              Edit
            </Button>
            {manages && (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Remove ${profile.name}`}
                onClick={() => setRemoving(true)}
              >
                Remove
              </Button>
            )}
          </div>
        )}
      </div>
      {editing ? (
        <ProfileForm profile={profile} onDone={onDone} />
      ) : (
        <dl className="m-0 grid gap-x-4 gap-y-2 sm:grid-cols-[12rem_minmax(0,1fr)]">
          {shown.map(({ label, value }) => (
            <div key={label} className="sm:contents">
              <dt className="font-semibold">{label}</dt>
              <dd className={`m-0 whitespace-pre-line ${value ? '' : 'text-text-light'}`}>
                {value || 'Not filled in'}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <ConfirmDialog
        isOpen={removing}
        title={`Remove ${profile.name}?`}
        body="Its profile is deleted for good, and scans stop looking there. Its opportunities stay."
        confirmLabel="Remove"
        danger
        busy={remove.isPending}
        onConfirm={() => remove.mutate({ country: profile.code })}
        onClose={() => setRemoving(false)}
      />
    </section>
  )
}

/** What to look for in each country PauseAI tracks, for people and for Claude's scans. */
export default function CountryProfilesPage() {
  const { user, loading } = useRequireOpportunities()
  const { countries } = useCountries()
  // One form at a time, held here so that it outlives its country being removed by someone else.
  const [editing, setEditing] = useState<Editable | null>(null)
  const { data, isError, refetch } = useQuery({
    ...orpc.countryProfiles.list.queryOptions(),
    enabled: !!user,
  })
  if (loading || !user || (!data && !isError)) return <PageLoading />
  const manages = canManageOpportunities(user)
  const isListed = (code: string) => data?.some((p) => p.code === code)
  const shown: Editable[] = [
    ...(editing && !isListed(editing.code) ? [editing] : []),
    ...(data ?? []),
  ]
  const offered = countries.filter((c) => !isListed(c.code))

  return (
    <main className="container py-5 pb-15">
      <Link href={lastOpportunityList()} className="mb-4 block text-sm text-primary-text underline">
        ← All opportunities
      </Link>
      <H1>Country profiles</H1>
      <P className="text-text-light">
        What to look for in each country. Claude&apos;s scheduled scans read this before they
        search.
      </P>
      {!data ? (
        <LoadFailed what="country profiles" onRetry={refetch} />
      ) : (
        <>
          {manages && !editing && (
            <div className="mb-5 max-w-sm">
              <FilterDropdown
                id="add-country"
                label="Add a country"
                ariaLabel="Add a country"
                placeholderLabel="Choose a country…"
                value=""
                searchable
                options={offered.map((c) => ({ value: c.code, label: c.name }))}
                onChange={(code) =>
                  setEditing({ ...BLANK, code, name: offered.find((c) => c.code === code)!.name })
                }
              />
            </div>
          )}
          {shown.map((p) => (
            <ProfileCard
              key={p.code}
              profile={p}
              manages={manages}
              editing={editing?.code === p.code}
              busy={editing !== null}
              onEdit={() => setEditing(p)}
              onDone={() => setEditing(null)}
            />
          ))}
          {shown.length === 0 && (
            <EmptyState
              title="No countries yet"
              body={
                manages
                  ? 'Add the first one above.'
                  : 'Ask PauseAI Global to add your country, so that scans look there.'
              }
            />
          )}
        </>
      )}
    </main>
  )
}
