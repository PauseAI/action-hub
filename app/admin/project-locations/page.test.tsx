import { describe, it, expect } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createChapter,
  createChapterLead,
  createLocalGroup,
  createProject,
} from '@/test/factories'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import ProjectLocationsPage from './page'

const row = (id: number) => prisma.workItem.findUniqueOrThrow({ where: { id } })
const unset = { status: 'ready' as const, reach: 'COUNTRY_WIDE' as const }

async function choose(title: string, option: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Where ${title} happens` }))
  await userEvent.click(await screen.findByRole('option', { name: option }))
}

describe('Where does this happen?', () => {
  it("lets a chapter lead mark each of their chapter's projects and their templates", async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const group = await createLocalGroup({
      country: chapter.country,
      nationalChapterId: chapter.id,
    })
    const at = { ...unset, nationalChapterId: chapter.id }
    const online = await createProject({ ...at, title: 'Writing' })
    const anywhere = await createProject({ ...at, title: 'Day of action' })
    const local = await createProject({ ...at, title: 'Stall' })
    const town = await createProject({ ...at, title: 'Leafleting' })
    const template = await prisma.template.create({
      data: { title: 'Rally kit', createdById: lead.id, structure: '{"sourceType":"PROJECT"}' },
    })
    await renderApp(<ProjectLocationsPage />, { as: lead, url: '/admin/project-locations' })
    await screen.findByRole('heading', { name: 'Where does this happen?' })

    await choose('Writing', 'Online')
    await waitFor(async () => expect((await row(online.id)).reach).toBe('REMOTE'))
    await choose('Day of action', 'In person, anywhere in the country')
    await waitFor(async () => expect((await row(anywhere.id)).reach).toBe('NATIONWIDE'))
    await choose('Stall', `In person, ${group.name}`)
    await waitFor(async () =>
      expect(await row(local.id)).toMatchObject({ reach: 'LOCAL', localGroupId: group.id }),
    )
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Stall' })).toBeNull())

    await choose('Leafleting', 'In person, in a town or city…')
    const townInput = screen.getByLabelText('Town or city for Leafleting')
    const save = within(townInput.closest('form')!).getByRole('button', { name: 'Save' })
    expect(save).toBeDisabled()
    await userEvent.type(townInput, 'York')
    failNextFetch('projects/update')
    await userEvent.click(save)
    await screen.findByText(/Failed to fetch|Failed to save/)
    // A town being typed stays, to try again.
    expect(townInput).toHaveValue('York')
    await userEvent.click(save)
    await waitFor(async () =>
      expect(await row(town.id)).toMatchObject({ reach: 'CITY', city: 'York' }),
    )

    await choose('Rally kit', 'In person')
    await waitFor(async () =>
      expect(
        JSON.parse(
          (await prisma.template.findUniqueOrThrow({ where: { id: template.id } })).structure,
        ).reach,
      ).toBe('NATIONWIDE'),
    )
    expect(
      await screen.findByText('Every project and template says where it happens.'),
    ).toBeInTheDocument()
  })

  it("names each project's chapter for a global admin, and reports a refused template", async () => {
    const admin = await createAdmin()
    await createProject({ ...unset, title: 'Pooled', nationalChapterId: null })
    await prisma.template.create({
      data: { title: 'Kit', createdById: admin.id, structure: '{"sourceType":"PROJECT"}' },
    })
    await renderApp(<ProjectLocationsPage />, { as: admin, url: '/admin/project-locations' })
    await screen.findByText(/Holding pool/)
    expect(screen.queryByRole('option', { name: /In person, Group/ })).toBeNull()
    failNextFetch('templates/update')
    await choose('Kit', 'Online')
    await screen.findByText(/Failed to fetch|Failed to save/)
    // A refused pick is undone, so it can be picked again.
    failNextFetch('projects/update')
    await choose('Pooled', 'Online')
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Where Pooled happens' })).toHaveTextContent(
        'Online or in person?',
      ),
    )
  })
})
