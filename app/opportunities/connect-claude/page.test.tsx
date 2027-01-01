import { describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import { queryClient, shouldRetry } from '@/lib/query-client'
import { chapterFor, createChapterLead, createOrganiser, nextSeq } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import { formatDate } from '@/lib/format-date'
import OpportunitiesPage from '../page'
import ConnectClaudePage from './page'

const connection = (
  volunteerId: number,
  lastUsedAt: Date | null,
  refreshExpiresAt = new Date(Date.now() + 60_000),
  approvedUntil = new Date(Date.now() + 300 * 24 * 60 * 60_000),
) =>
  prisma.claudeConnection.create({
    data: {
      volunteerId,
      scopes: ['opportunities:read'],
      codeHash: `code-${nextSeq()}`,
      codeExpiresAt: new Date(),
      codeChallenge: 'challenge',
      familyHash: `family-${nextSeq()}`,
      lastUsedAt,
      refreshExpiresAt,
      approvedUntil,
    },
  })

describe('Connect Claude', () => {
  it('gives the address and the steps', async () => {
    vi.stubEnv('APP_URL', 'https://hub.example.org')
    await renderApp(<ConnectClaudePage />, { as: await createOrganiser() })
    expect(await screen.findByText('https://hub.example.org/api/mcp')).toBeInTheDocument()
    expect(screen.getByText(/Not connected yet/)).toBeInTheDocument()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, { clipboard: { writeText } })
    await userEvent.click(screen.getByRole('button', { name: 'Copy' }))
    expect(writeText).toHaveBeenCalledWith('https://hub.example.org/api/mcp')
    await screen.findByText('Address copied')
    vi.unstubAllEnvs()
  })

  it('says when each connection was last used, and ends it', async () => {
    const organiser = await createOrganiser()
    await connection(organiser.id, null)
    await connection(organiser.id, new Date())
    // Run out, so Claude can no longer use it.
    await connection(organiser.id, new Date(0), new Date(Date.now() - 1000))
    await renderApp(<ConnectClaudePage />, { as: organiser })
    expect(await screen.findByText('Last connected just now')).toBeInTheDocument()
    expect(screen.getByText('Connected, not used yet')).toBeInTheDocument()

    const buttons = screen.getAllByRole('button', { name: 'Disconnect' })
    expect(buttons).toHaveLength(2)
    const [first] = buttons
    failNextFetch('claude/disconnect')
    await userEvent.click(first)
    await screen.findByRole('alert')
    await userEvent.click(screen.getAllByRole('button', { name: 'Disconnect' })[0])
    await screen.findByText('Claude is disconnected')
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Disconnect' })).toHaveLength(1),
    )
  })

  it('warns on the list when one is about to end, and keeps it for another year', async () => {
    const organiser = await createOrganiser()
    const soon = (days: number) =>
      connection(organiser.id, new Date(), undefined, new Date(Date.now() + days * 864e5))
    await soon(20)
    const first = await soon(10)
    await connection(organiser.id, null)
    const list = await renderApp(<OpportunitiesPage />, { as: organiser })
    const notice = await screen.findByText(/One of your Claude connections/)
    expect(notice).toHaveTextContent(formatDate(first.approvedUntil))
    expect(notice).toHaveTextContent(/You have another connection, allowed on .* last used on/)
    expect(notice).toHaveTextContent('If your scheduled tasks use this one, keep it')
    list.unmount()

    await renderApp(<ConnectClaudePage />, { as: organiser })
    const keep = () => screen.findAllByRole('button', { name: 'Keep for another year' })
    expect(await keep()).toHaveLength(2)
    await userEvent.click((await keep())[0])
    await screen.findByText('Claude stays connected for another year')
    await waitFor(async () => expect(await keep()).toHaveLength(1))
  })

  it('warns someone with one connection that their scheduled tasks will stop', async () => {
    const organiser = await createOrganiser()
    await connection(organiser.id, null, undefined, new Date(Date.now() + 5 * 864e5))
    await renderApp(<OpportunitiesPage />, { as: organiser })
    expect(
      await screen.findByText(/Claude will be disconnected from Action Hub/),
    ).toHaveTextContent('its scheduled tasks will stop working')
  })

  it('says when it cannot tell', async () => {
    queryClient.setDefaultOptions({ queries: { retry: false } })
    failNextFetch('claude/connections')
    await renderApp(<ConnectClaudePage />, { as: await createOrganiser() })
    expect(await screen.findByText(/Could not load your connections/)).toBeInTheDocument()
    queryClient.setDefaultOptions({ queries: { retry: shouldRetry } })
  })

  it('is for those who run Opportunities', async () => {
    await renderApp(<ConnectClaudePage />, {
      as: await createChapterLead(await chapterFor('Ireland')),
    })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=opportunities'),
    )
  })
})
