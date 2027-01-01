import { beforeEach, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapterLead,
  createMember,
  createOpportunity,
  createOrganiser,
} from '@/test/factories'
import { globalAdminEmail } from '@/test/admin-emails'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import { clientAs } from '@/test/rpc'
import { createApiToken } from '@/lib/api-tokens'
import OpportunityHealthPage from './page'

const inDays = (days: number) => new Date(Date.now() + days * 864e5)
const naming = (...codes: string[]) => ({
  allChapters: false,
  countries: { create: codes.map((countryCode) => ({ countryCode })) },
})

beforeEach(async () => {
  await prisma.opportunity.deleteMany()
  await prisma.apiToken.deleteMany()
})

describe('the health page', () => {
  it('counts what needs work, each leading to the list it counts', async () => {
    const ireland = await chapterFor('Ireland')
    await chapterFor('France')
    await chapterFor('Spain')
    const make = (o: object) => createOpportunity(o as Parameters<typeof createOpportunity>[0])
    await make({ title: 'Urgent', actionDeadline: inDays(5), ...naming(ireland.country) })
    await make({ title: 'Undated', importance: 'HIGH' })
    await make({ title: 'Waiting', confirmedAt: null, ...naming('Spain') })
    await make({ title: 'Waited too long', confirmedAt: null, actionDeadline: inDays(-2) })
    await make({ title: 'Over', actionDeadline: inDays(-5), ...naming('Spain') })
    await renderApp(<OpportunityHealthPage />, { as: await createOrganiser() })

    const expected = {
      'Urgent, with no guide: 1': '/opportunities?urgency=urgent&guide=needs',
      'High importance, with no date: 1': '/opportunities?importance=HIGH&when=none',
      'Urgent, with nobody on it: 1': '/opportunities?urgency=urgent&who=nobody',
      'Suggestions to check: 2': '/opportunities',
    }
    for (const [name, href] of Object.entries(expected)) {
      expect(await screen.findByRole('link', { name })).toHaveAttribute('href', href)
    }
    // One that has finished, waits to be confirmed or is for everyone is not a chapter's own.
    const idle = screen.getByRole('list', { name: 'Chapters with nothing of their own' })
    const names = within(idle)
      .getAllByRole('listitem')
      .map((li) => li.textContent)
    expect(names).toEqual(expect.arrayContaining(['France', 'Spain']))
    expect(names).not.toContain('Ireland')
  })

  it('leads to the whole list for someone who also runs a chapter', async () => {
    const both = await createChapterLead(await chapterFor('Kenya'), {
      isAdmin: true,
      email: globalAdminEmail(411),
    })
    await renderApp(<OpportunityHealthPage />, { as: both })
    expect(await screen.findByRole('link', { name: 'Urgent, with no guide: 0' })).toHaveAttribute(
      'href',
      '/opportunities?urgency=urgent&guide=needs&as=global',
    )
  })

  it('says when each scan last connected, and when there is none', async () => {
    const admin = await createAdmin({ name: 'Ada Admin' })
    const page = await renderApp(<OpportunityHealthPage />, { as: admin })
    expect(
      await screen.findByText(/No Claude or API token can add opportunities/),
    ).toBeInTheDocument()
    page.unmount()

    const write = ['opportunities:write' as const]
    const token = (name: string, expiresAt: Date | null, scopes: 'opportunities:write'[] = write) =>
      createApiToken(admin.id, { name, expiresAt, scopes })
    await token('Weekly scan', null)
    await token('Ran out', inDays(-1))
    await token('Reads only', null, [])
    await prisma.claudeConnection.create({
      data: {
        volunteerId: admin.id,
        scopes: write,
        codeHash: 'code',
        codeExpiresAt: inDays(0),
        codeChallenge: 'challenge',
        familyHash: 'family',
        refreshExpiresAt: inDays(80),
        approvedUntil: inDays(300),
        lastUsedAt: new Date(),
      },
    })
    // Those whose owner may no longer add opportunities would be refused, so are not scans.
    const [member, suspended] = [
      await createMember(await chapterFor('Ireland')),
      await createOrganiser(undefined, { suspendedAt: new Date() }),
    ]
    for (const { id } of [member, suspended]) {
      await createApiToken(id, { name: 'Left over', expiresAt: null, scopes: write })
    }
    const { scans } = await clientAs(admin).opportunities.health()
    expect(scans.map((s) => s.name)).toEqual(["Ada Admin's Claude", 'An API token of Ada Admin'])
  })

  it('shows scans on the page, tries again, and turns others away', async () => {
    const admin = await createAdmin({ name: 'Grace Admin' })
    await createApiToken(admin.id, {
      name: 'Nightly',
      expiresAt: null,
      scopes: ['opportunities:write'],
    })
    failNextFetch('opportunities/health')
    const page = await renderApp(<OpportunityHealthPage />, { as: admin })
    await userEvent.click(await screen.findByRole('button', { name: /try again/i }))
    const scans = await screen.findByRole('list', { name: 'Scans' })
    expect(scans).toHaveTextContent('An API token of Grace AdminNot connected yet')
    page.unmount()
    await renderApp(<OpportunityHealthPage />, {
      as: await createMember(await chapterFor('Italy')),
    })
    await waitFor(() => expect(navigation.replace).toHaveBeenCalled())
  })
})
