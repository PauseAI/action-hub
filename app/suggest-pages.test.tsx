import { describe, it, expect, vi } from 'vitest'
import { screen, waitFor, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import {
  createVolunteer,
  createAdmin,
  createChapter,
  createMember,
  createProject,
  createTeam,
  createLocalGroup,
} from '@/test/factories'
import { renderApp } from '@/test/render'
import { navigation } from '@/test/next-navigation'
import SuggestPage from './suggest/page'
import SuggestTeamPage from './suggest-team/page'
import SuggestLocalGroupPage from './suggest-local-group/page'
import PrivacyPage from './privacy/page'
import TermsPage from './terms/page'

describe('/suggest', () => {
  it('sends first-time proposers to the form, and lists drafts otherwise', async () => {
    const me = await createVolunteer()
    await renderApp(<SuggestPage />, { as: me })
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/suggest/new'))
    cleanup()
    const draft = await createProject({
      status: 'draft',
      creatorId: me.id,
      isOrgProposed: false,
      title: 'Half done',
    })
    await renderApp(<SuggestPage />, { as: me })
    await screen.findByText('Half done')
    expect(screen.getByRole('link', { name: 'Manage' })).toHaveAttribute(
      'href',
      `/projects/${draft.id}/edit`,
    )
    expect(screen.getByRole('link', { name: 'Propose a project' })).toHaveAttribute(
      'href',
      '/suggest/new',
    )
    cleanup()

    // At the draft limit the page says so instead of offering a form that would refuse.
    await createProject({ status: 'draft', creatorId: me.id, isOrgProposed: false })
    await renderApp(<SuggestPage />, { as: me })
    await screen.findByText('You have 2 drafts. Finish or delete one first.')
    expect(screen.queryByRole('link', { name: 'Propose a project' })).toBeNull()
  })
})

describe('/suggest-team', () => {
  it('submits a suggestion and lists mine with status, merge target and notes', async () => {
    const me = await createVolunteer()
    const admin = await createAdmin()
    const team = await createTeam({ name: 'Existing' })
    await prisma.teamSuggestion.create({
      data: {
        name: 'Merged one',
        suggestedById: me.id,
        status: 'accepted',
        mergedIntoId: team.id,
        adminNotes: 'Same thing',
      },
    })
    await prisma.teamSuggestion.create({
      data: { name: 'Odd one', suggestedById: me.id, status: 'on_hold' },
    })
    await renderApp(<SuggestTeamPage />, { as: me })
    await screen.findByText('(merged into Existing)')
    expect(screen.getByRole('link', { name: 'propose a project' })).toHaveAttribute(
      'href',
      '/suggest',
    )
    expect(screen.getByText('Same thing')).toBeInTheDocument()
    expect(screen.getByText('Under review')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Submit suggestion' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Team name'), 'Comms')
    await userEvent.type(screen.getByLabelText(/Description/), 'Talking to press')
    await userEvent.click(screen.getByRole('button', { name: 'Submit suggestion' }))
    await screen.findByText('Suggestion submitted!')
    await screen.findByText('Comms')
    expect(screen.getByLabelText('Team name')).toHaveValue('')
    await waitFor(async () =>
      expect(
        await prisma.notification.count({
          where: { volunteerId: admin.id, type: 'team_suggestion' },
        }),
      ).toBe(1),
    )
    localStorage.setItem('authToken', 'stale')
    await userEvent.type(screen.getByLabelText('Team name'), 'Again')
    await userEvent.click(screen.getByRole('button', { name: 'Submit suggestion' }))
    await screen.findByText('Unauthorized')
  })
})

