'use client'

import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { orpc } from '@/lib/orpc'
import { useToast } from '@/lib/toast'
import { formatDate } from '@/lib/format-date'
import { SECTION_CARD } from '@/lib/ui-classes'
import { TEAM_INVITE_DAYS, TEAM_INVITE_MAX } from '@/lib/team-access'
import Button from '@/components/Button'
import FilterDropdown from '@/components/FilterDropdown'
import FormLabel from '@/components/FormLabel'
import { H2 } from '@/components/Heading'
import { P } from '@/components/Text'
import Textarea from '@/components/ui/Textarea'

/**
 * Whoever runs a team invites people by email, optionally onto one of its projects
 * (`teams.invite`, lib/team-invites.ts), and sees the invites still waiting.
 */
export default function TeamInvites({
  teamId,
  projects,
}: {
  teamId: number
  projects: { id: number; title: string }[]
}) {
  const showToast = useToast()
  const queryClient = useQueryClient()
  const [emails, setEmails] = useState('')
  const [projectId, setProjectId] = useState('')
  const { data } = useQuery(orpc.teams.listInvites.queryOptions({ input: { teamId } }))
  const refresh = () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: orpc.teams.listInvites.key() }),
      queryClient.invalidateQueries({ queryKey: orpc.teams.getManageable.key() }),
    ])
  const invite = useMutation({
    ...orpc.teams.invite.mutationOptions(),
    onSuccess: async (r) => {
      showToast(r.message, 'success')
      setEmails('')
      await refresh()
    },
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Failed to send the invites', 'error'),
  })
  const withdraw = useMutation({
    ...orpc.teams.withdrawInvite.mutationOptions(),
    onSuccess: async (r) => {
      showToast(r.message, 'success')
      await refresh()
    },
    onError: (err: unknown) =>
      showToast(err instanceof Error ? err.message : 'Failed to withdraw the invite', 'error'),
  })
  const invites = data?.invites ?? []

  return (
    <section aria-labelledby="team-invites" className={`${SECTION_CARD} mb-4`}>
      <H2 id="team-invites">Invite by email</H2>
      <P className="text-text-light text-sm">
        Paste up to {TEAM_INVITE_MAX} addresses. Someone new gets an email to sign up, and joins as
        soon as they confirm their address, with no wait for approval. Anyone already on Action Hub
        is asked to join, and joins when they accept. Invites last {TEAM_INVITE_DAYS} days.
      </P>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          invite.mutate({
            teamId,
            emails,
            projectId: projectId ? Number(projectId) : null,
          })
        }}
      >
        <div className="mb-4">
          <FormLabel htmlFor="team-invite-emails">Email addresses</FormLabel>
          <Textarea
            id="team-invite-emails"
            rows={3}
            value={emails}
            onChange={(e) => setEmails(e.target.value)}
            placeholder="alex@example.com, sam@example.org"
            className="w-full"
          />
        </div>
        {projects.length > 0 && (
          <div className="mb-4">
            <FilterDropdown
              id="team-invite-project"
              label="Also add them to a project (optional)"
              ariaLabel="Project to add them to"
              value={projectId}
              options={[
                { value: '', label: 'No project' },
                ...projects.map((p) => ({ value: String(p.id), label: p.title })),
              ]}
              onChange={setProjectId}
            />
          </div>
        )}
        <Button type="submit" disabled={!emails.trim() || invite.isPending}>
          {invite.isPending ? 'Inviting…' : 'Invite'}
        </Button>
      </form>

      {invites.length > 0 && (
        <>
          <H2 className="text-base mt-6">Waiting to join</H2>
          <ul className="list-none p-0 m-0 space-y-2">
            {invites.map((i) => (
              <li key={i.id} className="flex items-center justify-between gap-3 flex-wrap">
                <div>
                  <P className="m-0 font-medium">{i.email}</P>
                  <P className="m-0 text-xs text-text-light">
                    {i.project ? `${i.project.title} · ` : ''}by {i.invitedBy.name} · until{' '}
                    {formatDate(i.expiresAt)}
                  </P>
                </div>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={withdraw.isPending}
                  onClick={() => withdraw.mutate({ id: i.id })}
                >
                  Withdraw
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  )
}
