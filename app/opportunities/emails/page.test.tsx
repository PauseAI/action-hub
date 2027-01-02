import { beforeEach, describe, expect, it, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PlatformSettingsPage from '@/app/admin/platform-settings/page'
import { orpc } from '@/lib/orpc'
import { prisma } from '@/lib/prisma'
import { queryClient } from '@/lib/query-client'
import {
  chapterFor,
  createAdmin,
  createMember,
  createOpportunity,
  createOrganiser,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { answerNextFetch, failNextFetch, requestsTo } from '@/test/rpc-fetch'
import OpportunityEmailsPage from './page'

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))
const inDialog = async (name: string) =>
  userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }))
const clipboard = (write: object) => Object.assign(navigator, { clipboard: write })

beforeEach(async () => {
  await prisma.opportunityEmail.deleteMany()
  await prisma.opportunity.deleteMany()
  await prisma.platformSettings.update({
    where: { id: 1 },
    data: { opportunityEmailTo: null, opportunityEmailReplyTo: null },
  })
})

describe('the weekly emails', () => {
  it("shows the leads' to edit, write again and copy, with no way to send it", async () => {
    await createOpportunity({ title: 'For everyone', importance: 'HIGH' })
    await renderApp(<OpportunityEmailsPage />, { as: await createOrganiser() })
    expect(await screen.findByRole('link', { name: 'For everyone' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Send/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Paste it into the mailing list/)).toBeInTheDocument()

    await click('Edit')
    await userEvent.clear(screen.getByLabelText('Subject'))
    await userEvent.type(screen.getByLabelText('Subject'), 'My subject')
    await userEvent.clear(screen.getByLabelText('Email'))
    await userEvent.type(screen.getByLabelText('Email'), 'My **words**')
    await userEvent.clear(screen.getByLabelText('For Discord'))
    await userEvent.type(screen.getByLabelText('For Discord'), 'Short words')
    failNextFetch('opportunityEmails/save')
    await click('Save')
    await screen.findByRole('alert')
    // Typed words outlast someone else's change arriving meanwhile.
    await queryClient.invalidateQueries({ queryKey: orpc.opportunityEmails.key() })
    expect(screen.getByLabelText('Email')).toHaveValue('My **words**')
    await click('Save')
    expect(await screen.findByText('My subject')).toBeInTheDocument()
    expect(screen.getByText('words').tagName).toBe('STRONG')

    const writeText = vi.fn().mockResolvedValue(undefined)
    const write = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal(
      'ClipboardItem',
      class {
        constructor(readonly data: Record<string, Blob>) {}
      },
    )
    clipboard({ writeText, write })
    await click('Copy for Discord')
    expect(writeText).toHaveBeenCalledWith('Short words')
    await click('Copy email')
    const [[[item]]] = write.mock.calls
    expect(await item.data['text/html'].text()).toContain('<strong>words</strong>')
    expect(await item.data['text/plain'].text()).toBe('My **words**')
    vi.unstubAllGlobals()
    clipboard({ writeText: vi.fn().mockRejectedValue(new Error('no')) })
    await click('Copy for Discord')
    expect(await screen.findByText(/Could not copy/)).toBeInTheDocument()

    // Looking at the other email keeps what is being typed in this one.
    await click('Edit')
    await userEvent.type(screen.getByLabelText('Email'), ' and more')
    await userEvent.click(screen.getByRole('tab', { name: 'PauseAI Global' }))
    await userEvent.click(screen.getByRole('tab', { name: "Chapters' leads" }))
    expect(screen.getByLabelText('Email')).toHaveValue('My **words** and more')
    await click('Cancel')
    await click('Write again')
    await inDialog('Cancel')
    await click('Write again')
    await inDialog('Write again')
    expect(await screen.findByRole('link', { name: 'For everyone' })).toBeInTheDocument()
  })

  it("sends Global's once its settings are filled in, after saying who gets it", async () => {
    const organiser = await createOrganiser(undefined, { name: 'Olu Organiser' })
    const page = await renderApp(<OpportunityEmailsPage />, { as: organiser })
    await userEvent.click(await screen.findByRole('tab', { name: 'PauseAI Global' }))
    expect(await screen.findByText(/A global admin needs to say who gets it/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Copy for Discord' })).not.toBeInTheDocument()
    page.unmount()

    queryClient.clear()
    const settings = await renderApp(<PlatformSettingsPage />, { as: await createAdmin() })
    const to = await screen.findByLabelText('Who gets it')
    await userEvent.type(to, 'a@example.org, b@example.org')
    await click('Save addresses')
    // The browser says so, and nothing is saved.
    expect(to).toBeInvalid()
    expect(requestsTo('admin/platformSettings/update')).toHaveLength(0)
    await userEvent.clear(to)
    await userEvent.type(to, 'group@example.org')
    await userEvent.type(screen.getByLabelText('Where replies go'), 'team@example.org')
    await click('Save addresses')
    await screen.findByText('Settings saved')
    settings.unmount()

    queryClient.clear()
    await renderApp(<OpportunityEmailsPage />, { as: organiser })
    await userEvent.click(await screen.findByRole('tab', { name: 'PauseAI Global' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled())
    await click('Send')
    expect(await screen.findByRole('dialog')).toHaveTextContent('It goes to group@example.org')
    await inDialog('Cancel')
    await click('Send')
    failNextFetch('opportunityEmails/send')
    await inDialog('Send')
    // It stays on the page, as a toast would be gone before someone had checked.
    const unclear = /It may have gone\. Check the group/
    expect(await screen.findByText(unclear)).toBeInTheDocument()
    // So does what a host says for a server that stopped, or one that failed after sending.
    for (const [i, [status, code]] of (
      [
        [502, 'BAD_GATEWAY'],
        [500, 'INTERNAL_SERVER_ERROR'],
      ] as const
    ).entries()) {
      const body = JSON.stringify({ json: { defined: false, code, status, message: code } })
      answerNextFetch(
        'opportunityEmails/send',
        new Response(body, { status, headers: { 'content-type': 'application/json' } }),
      )
      await click('Send')
      await inDialog('Send')
      await waitFor(() => expect(requestsTo('opportunityEmails/send')).toHaveLength(i + 2))
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(await screen.findByText(unclear)).toBeInTheDocument()
      expect(screen.queryByText(code)).not.toBeInTheDocument()
    }
    // A refusal is no send at all, and says why.
    const refused = vi
      .spyOn(emails, 'deliver')
      .mockResolvedValueOnce({ accepted: false, provider: 'ses', reason: 'hourly_cap' })
    await click('Send')
    await inDialog('Send')
    expect(await screen.findByText(/^Nothing was sent\./)).toBeInTheDocument()
    expect(screen.queryByText(unclear)).not.toBeInTheDocument()
    refused.mockRestore()
    await click('Send')
    await inDialog('Send')
    expect(await screen.findByText('Sent to group@example.org')).toBeInTheDocument()
    expect(await screen.findByText(/^Sent by Olu Organiser/)).toBeInTheDocument()
    for (const name of ['Edit', 'Write again', 'Send']) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
    expect(emails.sent).toHaveLength(1)
  })

  it('says when it was written on an earlier day', async () => {
    await renderApp(<OpportunityEmailsPage />, { as: await createOrganiser() })
    await screen.findByText('Opportunities this week')
    expect(screen.queryByText(/may have changed since/)).not.toBeInTheDocument()
    await prisma.opportunityEmail.updateMany({
      where: { kind: 'LEADS' },
      data: { updatedAt: new Date(Date.now() - 2 * 864e5) },
    })
    await queryClient.invalidateQueries({ queryKey: orpc.opportunityEmails.key() })
    expect(await screen.findByText(/may have changed since/)).toBeInTheDocument()
  })

  it("keeps another admin's change to the address someone did not touch", async () => {
    await renderApp(<PlatformSettingsPage />, { as: await createAdmin() })
    await userEvent.type(await screen.findByLabelText('Where replies go'), 'team@example.org')
    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { opportunityEmailTo: 'new@example.org' },
    })
    await click('Save addresses')
    await screen.findByText('Settings saved')
    expect(await prisma.platformSettings.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
      opportunityEmailTo: 'new@example.org',
      opportunityEmailReplyTo: 'team@example.org',
    })
    await waitFor(() => expect(screen.getByLabelText('Who gets it')).toHaveValue('new@example.org'))
  })

  it('tries again when it cannot load, and turns others away', async () => {
    failNextFetch('opportunityEmails/current')
    const page = await renderApp(<OpportunityEmailsPage />, { as: await createOrganiser() })
    await userEvent.click(await screen.findByRole('button', { name: /try again/i }))
    expect(await screen.findByText('Opportunities this week')).toBeInTheDocument()
    page.unmount()
    await renderApp(<OpportunityEmailsPage />, {
      as: await createMember(await chapterFor('Italy')),
    })
    await waitFor(() => expect(navigation.replace).toHaveBeenCalled())
  })
})
