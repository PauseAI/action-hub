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

/** Search, filters and order for a view of opportunities. On a phone all but search fold away. */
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
          className="sm:hidden"
          aria-expanded={open}
          aria-controls="opportunities-filters"
          onClick={() => setOpen(!open)}
        >
          Filters{view.on > 0 && ` (${view.on})`}
        </Button>
      </div>
      <div
        id="opportunities-filters"
        className={`mt-3 gap-3 sm:grid sm:grid-cols-2 xl:grid-cols-4 ${open ? 'grid' : 'hidden'}`}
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
    </div>
  )
}
