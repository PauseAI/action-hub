import { useState } from 'react'
import { onlineManager } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  OPPORTUNITIES_OPEN_TO_CHAPTERS,
  setOpportunitiesOpenToChapters,
} from '@/lib/opportunities-launch'
import { orpc } from '@/lib/orpc'
import { prisma } from '@/lib/prisma'
import { queryClient } from '@/lib/query-client'
import { chapterFor, createChapterLead, createMember, createOrganiser } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch, requestsTo } from '@/test/rpc-fetch'
import OpportunitiesPage from '../page'
import CountryProfilesPage from './page'

beforeEach(async () => {
  setOpportunitiesOpenToChapters(true)
  await prisma.countryProfile.deleteMany()
})
afterEach(() => onlineManager.setOnline(true))
afterEach(() => setOpportunitiesOpenToChapters(OPPORTUNITIES_OPEN_TO_CHAPTERS))

const region = (name: string) => screen.findByRole('region', { name })

describe('country profiles', () => {
  it('adds a country, fills it in, and removes it', async () => {
    await renderApp(<CountryProfilesPage />, { as: await createOrganiser() })
    expect(await screen.findByText('No countries yet')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add a country' }))
    await userEvent.type(screen.getByRole('searchbox'), 'Irel')
    await userEvent.click(await screen.findByRole('option', { name: 'Ireland' }))
    const adding = await region('Ireland')
    await userEvent.type(within(adding).getByLabelText('Languages to search in'), 'English, Irish')
    await userEvent.type(within(adding).getByLabelText('Key targets'), 'The digital ministry')
    await userEvent.click(within(adding).getByText(/^Ways in/, { selector: 'summary' }))
    await userEvent.click(within(adding).getByLabelText('National parliament'))
    await userEvent.click(within(adding).getByRole('button', { name: 'Save' }))
    await screen.findByText('Ireland saved')

    await waitFor(async () =>
      expect(await region('Ireland')).toHaveTextContent('The digital ministry'),
    )
    expect(await region('Ireland')).toHaveTextContent('National parliament')
    expect(await region('Ireland')).toHaveTextContent('What to skipNot filled in')
    // A country that has one is not offered again.
    await userEvent.click(screen.getByRole('button', { name: 'Add a country' }))
    await userEvent.type(screen.getByRole('searchbox'), 'Ireland')
    expect(screen.queryByRole('option', { name: 'Ireland' })).not.toBeInTheDocument()
    await userEvent.keyboard('{Escape}')

    await userEvent.click(screen.getByRole('button', { name: 'Remove Ireland' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    failNextFetch('countryProfiles/remove')
    await userEvent.click(screen.getByRole('button', { name: 'Remove Ireland' }))
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    )
    expect(await screen.findByRole('alert')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Ireland' }))
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    )
    expect(await screen.findByText('No countries yet')).toBeInTheDocument()
  })

  it("lets a lead change their own country's, keeping what they typed if it fails", async () => {
    const ireland = await chapterFor('Ireland')
    await prisma.countryProfile.createMany({
      data: [{ countryCode: ireland.country, skip: 'Council meetings' }, { countryCode: 'Peru' }],
      skipDuplicates: true,
    })
    await renderApp(<CountryProfilesPage />, { as: await createChapterLead(ireland) })
    const mine = await region('Ireland')
    expect(screen.queryByRole('region', { name: 'Peru' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Add a country' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Remove Ireland' })).not.toBeInTheDocument()
    await userEvent.click(within(mine).getByRole('button', { name: 'Edit Ireland' }))
    await userEvent.type(within(mine).getByLabelText('Priorities'), 'The draft bill')
    failNextFetch('countryProfiles/save')
    await userEvent.click(within(mine).getByRole('button', { name: 'Save' }))
    await screen.findByRole('alert')
    expect(within(mine).getByLabelText('Priorities')).toHaveValue('The draft bill')
    await userEvent.click(within(mine).getByRole('button', { name: 'Save' }))
    await screen.findByText('Ireland saved')
    expect(await within(mine).findByText('The draft bill')).toBeInTheDocument()
    await userEvent.click(within(mine).getByRole('button', { name: 'Edit Ireland' }))
    await userEvent.type(within(mine).getByLabelText('Priorities'), ' and more')
    await userEvent.click(within(mine).getByRole('button', { name: 'Cancel' }))
    expect(within(mine).queryByLabelText('Priorities')).not.toBeInTheDocument()
    expect(requestsTo('countryProfiles/save')).toHaveLength(2)
  })

  it('keeps what someone is typing when the country is removed meanwhile', async () => {
    await prisma.countryProfile.createMany({
      data: [{ countryCode: (await chapterFor('Ireland')).country }, { countryCode: 'France' }],
    })
    await renderApp(<CountryProfilesPage />, { as: await createOrganiser() })
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Ireland' }))
    await userEvent.type(screen.getByLabelText('Priorities'), 'Several paragraphs')
    // One form at a time, so that opening another cannot lose this one.
    expect(screen.getByRole('button', { name: 'Edit France' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Add a country' })).not.toBeInTheDocument()
    await prisma.countryProfile.deleteMany()
    await queryClient.invalidateQueries({ queryKey: orpc.countryProfiles.key() })
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'France' })).not.toBeInTheDocument(),
    )
    expect(screen.getByLabelText('Priorities')).toHaveValue('Several paragraphs')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText(/has been removed/)).toBeInTheDocument()
    expect(screen.getByLabelText('Priorities')).toHaveValue('Several paragraphs')
  })

  it('waits when there is no connection', async () => {
    // Opened from a page already loaded, as a link in the app does.
    function Site() {
      const [open, setOpen] = useState(false)
      if (open) return <CountryProfilesPage />
      return (
        <>
          <button onClick={() => setOpen(true)}>Go</button>
          <OpportunitiesPage />
        </>
      )
    }
    await renderApp(<Site />, { as: await createOrganiser() })
    await screen.findByRole('heading', { name: 'Opportunities' })
    onlineManager.setOnline(false)
    await userEvent.click(screen.getByRole('button', { name: 'Go' }))
    expect(await screen.findByRole('status')).toBeInTheDocument()
    onlineManager.setOnline(true)
    expect(await screen.findByText('No countries yet')).toBeInTheDocument()
  })

  it('tells a lead whose country is not tracked, says when it cannot load, and turns others away', async () => {
    const spain = await chapterFor('Spain')
    const lead = await createChapterLead(spain)
    failNextFetch('countryProfiles/list')
    const page = await renderApp(<CountryProfilesPage />, { as: lead })
    expect(await screen.findByText(/Could not load/i)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByText(/Ask PauseAI Global to add your country/)).toBeInTheDocument()
    page.unmount()
    await renderApp(<CountryProfilesPage />, { as: await createMember(spain) })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=no-access'),
    )
  })
})
