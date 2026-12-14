'use client'

import { useState, type FormEvent } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import FilterDropdown from '@/components/FilterDropdown'
import Button from '@/components/Button'
import Input from '@/components/ui/Input'
import { useToast } from '@/lib/toast'
import { orpc } from '@/lib/orpc'

const TOWN = 'town'

/**
 * Says where a project that does not yet say happens, in one pick: online, or in person
 * anywhere in its country, in one of its chapter's local groups, or in a town named here.
 */
export default function ProjectPlaceChooser({
  project,
  onSaved,
}: {
  project: { id: number; title: string; nationalChapterId: number | null }
  onSaved: () => void
}) {
  const toast = useToast()
  const [choice, setChoice] = useState('')
  const [town, setTown] = useState('')
  const chapterId = project.nationalChapterId
  const { data: groupsData } = useQuery({
    ...orpc.localGroups.list.queryOptions({ input: { chapterId: chapterId ?? undefined } }),
    enabled: chapterId !== null,
  })
  const groups = chapterId === null ? [] : (groupsData?.groups ?? [])
  const save = useMutation({
    ...orpc.projects.update.mutationOptions(),
    onSuccess: onSaved,
    onError: (err: unknown) => {
      if (choice !== TOWN) setChoice('')
      toast(err instanceof Error ? err.message : 'Failed to save where it happens', 'error')
    },
  })

  function pick(value: string) {
    setChoice(value)
    if (value === TOWN) return
    const id = project.id
    if (value === 'online') save.mutate({ id, reach: 'REMOTE' })
    else if (value === 'nationwide') save.mutate({ id, reach: 'NATIONWIDE' })
    else save.mutate({ id, reach: 'LOCAL', localGroupId: Number(value) })
  }

  function saveTown(e: FormEvent) {
    e.preventDefault()
    save.mutate({ id: project.id, reach: 'CITY', city: town.trim() })
  }

  return (
    <div className="flex flex-wrap items-end gap-2">
      <FilterDropdown
        id={`place-${project.id}`}
        label="Where does this happen?"
        hideLabel
        ariaLabel={`Where ${project.title} happens`}
        value={choice}
        placeholderLabel="Online or in person?"
        options={[
          { value: 'online', label: 'Online' },
          { value: 'nationwide', label: 'In person, anywhere in the country' },
          ...groups.map((g) => ({ value: String(g.id), label: `In person, ${g.name}` })),
          { value: TOWN, label: 'In person, in a town or city…' },
        ]}
        onChange={pick}
      />
      {choice === TOWN && (
        <form className="flex gap-2" onSubmit={saveTown}>
          <Input
            aria-label={`Town or city for ${project.title}`}
            placeholder="Town or city"
            value={town}
            maxLength={100}
            onChange={(e) => setTown(e.target.value)}
          />
          <Button type="submit" size="sm" disabled={town.trim() === '' || save.isPending}>
            Save
          </Button>
        </form>
      )}
    </div>
  )
}
