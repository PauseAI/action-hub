import { beforeAll, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Volunteer } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { chapterFor, createAdmin, createChapterLead } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import ImportOpportunitiesPage from './page'

let admin: Volunteer
beforeAll(async () => {
  await chapterFor('Ireland')
  admin = await createAdmin()
})

const entry = (externalRef: string, overrides: object = {}) => ({
  externalRef,
  title: `Entry ${externalRef}`,
  summary: 'Made up',
  type: 'Election',
  importance: 'low',
  level: 'country',
  allChapters: false,
  countries: ['Ireland'],
  source: 'person',
  ...overrides,
})

const upload = async (contents: unknown) => {
  const text = typeof contents === 'string' ? contents : JSON.stringify(contents)
  await userEvent.upload(
    await screen.findByLabelText('Export file (JSON)'),
    new File([text], 'export.json', { type: 'application/json' }),
  )
}
const section = (title: string) => screen.findByRole('region', { name: title })

describe('importing opportunities', () => {
  it('shows what a file would do, then does it', async () => {
    await renderApp(<ImportOpportunitiesPage />, { as: admin })
    await upload({
      version: 1,
      opportunities: [
        entry('1', { answers: [{ chapter: 'Ireland', status: 'doing' }] }),
        entry('2', { unassignedStatus: 'In progress' }),
        entry('3', { countries: ['Atlantis'] }),
        {},
      ],
    })
    expect(await section('Will be added (2)')).toHaveTextContent('Answers from: Ireland')
    const problems = await section('Cannot be imported (2)')
    expect(problems).toHaveTextContent('Not a country in the list: Atlantis')
    expect(problems).toHaveTextContent('An entry with no reference or title')
    expect(await section('Statuses that name no chapter (1)')).toHaveTextContent('In progress')
    expect(await prisma.opportunity.count()).toBe(0)

    await userEvent.click(screen.getByRole('button', { name: 'Import 2' }))
    expect(await section('Added (2)')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument()
    expect(await prisma.opportunity.count()).toBe(2)
  })

  it('says what differs in an update, and when there is nothing to import', async () => {
    await renderApp(<ImportOpportunitiesPage />, { as: admin })
    const again = [entry('1'), entry('2')]
    await upload({ version: 1, opportunities: again })
    expect(await section('No change (2)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nothing to import' })).toBeDisabled()

    await upload({
      version: 1,
      opportunities: [entry('1', { title: 'Renamed', actionDeadline: '2030-01-01' })],
    })
    const updated = await section('Will be updated (1)')
    // Emptied, as a browser says nothing when the file already chosen is chosen again.
    expect(screen.getByLabelText<HTMLInputElement>('Export file (JSON)').value).toBe('')
    expect(screen.getByText('Chosen: export.json')).toBeInTheDocument()
    expect(within(updated).getByText('Differs in: Title, Act by')).toBeInTheDocument()
  })

  it('refuses a file it cannot read or that is too big', async () => {
    await renderApp(<ImportOpportunitiesPage />, { as: admin })
    await upload('not json')
    expect(await screen.findByText('That file is not JSON')).toBeInTheDocument()
    await upload(' '.repeat(2_000_001))
    expect(await screen.findByText(/That file is over 2 MB/)).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'What this would do' })).not.toBeInTheDocument()
    // As closing the file picker without choosing does in some browsers.
    fireEvent.change(screen.getByLabelText('Export file (JSON)'), { target: { files: [] } })
  })

  it('is for global admins only', async () => {
    const lead = await createChapterLead(await chapterFor('France'))
    await renderApp(<ImportOpportunitiesPage />, { as: lead })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=global-admin-only'),
    )
  })
})
