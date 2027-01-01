import { onlineManager } from '@tanstack/react-query'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Volunteer } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { chapterFor, createAdmin, createChapterLead } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { answerNextFetch, failNextFetch, holdNextFetch } from '@/test/rpc-fetch'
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
      version: 2,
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
    await upload({ version: 2, opportunities: again })
    expect(await section('No change (2)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nothing to import' })).toBeDisabled()

    await upload({
      version: 2,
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

  describe('when no answer comes', () => {
    afterEach(() => {
      vi.restoreAllMocks()
      onlineManager.setOnline(true)
    })
    /** Takes over the time limits requests are given, to run one out on demand. */
    const limits = () => {
      const timers: { ms: number; runOut: () => void }[] = []
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
        const controller = new AbortController()
        const runOut = () => controller.abort(new DOMException('Timed out', 'TimeoutError'))
        timers.push({ ms, runOut })
        return controller.signal
      })
      return timers
    }

    it('stops checking after a while, and lets the file be chosen again', async () => {
      const timers = limits()
      await renderApp(<ImportOpportunitiesPage />, { as: admin })
      holdNextFetch('admin/opportunities/previewImport')
      await upload({ version: 2, opportunities: [entry('slow')] })
      expect(await screen.findByText('Checking the file…')).toBeInTheDocument()
      await waitFor(() => expect(timers).toHaveLength(1))
      expect(timers[0].ms).toBe(120_000)
      timers[0].runOut()
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /no answer.*Nothing was imported.*Reload this page.*split it/,
      )
      expect(screen.queryByText('Checking the file…')).not.toBeInTheDocument()

      await upload({ version: 2, opportunities: [entry('slow')] })
      expect(await section('Will be added (1)')).toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    })

    it('says an import may have gone through, and asks for a fresh check', async () => {
      const timers = limits()
      await renderApp(<ImportOpportunitiesPage />, { as: admin })
      await upload({ version: 2, opportunities: [entry('unheard')] })
      await section('Will be added (1)')
      holdNextFetch('admin/opportunities/runImport')
      await userEvent.click(screen.getByRole('button', { name: 'Import 1' }))
      await waitFor(() => expect(timers).toHaveLength(2))
      expect(timers[1].ms).toBe(120_000)
      await waitFor(async () =>
        expect(await prisma.opportunity.count({ where: { externalRef: 'unheard' } })).toBe(1),
      )
      timers[1].runOut()
      expect(await screen.findByRole('alert')).toHaveTextContent(
        /may have been imported.*may still be going.*Wait a few minutes.*choose the same file again/,
      )
      expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument()

      await upload({ version: 2, opportunities: [entry('unheard')] })
      expect(await section('No change (1)')).toBeInTheDocument()
    })

    it('says the same when the connection drops or a proxy gives up during an import', async () => {
      await renderApp(<ImportOpportunitiesPage />, { as: admin })
      const giveUp = [
        () => failNextFetch('admin/opportunities/runImport'),
        () =>
          answerNextFetch(
            'admin/opportunities/runImport',
            new Response('<html>A timeout occurred</html>', {
              status: 524,
              headers: { 'content-type': 'text/html' },
            }),
          ),
      ]
      for (const [i, fail] of giveUp.entries()) {
        await upload({ version: 2, opportunities: [entry(`cut off ${i}`)] })
        await section('Will be added (1)')
        fail()
        await userEvent.click(screen.getByRole('button', { name: 'Import 1' }))
        expect(await screen.findByRole('alert')).toHaveTextContent(/may have been imported/)
        expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument()
      }
    })

    it('fails at once with no connection, and says so', async () => {
      await renderApp(<ImportOpportunitiesPage />, { as: admin })
      await screen.findByLabelText('Export file (JSON)')
      onlineManager.setOnline(false)
      failNextFetch('admin/opportunities/previewImport')
      await upload({ version: 2, opportunities: [entry('offline')] })
      expect(await screen.findByRole('alert')).toHaveTextContent(/Nothing was imported/)
      expect(screen.queryByText('Checking the file…')).not.toBeInTheDocument()
    })
  })

  it('is not for chapters', async () => {
    const lead = await createChapterLead(await chapterFor('France'))
    await renderApp(<ImportOpportunitiesPage />, { as: lead })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=opportunities'),
    )
  })
})
