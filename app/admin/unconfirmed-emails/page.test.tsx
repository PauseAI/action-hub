import { describe, it, expect } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createTeam,
  createVolunteer,
  chapterFor,
  createMember,
} from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { emails } from '@/test/fakes/email'
import { rateLimit } from '@/test/fakes/rate-limit'
import AdminUnconfirmedEmailsPage from './page'

const card = async (name: string) =>
  (await screen.findByRole('link', { name })).closest('li') as HTMLElement

describe('unconfirmed emails', () => {
  it('counts and lists who has not confirmed, with what they are part of, and resends the link', async () => {
    const uk = await chapterFor('UK')
    const leader = await createMember(uk, {
      name: 'Team Leader Unconfirmed',
      email: 'team-leader-unconfirmed@example.com',
      emailConfirmed: false,
      lastActiveAt: new Date('2026-12-02'),
    })
    const team = await createTeam({ name: 'Leaflets Team' })
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: leader.id, role: 'leader' },
    })
    await createVolunteer({
      name: 'Idle Unconfirmed',
      email: 'idle-unconfirmed@example.com',
      emailConfirmed: false,
    })
    await createVolunteer({ name: 'No Address Unconfirmed', email: null, emailConfirmed: false })
    await renderApp(<AdminUnconfirmedEmailsPage />, { as: await createAdmin() })

    expect(await screen.findByRole('status')).toHaveTextContent(
      /^\d+ accounts, \d+ of them part of open work, a team or a role\.$/,
    )
    const busy = await card('Team Leader Unconfirmed')
    expect(within(busy).getByRole('link', { name: 'Team Leader Unconfirmed' })).toHaveAttribute(
      'href',
      `/admin/volunteers/${leader.id}`,
    )
    expect(busy).toHaveTextContent(`team-leader-unconfirmed@example.com · ${uk.name}`)
    expect(busy).toHaveTextContent('last active 2 December 2026 · last signed in never')
    expect(busy).toHaveTextContent('Leaflets Team (leader)')

    const idle = await card('Idle Unconfirmed')
    expect(idle).toHaveTextContent('idle-unconfirmed@example.com · Holding pool')
    expect(idle).toHaveTextContent('Not part of any open work, team or role.')
    expect(within(await card('No Address Unconfirmed')).queryByRole('button')).toBeNull()

    await userEvent.click(within(idle).getByRole('button', { name: 'Resend confirmation email' }))
    expect(await within(idle).findByRole('button', { name: 'Sent' })).toBeDisabled()
    await waitFor(() => expect(emails.lastTo('idle-unconfirmed@example.com')).toBeDefined())

    rateLimit.denyNext(60_000)
    await userEvent.click(within(busy).getByRole('button', { name: 'Resend confirmation email' }))
    expect(await within(busy).findByRole('alert')).toHaveTextContent(/Rate limited/)
  })

  it('says when everyone has confirmed', async () => {
    await prisma.volunteer.updateMany({ data: { emailConfirmed: true } })
    await renderApp(<AdminUnconfirmedEmailsPage />, { as: await createAdmin() })
    expect(await screen.findByText('Everyone has confirmed.')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('0 accounts, 0 of them')
  })

  it('sends anyone but a global admin away', async () => {
    await renderApp(<AdminUnconfirmedEmailsPage />, { as: await createVolunteer() })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=global-admin-only'),
    )
  })
})
