'use client'

import { use, useState } from 'react'
import Link from 'next/link'
import { useRequireAuth } from '@/lib/hooks/auth'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import Button from '@/components/Button'
import { H1, H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import { orpc } from '@/lib/orpc'
import { useRouter } from 'next/navigation'
import { useToast } from '@/lib/toast'
import { teamApplicationSentMessage } from '@/lib/action-messages'
import { useCooldown } from '@/lib/hooks/useCooldown'
import { useUrlParam } from '@/lib/hooks/url-filters'
import ConfirmDialog from '@/components/ui/ConfirmDialog'
import NotFoundCard from '@/components/NotFoundCard'
import ContactButton from '@/components/ContactButton'
import PersonName from '@/components/PersonName'
import Tabs from '@/components/Tabs'
import TeamMeetings from '@/components/TeamMeetings'
import { runsTeam, TEAM_ROLE_NAMES, type TeamRole } from '@/lib/team-access'

export default function TeamDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id: idParam } = use(params)
  const teamId = parseInt(idParam, 10)
  const { user, loading } = useRequireAuth()
  const showToast = useToast()
  const queryClient = useQueryClient()
  const router = useRouter()
  const [tab, setTab] = useUrlParam('tab')

  const { data: team, isLoading } = useQuery({
    ...orpc.teams.getById.queryOptions({ input: { id: teamId } }),
    enabled: !!user,
  })

  const invalidate = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.teams.getById.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.teams.list.key() }),
    ])

  const applyMutation = useMutation({
    ...orpc.teams.apply.mutationOptions(),
    onSuccess: () => {
      showToast(teamApplicationSentMessage(team?.name ?? 'this team'), 'success')
      void invalidate()
    },
    onError: (err: unknown) => {
      showToast(err instanceof Error ? err.message : 'Failed to apply', 'error')
    },
  })

  const [confirmingLeave, setConfirmingLeave] = useState(false)
  const { isCooling, start: startCooldown } = useCooldown()

  const leaveMutation = useMutation({
    ...orpc.teams.leave.mutationOptions(),
    onSuccess: (_data, variables) => {
      showToast('Left team', 'success')
      startCooldown(variables.id)
      void invalidate()
    },
    onError: (err: unknown) => {
      showToast(err instanceof Error ? err.message : 'Failed to leave team', 'error')
    },
  })

  const inviteFailed = (err: unknown) =>
    showToast(err instanceof Error ? err.message : 'Failed to answer the invite', 'error')
  const acceptInvite = useMutation({
    ...orpc.teams.acceptInvite.mutationOptions(),
    onSuccess: async (r) => {
      showToast(r.message, 'success')
      await invalidate()
      router.push(r.landing)
    },
    onError: inviteFailed,
  })
  const declineInvite = useMutation({
    ...orpc.teams.declineInvite.mutationOptions(),
    // The invite may be all that showed them the team, so they leave it.
    onSuccess: (r) => {
      showToast(r.message, 'success')
      router.push('/teams')
      void invalidate()
    },
    onError: inviteFailed,
  })
  const answering = acceptInvite.isPending || declineInvite.isPending

  if (loading || !user) return null

  if (isLoading) {
    return (
      <main className="container py-5 pb-15">
        <div className="text-center py-10 text-text-light">Loading…</div>
      </main>
    )
  }

  if (!team) {
    return (
      <NotFoundCard
        title="Team not found"
        message="This team doesn't exist, or it has been removed."
      />
    )
  }

  const isMember = team.viewerRole !== null
  const seesMeetings = isMember || team.viewerCanAdmin
  const onMeetings = seesMeetings && tab === 'meetings'
  const invite = team.viewerInvite
  const leader = team.runners.find((r) => r.role === 'leader')

  return (
    <main className="container py-5 pb-15 max-w-2xl">
      <Link href="/teams" className="text-sm text-brand-text no-underline hover:text-primary">
        ← All teams
      </Link>

      <div className="flex items-start justify-between gap-4 mt-3 mb-2">
        <H1 className="m-0">
          {team.name}
          {runsTeam(team.viewerRole) && (
            <span className="text-xs px-2 py-0.5 ml-2 rounded-full font-medium bg-primary/10 text-primary align-middle">
              {TEAM_ROLE_NAMES[team.viewerRole as TeamRole]}
            </span>
          )}
        </H1>
        {team.viewerCanAdmin || runsTeam(team.viewerRole) ? (
          <Link className="text-primary-text underline" href={`/admin/teams/${team.id}`}>
            <Button size="sm" variant="secondary">
              Manage members
            </Button>
          </Link>
        ) : isMember ? (
          <Button
            size="sm"
            variant="warning"
            disabled={leaveMutation.isPending}
            onClick={() => setConfirmingLeave(true)}
          >
            Leave
          </Button>
        ) : team.viewerRequestStatus === 'pending' ? (
          <Button size="sm" variant="secondary" disabled>
            Application pending
          </Button>
        ) : invite ? null : (
          <Button
            size="sm"
            variant={isCooling(team.id) ? 'secondary' : 'primary'}
            disabled={applyMutation.isPending || isCooling(team.id)}
            onClick={() => applyMutation.mutate({ id: team.id })}
          >
            Apply to join
          </Button>
        )}
      </div>

      {invite && (
        <section
          aria-label="Your invite"
          className="bg-surface rounded-xl shadow px-5 py-4 mb-4 flex items-center justify-between gap-3 flex-wrap"
        >
          <P className="m-0">
            <PersonName id={invite.invitedBy.id} name={invite.invitedBy.name} /> invited you to join
            this team
            {invite.project ? ` and work on ${invite.project.title}` : ''}.
          </P>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={answering}
              onClick={() => acceptInvite.mutate({ id: invite.id })}
            >
              Join team
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={answering}
              onClick={() => declineInvite.mutate({ id: invite.id })}
            >
              Decline
            </Button>
          </div>
        </section>
      )}

      {seesMeetings && (
        <Tabs
          role="tablist"
          tabs={[
            { key: 'about', label: 'About' },
            { key: 'meetings', label: 'Meetings' },
          ]}
          activeTab={onMeetings ? 'meetings' : 'about'}
          onChange={(key) => setTab(key === 'about' ? '' : key)}
        />
      )}

      {onMeetings ? (
        <TeamMeetings teamId={team.id} />
      ) : (
        <>
          {team.description && <P className="text-text-light mb-4">{team.description}</P>}

          <P className="text-sm text-text-light mb-4">
            {team.memberCount} member{team.memberCount === 1 ? '' : 's'}
            {leader && ` · Led by ${leader.name}`}
          </P>
          {team.runners.some((r) => r.id !== user.id) && (
            <ul
              aria-label="Leader and deputies"
              className="list-none p-0 m-0 mb-4 flex flex-col gap-2"
            >
              {team.runners
                .filter((l) => l.id !== user.id)
                .map((l) => (
                  <li key={l.id} className="flex items-center gap-3 flex-wrap">
                    <PersonName id={l.id} name={l.name} />
                    <span className="text-sm text-text-light">{TEAM_ROLE_NAMES[l.role]}</span>
                    <ContactButton
                      volunteerId={l.id}
                      name={l.name}
                      canMessage={l.canMessage}
                      canRequestContact={l.canRequestContact}
                      contactRequested={l.contactRequested}
                    />
                  </li>
                ))}
            </ul>
          )}

          {team.members.length > 0 && (
            <section aria-labelledby="team-members" className="mb-4">
              <H2 id="team-members" className="text-lg">
                Members
              </H2>
              <ul className="list-none p-0 m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                {team.members.map((m) => (
                  <li key={m.id}>
                    <PersonName id={m.id} name={m.name} />
                    {runsTeam(m.role) && (
                      <span className="text-text-light">
                        {' '}
                        ({TEAM_ROLE_NAMES[m.role].toLowerCase()})
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(team.viewerCanAdmin ||
            (runsTeam(team.viewerRole) && team.nationalChapterId === user.access.chapterId)) && (
            <div className="mb-4">
              <Button
                size="sm"
                href={`${team.viewerCanAdmin ? '/admin/projects/new' : '/suggest/new'}?team=${team.id}`}
              >
                New project for this team
              </Button>
            </div>
          )}

          {team.projects.length > 0 && (
            <section aria-labelledby="team-projects" className="mb-4">
              <H2 id="team-projects" className="text-lg">
                Projects
              </H2>
              <ul className="list-none p-0 m-0 flex flex-col gap-1 text-sm">
                {team.projects.map((p) => (
                  <li key={p.id}>
                    <Link className="text-primary-text underline" href={`/projects/${p.id}`}>
                      {p.title}
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {(team.lumaUrl || team.docUrl) && (
            <div className="flex gap-4 text-sm bg-surface rounded-xl shadow px-5 py-4">
              {team.lumaUrl && (
                <a
                  href={team.lumaUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-brand-text no-underline hover:text-primary"
                >
                  Meeting calendar
                </a>
              )}
              {team.docUrl && (
                <a
                  href={team.docUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-brand-text no-underline hover:text-primary"
                >
                  Team doc
                </a>
              )}
            </div>
          )}
        </>
      )}

      {confirmingLeave && (
        <ConfirmDialog
          id="confirm-leave-team"
          isOpen
          title={`Leave ${team.name}?`}
          body="You'll need to apply again and be approved to rejoin."
          confirmLabel="Leave"
          busyLabel="Leaving…"
          danger
          busy={leaveMutation.isPending}
          onConfirm={() => {
            leaveMutation.mutate({ id: team.id })
            setConfirmingLeave(false)
          }}
          onClose={() => setConfirmingLeave(false)}
        />
      )}
    </main>
  )
}
