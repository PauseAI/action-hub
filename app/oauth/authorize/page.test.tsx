import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LoginPage from '@/app/login/page'
import { CLAUDE_CALLBACK, CLAUDE_CLIENT_ID } from '@/lib/claude-connections'
import { leaveTo, setLeaveTo } from '@/lib/leave-to'
import { prisma } from '@/lib/prisma'
import { createOrganiser, createVolunteer, TEST_PASSWORD } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import AuthorizePage from './page'

const query = new URLSearchParams({
  client_id: CLAUDE_CLIENT_ID,
  redirect_uri: CLAUDE_CALLBACK,
  response_type: 'code',
  code_challenge: 'a'.repeat(43),
  code_challenge_method: 'S256',
  state: 'claude-state',
})
const url = `/oauth/authorize?${query}`

const left = vi.fn()
let previous: (url: string) => void
beforeEach(() => {
  previous = setLeaveTo(left)
  left.mockClear()
})
afterEach(() => void setLeaveTo(previous))

describe('allowing Claude in', () => {
  it('says what it will do and as whom, and sends the person back once they allow it', async () => {
    const organiser = await createOrganiser(undefined, { name: 'Olive Organiser' })
    await renderApp(<AuthorizePage />, { as: organiser, url })
    expect(await screen.findByText('Olive Organiser')).toBeInTheDocument()
    expect(
      screen.getByText('List and read opportunities, and what to look for in each country'),
    ).toBeInTheDocument()
    expect(screen.getByText('claude.ai')).toBeInTheDocument()

    failNextFetch('claude/approve')
    await userEvent.click(screen.getByRole('button', { name: 'Allow' }))
    await screen.findByRole('alert')
    expect(left).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Allow' }))
    await waitFor(() => expect(left).toHaveBeenCalledTimes(1))
    const back = new URL(left.mock.calls[0][0])
    expect(back.origin + back.pathname).toBe(CLAUDE_CALLBACK)
    expect(back.searchParams.get('state')).toBe('claude-state')
    expect(back.searchParams.get('code')).toBeTruthy()
    expect(await prisma.claudeConnection.count({ where: { volunteerId: organiser.id } })).toBe(1)
  })

  it('sends them back with nothing when they do not', async () => {
    const organiser = await createOrganiser()
    await renderApp(<AuthorizePage />, { as: organiser, url })
    await userEvent.click(await screen.findByRole('button', { name: "Don't allow" }))
    await waitFor(() =>
      expect(left).toHaveBeenCalledWith(
        `${CLAUDE_CALLBACK}?error=access_denied&state=claude-state`,
      ),
    )
    expect(await prisma.claudeConnection.count({ where: { volunteerId: organiser.id } })).toBe(0)
  })

  it('tells someone who does not run Opportunities whom to ask', async () => {
    await renderApp(<AuthorizePage />, { as: await createVolunteer(), url })
    expect(await screen.findByText(/Ask a global admin/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Allow' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to Claude' }))
    await waitFor(() => expect(left).toHaveBeenCalledTimes(1))
  })

  it('refuses any other app, without a way on', async () => {
    const other = new URLSearchParams(query)
    other.set('client_id', 'https://evil.example')
    await renderApp(<AuthorizePage />, {
      as: await createOrganiser(),
      url: `/oauth/authorize?${other}`,
    })
    expect(await screen.findByText(/Only Claude can connect/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('signing in on the way', () => {
  it('goes to sign in first, and comes back', async () => {
    const page = await renderApp(<AuthorizePage />, { url })
    const login = `/login?${new URLSearchParams({ next: url })}`
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(login))
    page.unmount()

    const organiser = await createOrganiser()
    await renderApp(<LoginPage />, { url: login })
    await userEvent.type(await screen.findByLabelText(/Email/), organiser.email!)
    await userEvent.type(screen.getByLabelText(/Password/), TEST_PASSWORD)
    await userEvent.click(screen.getByRole('button', { name: 'Login' }))
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(url))
  })

  it('goes nowhere else that a link names', async () => {
    for (const next of ['https://evil.example', '//evil.example', '/admin', '/oauth/authorize']) {
      navigation.reset()
      const { unmount } = await renderApp(<LoginPage />, {
        as: await createVolunteer(),
        url: `/login?${new URLSearchParams({ next })}`,
      })
      await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/dashboard'))
      unmount()
    }
  })
})

it('leaves by the browser’s own address', () => {
  setLeaveTo(previous)
  leaveTo('#gone')
  expect(window.location.hash).toBe('#gone')
})
