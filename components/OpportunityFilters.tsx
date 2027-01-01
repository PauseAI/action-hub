'use client'

import { useState } from 'react'
import Button from '@/components/Button'
import FilterDropdown, { type FilterOption } from '@/components/FilterDropdown'
import FormLabel from '@/components/FormLabel'
import Input from '@/components/ui/Input'
import { useCountries } from '@/lib/hooks/countries'
import type { useOpportunityFilters } from '@/lib/hooks/opportunity-filters'
import { FILTERS, type FilterKey } from '@/lib/opportunity-filters'

const SHOW = [
  { value: '', label: 'Everything to come' },
  { value: 'past', label: 'Past' },
]

/**
 * Search, filters and order for a view of opportunities. All but search fold away, so that the list
 * comes first; the filters that are on stay in sight, each to be taken off with a click.
 */
export default function OpportunityFilters({
  view,
  children,
}: {
  view: ReturnType<typeof useOpportunityFilters>
  /** More dropdowns, put after the filters. */
  children?: React.ReactNode
}) {
  const { countries } = useCountries()
  const [open, setOpen] = useState(false)
  const optionsFor = (key: FilterKey): FilterOption[] => {
    const { any, options } = FILTERS[key]
    if (key !== 'where') return [{ value: '', label: any }, ...options]
    return [
      { value: '', label: any },
      { value: 'regions', label: 'Regions', header: true },
      ...options,
      { value: 'countries', label: 'Countries', header: true },
      ...countries.map((c) => ({ value: c.code, label: c.name })),
    ]
  }
  return (
    <div className="mb-5">
      <FormLabel htmlFor="opportunities-search">Search</FormLabel>
      <div className="flex gap-2">
        <Input
          id="opportunities-search"
          type="search"
          placeholder="Title, details or country"
          className="min-w-0 flex-1"
          value={view.search}
          onChange={(e) => view.setSearch(e.target.value)}
        />
        <Button
          variant="secondary"
          aria-expanded={open}
          aria-controls="opportunities-filters"
          onClick={() => setOpen(!open)}
        >
          Filters{view.on > 0 && ` (${view.on})`}
        </Button>
      </div>
      <div
        id="opportunities-filters"
        className={`mt-3 gap-3 sm:grid-cols-2 xl:grid-cols-4 ${open ? 'grid' : 'hidden'}`}
      >
        {view.offered.map((key) => (
          <FilterDropdown
            key={key}
            id={`opportunities-${key}`}
            label={FILTERS[key].label}
            ariaLabel={FILTERS[key].label}
            value={view.filters[key] ?? ''}
            options={optionsFor(key)}
            onChange={(value) => view.set(key, value)}
            searchable={key === 'where'}
          />
        ))}
        <FilterDropdown
          id="opportunities-show"
          label="Show"
          ariaLabel="Show"
          value={view.past ? 'past' : ''}
          options={SHOW}
          onChange={(value) => view.set('show', value)}
        />
        <FilterDropdown
          id="opportunities-sort"
          label="Sort by"
          ariaLabel="Sort by"
          value={view.sort}
          options={view.sorts.map((s) =>
            view.past && s.value === '' ? { ...s, label: 'Latest' } : s,
          )}
          onChange={(value) => view.set('sort', value)}
        />
        {children}
      </div>
      {view.on > 0 && (
        <ul aria-label="Filters on" className="m-0 mt-3 flex list-none flex-wrap gap-2 p-0">
          {view.offered.map((key) => {
            const value = view.filters[key]
            if (!value) return null
            const label = optionsFor(key).find((o) => o.value === value)?.label ?? value
            return (
              <li key={key}>
                <button
                  type="button"
                  aria-label={`Remove filter: ${FILTERS[key].label}, ${label}`}
                  onClick={() => view.set(key, '')}
                  className="cursor-pointer rounded-full border-0 bg-chip px-3 py-1 text-sm text-chip-text"
                >
                  {label} ×
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
