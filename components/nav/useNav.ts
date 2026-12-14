'use client'

import { useEffect } from 'react'
import { usePathname } from 'next/navigation'
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { useAuth } from '@/lib/auth-context'
import { isApprovedMember } from '@/lib/hooks/auth'
import { orpc } from '@/lib/orpc'
import { navFor, type Nav, type NavTeam } from '@/lib/nav'
import { runsTeam } from '@/lib/team-access'

/** The signed-in person's navigation, with its counts kept fresh; null when signed out. */
export function useNav(): Nav | null {
  const { user } = useAuth()
  const member = isApprovedMember(user)
  const staff = Boolean(user && (user.access.globalAdmin || user.access.role))
  const pathname = usePathname()
  const queryClient = useQueryClient()

  const { data: inbox } = useQuery({
    ...orpc.notifications.counts.queryOptions(),
    enabled: !!user,
    // Notifications caused by other people arrive without the viewer doing anything.
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
  })
  const { data: admin } = useQuery({
    ...orpc.admin.overview.counts.queryOptions(),
    enabled: staff,
    // Counting possible duplicates scans every volunteer, so this refreshes at most once a
    // minute as the person moves between pages, and at once after an admin action.
    staleTime: 60_000,
  })
  const { data: teamList } = useQuery({
    ...orpc.teams.list.queryOptions(),
    enabled: member,
    staleTime: 5 * 60_000,
  })
  const teams: NavTeam[] = (teamList?.teams ?? []).flatMap((t) =>
    t.viewerRole ? [{ id: t.id, name: t.name, role: t.viewerRole }] : [],
  )
  const runTeams = teams.filter((t) => runsTeam(t.role))
  const requests = useQueries({
    queries: runTeams.map((t) => ({
      ...orpc.teams.listJoinRequests.queryOptions({ input: { teamId: t.id } }),
      staleTime: 60_000,
    })),
  })
  const joinRequests = Object.fromEntries(
    runTeams.map((t, i) => [t.id, requests[i].data?.requests.length ?? 0]),
  )

  // Acting on something (accepting work, joining a team) can clear what is counted.
  useEffect(() => {
    if (!user) return
    return queryClient.getMutationCache().subscribe((event) => {
      if (event.type === 'updated' && event.action.type === 'success') {
        const [path] = (event.mutation.options.mutationKey ?? []) as [string[]?]
        if (path?.[0] === 'admin') {
          void queryClient.invalidateQueries({ queryKey: orpc.admin.overview.counts.key() })
        }
        for (const key of [
          orpc.notifications.counts.key(),
          orpc.teams.list.key(),
          orpc.teams.listJoinRequests.key(),
        ]) {
          void queryClient.invalidateQueries({ queryKey: key })
        }
      }
    })
  }, [user, queryClient])

  useEffect(() => {
    if (!user) return
    void queryClient.invalidateQueries({ queryKey: orpc.notifications.counts.key() })
    void queryClient.refetchQueries({ queryKey: orpc.admin.overview.counts.key(), stale: true })
  }, [pathname, user, queryClient])

  if (!user) return null
  return navFor(
    user,
    { teams, joinRequests },
    {
      inbox: inbox && {
        waiting: inbox.needs_action + inbox.message,
        updates: inbox.update > 0,
      },
      admin,
    },
  )
}
