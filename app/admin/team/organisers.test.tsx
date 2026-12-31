import { expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import { createAdmin, createVolunteer } from '@/test/factories'
import { renderApp } from '@/test/render'
import AdminTeamPage from './page'

it('lets a global admin appoint an organiser and remove them', async () => {
  const person = await createVolunteer({ name: 'Olive Organiser' })
  const gone = await createVolunteer({ name: 'Too Late' })
  await renderApp(<AdminTeamPage />, { as: await createAdmin({ name: 'Ada Admin' }) })
  const section = await screen.findByRole('region', { name: 'Global community organisers' })
  const appoint = async (name: string) => {
    await userEvent.click(within(section).getByLabelText('Volunteer to make an organiser'))
    await userEvent.type(
      await within(section).findByRole('searchbox', { name: 'Volunteer to make an organiser' }),
      name,
    )
    await userEvent.click(await screen.findByRole('option', { name: new RegExp(name) }))
    return within(section).getByRole('button', { name: 'Appoint organiser' })
  }

  await userEvent.click(await appoint('Olive Organiser'))
  const remove = await within(section).findByRole('button', {
    name: 'Remove Olive Organiser as an organiser',
  })
  const row = remove.closest('li')!
  expect(row).toHaveTextContent(/Appointed .* by Ada Admin/)
  await userEvent.click(remove)
  await waitFor(() => expect(row).not.toBeInTheDocument())
  expect(await prisma.globalRole.count({ where: { volunteerId: person.id } })).toBe(0)

  const button = await appoint('Too Late')
  await prisma.volunteer.update({ where: { id: gone.id }, data: { suspendedAt: new Date() } })
  await userEvent.click(button)
  await screen.findByText('Only an approved, confirmed volunteer can be an organiser')
})
