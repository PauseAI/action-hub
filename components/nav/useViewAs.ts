'use client'

import { useState } from 'react'
import { usePathname, useRouter } from 'next/navigation'
import { useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/lib/auth-context'
import { setViewingAsVolunteer } from '@/lib/view-as'

/** Lets staff switch between their own view of the site and a volunteer's. */
export function useViewAs() {
  const { user, refreshUser } = useAuth()
  const queryClient = useQueryClient()
  const pathname = usePathname()
  const router = useRouter()
  const [switching, setSwitching] = useState(false)
  const asVolunteer = Boolean(user?.viewingAsVolunteer)

  async function toggle() {
    setSwitching(true)
    setViewingAsVolunteer(!asVolunteer)
    // Admin pages render nothing for a volunteer, so leave them for somewhere that does.
    if (!asVolunteer && pathname.startsWith('/admin')) router.push('/dashboard')
    await refreshUser()
    await queryClient.resetQueries()
    setSwitching(false)
  }

  return {
    asVolunteer,
    switching,
    toggle,
    label: asVolunteer ? 'Back to the admin view' : 'View as a volunteer',
  }
}
