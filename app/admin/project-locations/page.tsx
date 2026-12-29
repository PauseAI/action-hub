'use client'

import Link from 'next/link'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import FilterDropdown from '@/components/FilterDropdown'
import ProjectPlaceChooser from '@/components/ProjectPlaceChooser'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import { useRequireStaff } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { SECTION_CARD } from '@/lib/ui-classes'

/**
 * The live projects and templates that still say only "across the country", each marked online
 * or in person where it is listed.
 */
export default function ProjectLocationsPage() {
  const { user, loading } = useRequireStaff()
  const toast = useToast()
  const queryClient = useQueryClient()
  const { data, isLoading } = useQuery({
    ...orpc.admin.overview.unplaced.queryOptions(),
    enabled: !!user,
  })
  function refresh() {
    void queryClient.invalidateQueries({ queryKey: orpc.admin.overview.key() })
  }
  const saveTemplate = useMutation({
    ...orpc.templates.update.mutationOptions(),
    onSuccess: refresh,
    onError: (err: unknown) => {
      toast(err instanceof Error ? err.message : 'Failed to save where it happens', 'error')
    },
  })

  if (loading || !user) return null
  const { projects = [], templates = [] } = data ?? {}

  return (
    <main className="container py-5 pb-15">
      <H1>Where does this happen?</H1>
      <P className="text-text-light">
        These say &ldquo;across the country&rdquo;, which doesn&apos;t tell volunteers whether they
        happen online or in person. Volunteers who only want online work still see them, marked
        &ldquo;location not set&rdquo;.
      </P>
      {isLoading ? (
        <P className="text-text-light">Loading…</P>
      ) : projects.length === 0 && templates.length === 0 ? (
        <P className="text-text-light">Every project and template says where it happens.</P>
      ) : (
        <>
          {projects.length > 0 && (
            <section aria-labelledby="unplaced-projects">
              <H2 id="unplaced-projects">Projects</H2>
              <ul className="list-none p-0 m-0 grid gap-3 mb-6">
                {projects.map((p) => (
                  <li key={p.id} className={`card ${SECTION_CARD} grid gap-2`}>
                    <div>
                      <Link href={`/projects/${p.id}`} className="font-semibold">
                        {p.title}
                      </Link>
                      {user.access.globalAdmin && (
                        <span className="text-sm text-text-light">
                          {' '}
                          · {p.chapterName ?? 'Holding pool'}
                        </span>
                      )}
                    </div>
                    <ProjectPlaceChooser project={p} onSaved={refresh} />
                  </li>
                ))}
              </ul>
            </section>
          )}
          {templates.length > 0 && (
            <section aria-labelledby="unplaced-templates">
              <H2 id="unplaced-templates">Templates</H2>
              <P className="text-sm text-text-light">
                A project made from a template picks its own local group or town.
              </P>
              <ul className="list-none p-0 m-0 grid gap-3">
                {templates.map((t) => (
                  <li key={t.id} className={`card ${SECTION_CARD} grid gap-2`}>
                    <span className="font-semibold">{t.title}</span>
                    <FilterDropdown
                      id={`template-place-${t.id}`}
                      label="Where does this happen?"
                      hideLabel
                      ariaLabel={`Where ${t.title} happens`}
                      value=""
                      placeholderLabel="Online or in person?"
                      options={[
                        { value: 'REMOTE', label: 'Online' },
                        { value: 'NATIONWIDE', label: 'In person' },
                      ]}
                      onChange={(reach) => reach !== '' && saveTemplate.mutate({ id: t.id, reach })}
                    />
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </main>
  )
}
