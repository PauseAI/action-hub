'use client'

import { useEffect } from 'react'
import { useSearchParams } from 'next/navigation'
import { useSetParam, useUrlSearchInput } from '@/lib/hooks/url-filters'
import {
  filtersOffered,
  readFilters,
  SORT_OPTIONS,
  type FilterKey,
  type OpportunitySort,
} from '@/lib/opportunity-filters'
import { isGrouping } from '@/lib/opportunity-views'

const SHOWN = ['past', 'all'] as const

let lastList = '/opportunities'
/** The address of the list as last seen, filters and all, for a link back to it. */
export const lastOpportunityList = () => lastList

/** What a view of opportunities is narrowed to and sorted by, all kept in its address. */
export function useOpportunityFilters({ manages }: { manages: boolean }) {
  const params = useSearchParams()
  const setParam = useSetParam()
  const [search, setSearch] = useUrlSearchInput('q')
  const show = SHOWN.find((s) => s === params.get('show')) ?? ''
  const past = show === 'past'
  const group = params.get('group')
  const filters = readFilters(params, { past, manages })
  const sorts = SORT_OPTIONS.filter((s) => !past || s.value !== 'date')
  const sort: OpportunitySort = sorts.find((s) => s.value === params.get('sort'))?.value ?? ''
  const address = params.toString()
  useEffect(() => {
    lastList = address ? `/opportunities?${address}` : '/opportunities'
  }, [address])
  return {
    /** Which are listed: blank for those still to come. */
    show,
    past,
    group: isGrouping(group) ? group : null,
    search,
    setSearch,
    offered: filtersOffered({ past, manages }),
    filters,
    /** How many filters are on, not counting the search. */
    on: Object.keys(filters).length,
    narrowed: search.trim() !== '' || Object.keys(filters).length > 0,
    sort,
    sorts,
    /** Changes one part of the address; blank puts it back. */
    set: (key: FilterKey | 'show' | 'sort' | 'group', value: string) => setParam(key, value),
    /** Opens a ready-made view (`VIEWS`), as a step that Back undoes. */
    open: (query: string) => {
      const next = new URLSearchParams(query)
      const seenAs = params.get('as')
      if (seenAs) next.set('as', seenAs)
      window.history.pushState(null, '', `/opportunities?${next}`)
    },
    /** Takes away the search and every filter, leaving which list it is and its order. */
    clear: () => {
      setSearch('')
      for (const key of filtersOffered({ past: false, manages: true })) setParam(key, '')
    },
  }
}