describe('/suggest-local-group', () => {
  it('prefills the country, submits, and lists mine', async () => {
    const me = await createVolunteer({ country: 'UK' })
    const group = await createLocalGroup({ name: 'Old Town', country: 'UK' })
    await prisma.localGroupSuggestion.create({
      data: {
        name: 'Merged town',
        country: 'UK',
        suggestedById: me.id,
        status: 'merged',
        mergedIntoId: group.id,
        adminNotes: 'dupe',
      },
    })
    await renderApp(<SuggestLocalGroupPage />, { as: me })
    await screen.findByText('(merged into Old Town)')
    expect(screen.getByText('merged')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Select country/group' })).toHaveTextContent(
        'United Kingdom',
      ),
    )
    expect(screen.getByRole('button', { name: 'Submit suggestion' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Local group name'), 'Bristol')
    await userEvent.click(screen.getByRole('button', { name: 'Submit suggestion' }))
    await screen.findByText('Suggestion submitted!')
    await screen.findByText('United Kingdom, Bristol')
    // An unknown stored country is not prefilled; a failed submit is reported.
    cleanup()
    const elsewhere = await createVolunteer({ country: 'Narnia' })
    await renderApp(<SuggestLocalGroupPage />, { as: elsewhere })
    await screen.findByLabelText('Local group name')
    expect(screen.getByRole('button', { name: 'Select country/group' })).toHaveTextContent(
      'Choose a country',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Select country/group' }))
    await userEvent.click(screen.getByRole('option', { name: 'France' }))
    await userEvent.type(screen.getByLabelText('Local group name'), 'Lyon')
    localStorage.setItem('authToken', 'stale')
    await userEvent.click(screen.getByRole('button', { name: 'Submit suggestion' }))
    await screen.findByText('Unauthorized')
  })

  it('offers only its own country to a member in a chapter', async () => {
    const chapter = await createChapter()
    const member = await createMember(chapter)
    await renderApp(<SuggestLocalGroupPage />, { as: member })
    await screen.findByLabelText('Local group name')
    await userEvent.click(screen.getByRole('button', { name: 'Select country/group' }))
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.getByRole('option', { name: chapter.name })).toBeInTheDocument()
  })
})

describe('/privacy', () => {
  it('lets a signed-in volunteer export their data, and reports failures', async () => {
    const me = await createVolunteer()
    URL.createObjectURL = vi.fn(() => 'blob:x')
    URL.revokeObjectURL = vi.fn()
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
    await renderApp(<PrivacyPage />, { as: me })
    await userEvent.click(await screen.findByRole('button', { name: 'Download my data' }))
    expect(screen.queryByText(/to export your data or manage your account/)).toBeNull()
    await screen.findByText('Data exported successfully!')
    expect(click).toHaveBeenCalled()
    localStorage.setItem('authToken', 'stale')
    await userEvent.click(screen.getByRole('button', { name: 'Download my data' }))
    await screen.findByText('Unauthorized')
    click.mockRestore()
    cleanup()
    await renderApp(<PrivacyPage />)
    expect(screen.queryByRole('button', { name: 'Download my data' })).toBeNull()
    expect(await screen.findByText(/to export your data or manage your account/)).toBeVisible()
    expect(screen.getByRole('heading', { name: 'Privacy & data' })).toBeInTheDocument()
    expect(screen.getByText(/Stichting PauseAI \(PauseAI Global\)/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'privacy@pauseai.info' })).toHaveAttribute(
      'href',
      'mailto:privacy@pauseai.info',
    )
    expect(screen.getByRole('link', { name: 'Terms of service' })).toHaveAttribute('href', '/terms')
    // The email provider the app sends through is named as a processor, and no other is.
    expect(screen.queryByText(/Resend/)).toBeNull()
    const ses = screen.getByText('Amazon Web Services').closest('li')
    expect(ses).toHaveTextContent(/Amazon SES keeps the address itself/)
    expect(ses).toHaveTextContent(/reminders, project digests/)
    expect(
      screen.getByText(/a reminder after 14 days, a final warning after 21, and after 28 days/),
    ).toBeInTheDocument()
  })
})

describe('/terms', () => {
  it('names the operator, links the codes of conduct and the privacy policy, and gives contacts', async () => {
    await renderApp(<TermsPage />)
    expect(screen.getByRole('heading', { name: 'Terms of service', level: 1 })).toBeInTheDocument()
    expect(screen.getByText(/Last updated \d{1,2} \w+ \d{4}/)).toBeInTheDocument()
    expect(
      screen.getByText(
        /run by Stichting PauseAI \(PauseAI Global\), a Dutch foundation \(KVK number 92951031\)/,
      ),
    ).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'Code of Conduct' })[0]).toHaveAttribute(
      'href',
      'https://pauseai.info/code-of-conduct',
    )
    expect(screen.getByRole('link', { name: 'Protesters Code of Conduct' })).toHaveAttribute(
      'href',
      'https://pauseai.info/protesters-code-of-conduct',
    )
    expect(screen.getByRole('link', { name: 'Volunteer Agreement' })).toHaveAttribute(
      'href',
      'https://pauseai.info/volunteer-agreement',
    )
    for (const link of screen.getAllByRole('link', { name: 'privacy policy' })) {
      expect(link).toHaveAttribute('href', '/privacy')
    }
    expect(screen.getAllByRole('link', { name: 'safeguarding@pauseai.info' })[0]).toHaveAttribute(
      'href',
      'mailto:safeguarding@pauseai.info',
    )
    expect(screen.getAllByRole('link', { name: 'tech-support@pauseai.info' })[0]).toHaveAttribute(
      'href',
      'mailto:tech-support@pauseai.info',
    )
    expect(screen.getByRole('link', { name: 'Settings' })).toHaveAttribute(
      'href',
      '/settings?tab=account',
    )
    expect(screen.getByText(/governed by Dutch law/)).toBeInTheDocument()
  })
})
