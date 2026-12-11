import { describe, it, expect } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createCoordinator,
  createProject,
  createTask,
  createTeam,
  createVolunteer,
  chapterFor,
  createMember,
} from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import AdminUnconfirmedEmailsPage from './page'

const card = async (name: string) =>
  (await screen.findByRole('link', { name })).closest('li') as HTMLElement

describe('unconfirmed emails', () => {
  it('counts and lists who has not confirmed, with what they are part of', async () => {
    const uk = await chapterFor('UK')
    const leader = await createMember(uk, {
      name: 'Team Leader Unconfirmed',
      email: 'team-leader-unconfirmed@example.com',
      emailConfirmed: false,
      lastActiveAt: new Date('2026-12-02T12:00:00Z'),
    })
    const team = await createTeam({ name: 'Leaflets Team' })
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: leader.id, role: 'leader' },
    })
    const coordinator = await createCoordinator(uk, {
      name: 'Coordinator Unconfirmed',
      emailConfirmed: false,
    })
    const project = await createProject({ title: 'Banner Drop', assigneeId: coordinator.id })
    const led = await createTask(project.id)
    await prisma.workItem.update({ where: { id: led.id }, data: { assigneeId: coordinator.id } })
    const helped = await createTask(project.id)
    await prisma.workItemInterest.create({
      data: {
        volunteerId: coordinator.id,
        workItemId: helped.id,
        interestType: 'want_to_help_task',
        status: 'accepted',
      },
    })
    await createVolunteer({
      name: 'Idle Unconfirmed',
      email: 'idle-unconfirmed@example.com',
      emailConfirmed: false,
    })
    await createVolunteer({ name: 'No Address Unconfirmed', email: null, emailConfirmed: false })
    await renderApp(<AdminUnconfirmedEmailsPage />, { as: await createAdmin() })

    expect(await screen.findByRole('status')).toHaveTextContent(
      /^\d+ accounts, \d+ of those listed part of open work, a team or a role\.$/,
    )
    const busy = await card('Team Leader Unconfirmed')
    expect(within(busy).getByRole('link', { name: 'Team Leader Unconfirmed' })).toHaveAttribute(
      'href',
      `/admin/volunteers/${leader.id}`,
    )
    expect(busy).toHaveTextContent(`team-leader-unconfirmed@example.com · ${uk.name}`)
    expect(busy).toHaveTextContent('Joined')
    expect(busy).toHaveTextContent('last active 2 December 2026')
    expect(busy).toHaveTextContent('Leaflets Team (leader)')

    expect(await card('Coordinator Unconfirmed')).toHaveTextContent(
      'Coordinator · leads 1 open task · helps on 1 open task · Owner of Banner Drop',
    )

    const idle = await card('Idle Unconfirmed')
    expect(idle).toHaveTextContent('idle-unconfirmed@example.com · Holding pool')
    expect(idle).toHaveTextContent('Not part of any open work, team or role.')
    expect(await card('No Address Unconfirmed')).toHaveTextContent('Holding pool')
  })

  it('says when everyone has confirmed', async () => {
    await prisma.volunteer.updateMany({ data: { emailConfirmed: true } })
    await renderApp(<AdminUnconfirmedEmailsPage />, { as: await createAdmin() })
    expect(await screen.findByText('Everyone has confirmed.')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('0 accounts, 0 of those listed')
  })

  it('says when the report cannot be loaded', async () => {
    const admin = await createAdmin()
    failNextFetch('admin/unconfirmedEmails/list')
    await renderApp(<AdminUnconfirmedEmailsPage />, { as: admin })
    expect(await screen.findByRole('alert')).toHaveTextContent('could not be loaded')
  })

  it('sends anyone but a global admin away', async () => {
    await renderApp(<AdminUnconfirmedEmailsPage />, { as: await createVolunteer() })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=global-admin-only'),
    )
  })
})
