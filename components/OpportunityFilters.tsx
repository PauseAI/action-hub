'use client'

import { useState } from 'react'
import Button from '@/components/Button'
import FilterDropdown, { type FilterOption } from '@/components/FilterDropdown'
import FormLabel from '@/components/FormLabel'
import Input from '@/components/ui/Input'
import Modal from '@/components/ui/Modal'
import { useCountries } from '@/lib/hooks/countries'
import type { useOpportunityFilters } from '@/lib/hooks/opportunity-filters'
import { FILTERS, MAIN_FILTERS, type FilterKey } from '@/lib/opportunity-filters'
import { plural } from '@/lib/plural'

const countOf = (on: number) => (on > 0 ? ` (${on})` : '')

/**
 * Search and filters for a view of opportunities. Where there is room, the filters used most sit
 * in a row with the rest behind a button; on a phone they are all in a sheet. Those that are on but
 * out of sight show as chips, each to be taken off with a click.
 */
export default function OpportunityFilters({
  view,
  found,
}: {
  view: ReturnType<typeof useOpportunityFilters>
  /** How many opportunities are let through. */
  found: number
}) {
  const { countries } = useCountries()
  const [more, setMore] = useState(false)
  const [sheet, setSheet] = useState(false)
  const main = view.offered.filter((key) => MAIN_FILTERS.includes(key))
  const rest = view.offered.filter((key) => !MAIN_FILTERS.includes(key))
  const restOn = rest.filter((key) => view.filters[key]).length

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
  const dropdown = (key: FilterKey, compact: boolean) => (
    <FilterDropdown
      key={key}
      id={`opportunities-${key}${compact ? '' : '-sheet'}`}
      label={FILTERS[key].label}
      ariaLabel={FILTERS[key].label}
      value={view.filters[key] ?? ''}
      options={optionsFor(key)}
      onChange={(value) => view.set(key, value)}
      searchable={key === 'where'}
      compact={compact}
    />
  )

  return (
    <div className="mb-4">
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
          aria-haspopup="dialog"
          onClick={() => setSheet(true)}
        >
          Show filters{countOf(view.on)}
        </Button>
      </div>
      <div className="mt-3 hidden flex-wrap items-center gap-2 sm:flex">
        {main.map((key) => dropdown(key, true))}
        {more && rest.map((key) => dropdown(key, true))}
        <Button variant="ghost" size="sm" aria-expanded={more} onClick={() => setMore(!more)}>
          {more ? 'Hide' : 'Show'} more filters{countOf(restOn)}
        </Button>
      </div>
      {view.on > 0 && (
        <ul
          aria-label="Filters on"
          className={`m-0 mt-3 flex list-none flex-wrap gap-2 p-0 ${more || restOn === 0 ? 'sm:hidden' : ''}`}
        >
          {view.offered.map((key) => {
            const value = view.filters[key]
            if (!value) return null
            const label = optionsFor(key).find((o) => o.value === value)?.label ?? value
            return (
              <li key={key} className={MAIN_FILTERS.includes(key) ? 'sm:hidden' : ''}>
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
      <Modal
        id="opportunities-filter-sheet"
        title="Filters"
        isOpen={sheet}
        onClose={() => setSheet(false)}
        fullScreenOnMobile
      >
        <div className="grid gap-3">{view.offered.map((key) => dropdown(key, false))}</div>
        <div className="sticky -bottom-6 -mx-6 mt-5 -mb-6 flex flex-wrap gap-2 border-0 border-t border-solid border-brand-border bg-surface p-4">
          <Button className="flex-1" onClick={() => setSheet(false)}>
            Show {plural(found, 'result')}
          </Button>
          <Button variant="secondary" disabled={!view.narrowed} onClick={view.clear}>
            Clear filters
          </Button>
        </div>
      </Modal>
    </div>
  )
}
