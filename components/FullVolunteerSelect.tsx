'use client'

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import PersonSelect, { type PersonSelectProps } from '@/components/PersonSelect'
import { orpc } from '@/lib/orpc'

export type { PinnedGroup } from '@/components/PersonSelect'

const RESULT_LIMIT = 20

interface Props extends PersonSelectProps {
  enabled?: boolean
  /**
   * The chapter to search, for someone whose directory spans chapters; everyone else's search is
   * held to their own. A project's pickers pass `pickerChapter` (lib/chapter-access.ts).
   */
  chapter?: number | 'pool'
}

// Typeahead over a server-side search (name/bio) of the whole volunteer base, rather than
// LocalVolunteerSelect's filter over a list the caller already has — for picking one volunteer
// out of however many there are. Each option shows name plus location context (local group or
// country) so admins can make location-aware assignments, and to a global admin the email and
// any duplicate mark too.
export default function FullVolunteerSelect({ enabled = true, chapter, ...props }: Props) {
  const [search, setSearch] = useState('')
  const { data } = useQuery({
    ...orpc.volunteers.list.queryOptions({
      input: { limit: RESULT_LIMIT, search: search || undefined, chapter },
    }),
    enabled,
  })
  // Label stays just the name — it's what the trigger shows once selected, and what the
  // e2e suite matches on. The rest goes in the description, which the search also matches
  // and which stays out of the option's accessible name.
  const found = (data?.volunteers ?? []).map((v) => ({
    id: v.id,
    name: v.name,
    description:
      [
        v.email,
        [v.localGroup, v.country].filter(Boolean).join(', '),
        v.duplicateOf && `duplicate of ${v.duplicateOf.name}`,
      ]
        .filter(Boolean)
        .join(' · ') || undefined,
  }))
  return <PersonSelect {...props} found={found} onSearch={setSearch} />
}
