'use client'

import { useEffect, useState } from 'react'
import FilterDropdown, { FilterOption } from '@/components/FilterDropdown'

const DEBOUNCE_MS = 300

/** Someone a search found; `description` shows under their name, and the search matches it. */
export type FoundPerson = { id: number; name: string; description?: string }

export type PinnedGroup = { title: string; people: { id: number; name: string }[] }

export interface PersonSelectProps {
  id: string
  label: string
  ariaLabel: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  required?: boolean
  hideLabel?: boolean
  triggerClassName?: string
  /**
   * People listed first under their own headings, such as a project's owner, deputies, members
   * and applicants, whoever the search finds. Someone in two groups shows in the first.
   */
  pinned?: PinnedGroup[]
  /** People never offered, such as whoever already holds the task. */
  exclude?: number[]
}

/**
 * Typeahead over a search the caller runs on the server: `onSearch` gets what was typed, once
 * typing pauses, and `found` is what it returned.
 */
export default function PersonSelect({
  id,
  label,
  ariaLabel,
  value,
  onChange,
  placeholder = '— Select volunteer —',
  required,
  hideLabel,
  triggerClassName,
  pinned = [],
  exclude = [],
  found,
  onSearch,
}: PersonSelectProps & { found: FoundPerson[]; onSearch: (search: string) => void }) {
  const [searchInput, setSearchInput] = useState('')
  useEffect(() => {
    const t = setTimeout(() => onSearch(searchInput), DEBOUNCE_MS)
    return () => clearTimeout(t)
  }, [searchInput, onSearch])

  // Remember whichever option was last picked so the trigger keeps showing its label
  // even after a later search no longer includes it in the fetched page.
  const [selectedOption, setSelectedOption] = useState<FilterOption | null>(null)

  // A pinned person the search also found keeps the search's details, so typing their email
  // or town still finds them under their group.
  const byId = new Map(found.map((p) => [p.id, p]))
  const shown = new Set(exclude)
  const pinnedOptions: FilterOption[] = pinned.flatMap((group) => {
    const people = group.people.filter((p) => !shown.has(p.id))
    for (const p of people) shown.add(p.id)
    if (people.length === 0) return []
    return [
      { value: `__header_${group.title}`, label: group.title, header: true },
      ...people.map((p) => ({
        value: String(p.id),
        label: p.name,
        description: byId.get(p.id)?.description,
      })),
    ]
  })
  const foundOptions: FilterOption[] = found
    .filter((p) => !shown.has(p.id))
    .map((p) => ({ value: String(p.id), label: p.name, description: p.description }))
  const listed = [...pinnedOptions, ...foundOptions]
  const options: FilterOption[] = [
    { value: '', label: placeholder },
    ...(selectedOption &&
    selectedOption.value === value &&
    !listed.some((o) => o.value === selectedOption.value)
      ? [selectedOption]
      : []),
    ...pinnedOptions,
    ...(pinnedOptions.length > 0 && foundOptions.length > 0
      ? [{ value: '__header_everyone', label: 'Everyone else', header: true }]
      : []),
    ...foundOptions,
  ]

  return (
    <FilterDropdown
      id={id}
      label={label}
      ariaLabel={ariaLabel}
      value={value}
      options={options}
      onChange={(v) => {
        setSelectedOption(options.find((o) => o.value === v) ?? null)
        onChange(v)
      }}
      onQueryChange={setSearchInput}
      placeholderLabel={placeholder}
      searchable
      required={required}
      hideLabel={hideLabel}
      triggerClassName={triggerClassName}
    />
  )
}
