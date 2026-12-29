import { describe, it, expect, vi, beforeEach } from 'vitest'
import { screen, waitFor, fireEvent, act, cleanup } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import { createVolunteer, createLocalGroup } from '@/test/factories'
import { renderApp } from '@/test/render'
import { navigation } from '@/test/next-navigation'
import { failNextFetch } from '@/test/rpc-fetch'
import SignupPage from './page'

import { google as googleAuth } from '@/test/fakes/google'

const type = (label: string, text: string) => userEvent.type(screen.getByLabelText(label), text)
/** Submits the step on screen, as Enter would, whatever state its button is in. */
const submitStep = () =>
  fireEvent.submit(screen.getByRole('heading', { level: 2 }).closest('form')!)
const onStep = (name: string) => screen.findByRole('heading', { level: 2, name })
const next = async (step: string) => {
  await userEvent.click(screen.getByRole('button', { name: `Next: ${step}` }))
  await onStep(step)
}
const back = async (step: string) => {
  await userEvent.click(screen.getByRole('button', { name: 'Back' }))
  await onStep(step)
}
const submitApplication = () =>
  userEvent.click(screen.getByRole('button', { name: 'Submit application' }))

async function accountStep(email = 'ann.applicant@example.com') {
  await type('Your name', 'Ann Applicant')
  await type('Email', email)
  await type('Password', 'a-long-password')
  await type('Confirm password', 'a-long-password')
  await next('Contact details')
}

async function pickCountry(name = 'United Kingdom') {
  await userEvent.click(screen.getByRole('button', { name: 'Select country' }))
  await userEvent.click(await screen.findByRole('option', { name }))
}

async function applicationStep() {
  await type('Your application', 'I want to help with campaigns and policy work.')
  await type('Hours per week you can give (1–40)', '5')
}

/** From Contact details, through Location, to a filled-in Application. */
async function restOfSteps() {
  await next('Location')
  await pickCountry()
  await next('Application')
  await applicationStep()
}

beforeEach(() => sessionStorage.clear())

describe('signup with email and password', () => {
  it('shows the steps, and fills Contact email from the sign-up email', async () => {
    await renderApp(<SignupPage />)
    await onStep('Account')
    const steps = screen.getByRole('list', { name: 'Sign-up steps' })
    expect(steps).toHaveTextContent('1. Account2. Contact details3. Location4. Application')
    expect(screen.getByText('1. Account')).toHaveAttribute('aria-current', 'step')
    await accountStep()
    expect(screen.getByText('✓ Account')).toBeInTheDocument()
    expect(screen.getByText('2. Contact details')).toHaveAttribute('aria-current', 'step')
    const contact = screen.getByLabelText('Contact email')
    expect(contact).toBeDisabled()
    expect(contact).toHaveValue('ann.applicant@example.com')
  })

  it("starts with the address and country a chapter's invite links with", async () => {
    window.history.replaceState(null, '', '/signup?email=invited%40example.org&country=UK')
    try {
      await renderApp(<SignupPage />)
      await onStep('Account')
      expect(screen.getByLabelText('Email')).toHaveValue('invited@example.org')
      await type('Your name', 'Ivy Invited')
      await type('Password', 'a-long-password')
      await type('Confirm password', 'a-long-password')
      await next('Contact details')
      await next('Location')
      await waitFor(() =>
        expect(screen.getByRole('button', { name: 'Select country' })).toHaveTextContent(
          'United Kingdom',
        ),
      )
    } finally {
      window.history.replaceState(null, '', '/')
    }
  })

  it('validates each step before moving on, and keeps values going back', async () => {
    await renderApp(<SignupPage />)
    await onStep('Account')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Your name is required')
    await type('Your name', 'Ann Applicant')
    await type('Email', 'not-an-email')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Enter a valid email address')
    await userEvent.clear(screen.getByLabelText('Email'))
    await type('Email', 'ann@example.com')
    await type('Password', 'a-long-password')
    await type('Confirm password', 'different')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Passwords do not match')
    await userEvent.clear(screen.getByLabelText('Confirm password'))
    await userEvent.clear(screen.getByLabelText('Password'))
    await type('Password', 'short')
    await type('Confirm password', 'short')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('at least 8 characters')
    await userEvent.clear(screen.getByLabelText('Confirm password'))
    await userEvent.clear(screen.getByLabelText('Password'))
    await type('Password', 'a-long-password')
    await type('Confirm password', 'a-long-password')
    submitStep()
    await onStep('Contact details')
    expect(screen.queryByRole('alert')).toBeNull()

    // Every contact detail is optional.
    submitStep()
    await onStep('Location')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Country is required')
    await pickCountry()
    await next('Application')
    expect(screen.queryByRole('alert')).toBeNull()

    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your application must be at least 20 characters',
    )
    await type('Your application', 'I want to help with campaigns and policy work.')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Availability is required')

    // Back keeps what was typed on each step.
    await back('Location')
    expect(screen.getByRole('button', { name: 'Select country' })).toHaveTextContent(
      'United Kingdom',
    )
    await back('Contact details')
    await back('Account')
    expect(screen.getByLabelText('Your name')).toHaveValue('Ann Applicant')
    submitStep()
    await next('Location')
    await next('Application')
    expect(screen.getByLabelText('Your application')).toHaveValue(
      'I want to help with campaigns and policy work.',
    )
  })

  it('submits an application without a bio or skills, is signed in and sent Home', async () => {
    const town = await createLocalGroup({ name: 'Signup Town', country: 'UK' })
    await renderApp(<SignupPage />)
    await onStep('Account')
    await accountStep()
    await type('Discord handle', 'ann#1')
    await userEvent.click(screen.getAllByLabelText('Preferred contact method')[0])
    await type('Signal', '+44 1')
    await type('WhatsApp', '+44 2')
    await type('Contact notes', 'DM first')
    await next('Location')
    await pickCountry()
    await userEvent.click(await screen.findByRole('button', { name: 'Select local group' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Signup Town' }))
    await next('Application')
    await applicationStep()
    // Hints describe their field and are not themselves something to fill in.
    expect(screen.getByLabelText('Your application')).toHaveAccessibleDescription(
      /Only admins read this/,
    )
    // Skills, a bio, analytics and emails are left for afterwards; the directory is not.
    expect(screen.queryByLabelText('About you')).toBeNull()
    expect(screen.queryByLabelText('Other skills')).toBeNull()
    expect(screen.queryByLabelText(/Google Analytics/)).toBeNull()
    expect(screen.queryByText(/Keep me in the loop/)).toBeNull()
    expect(screen.getByRole('link', { name: 'Read our privacy policy' })).toHaveAttribute(
      'href',
      '/privacy',
    )
    expect(screen.getByText(/By applying you agree to our/)).toBeVisible()
    expect(screen.getByRole('link', { name: 'terms of service' })).toHaveAttribute('href', '/terms')
    const directory = screen.getByLabelText('Show me in the volunteer directory')
    expect(directory).toBeChecked()
    await userEvent.click(directory)
    await submitApplication()

    // The applicant is signed in and sent Home, where the wait has things to do in it.
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard'))
    expect(localStorage.getItem('authToken')).toBeTruthy()
    const row = await prisma.volunteer.findFirstOrThrow({
      where: { email: 'ann.applicant@example.com' },
      include: { skills: true },
    })
    expect(row).toMatchObject({
      name: 'Ann Applicant',
      country: 'UK',
      nationalChapterId: town.nationalChapterId,
      localGroupId: town.id,
      discordHandle: 'ann#1',
      contactPreference: 'discord',
      signalNumber: '+44 1',
      whatsappNumber: '+44 2',
      contactNotes: 'DM first',
      applicationMessage: 'I want to help with campaigns and policy work.',
      availabilityHoursPerWeek: 5,
      bio: null,
      otherSkills: null,
      consentMakeProfileVisibleInDirectory: false,
      consentContactableByProjectOwners: true,
      consentShareContactInfoWithProjectOwner: false,
      cookieConsentAnalytics: false,
      emailDigest: 'match',
      approvalStatus: 'pending',
    })
    expect(row.skills).toEqual([])
    expect(sessionStorage.getItem('signup_draft')).toBeNull()
  })

  it('clears a preferred contact method when its field is emptied, and picks a city with no local group', async () => {
    await renderApp(<SignupPage />)
    await onStep('Account')
    await accountStep()
    await type('Discord handle', 'x')
    await userEvent.click(screen.getAllByLabelText('Preferred contact method')[0])
    expect(screen.getAllByLabelText('Preferred contact method')[0]).toBeChecked()
    await userEvent.clear(screen.getByLabelText('Discord handle'))
    expect(screen.getAllByLabelText('Preferred contact method')[0]).not.toBeChecked()
    await type('Signal', 's')
    await userEvent.click(screen.getAllByLabelText('Preferred contact method')[1])
    await userEvent.clear(screen.getByLabelText('Signal'))
    await type('WhatsApp', 'w')
    await userEvent.click(screen.getAllByLabelText('Preferred contact method')[2])
    await userEvent.clear(screen.getByLabelText('WhatsApp'))
    await userEvent.click(screen.getAllByLabelText('Preferred contact method')[3])
    expect(screen.getAllByLabelText('Preferred contact method')[3]).toBeChecked()

    await next('Location')
    await pickCountry('Serbia')
    expect(screen.getByLabelText('City / area')).toBeInTheDocument()
    // Serbia has no chapter, so the applicant is told who will look after them.
    expect(await screen.findByRole('note')).toHaveTextContent('no PauseAI chapter for Serbia')
    await pickCountry('Other')
    expect(screen.getByRole('note')).toHaveTextContent('no PauseAI chapter for your country')
    await pickCountry()
    expect(screen.queryByRole('note')).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Select local group' }))
    await userEvent.click(
      await screen.findByRole('option', { name: "None of these, I'll enter my city" }),
    )
    await type('City / area', 'Leeds')
    await next('Application')
    await back('Location')
    expect(screen.getByLabelText('City / area')).toHaveValue('Leeds')

    // Emptying the sign-up email drops it as the preferred method.
    await back('Contact details')
    await back('Account')
    await userEvent.clear(screen.getByLabelText('Email'))
    await type('Email', 'e@x.yz')
    await type('Password', 'a-long-password')
    await type('Confirm password', 'a-long-password')
    submitStep()
    await onStep('Contact details')
    expect(
      screen
        .getAllByLabelText('Preferred contact method')
        .some((r) => (r as HTMLInputElement).checked),
    ).toBe(false)
  })

  it('keeps answers in the session, without the password, and drops a corrupt draft', async () => {
    await renderApp(<SignupPage />)
    await onStep('Account')
    await accountStep()
    await type('Discord handle', 'kept#1')
    submitStep()
    await onStep('Location')
    expect(JSON.parse(sessionStorage.getItem('signup_draft')!)).toMatchObject({
      step: 'location',
      name: 'Ann Applicant',
      discord: 'kept#1',
    })
    expect(sessionStorage.getItem('signup_draft')).not.toContain('a-long-password')
    cleanup()
    await renderApp(<SignupPage />)
    await screen.findByText('Your answers so far were kept. Enter your password again to carry on.')
    expect(screen.getByLabelText('Your name')).toHaveValue('Ann Applicant')
    expect(screen.getByLabelText('Password')).toHaveValue('')
    await type('Password', 'a-long-password')
    await type('Confirm password', 'a-long-password')
    submitStep()
    await onStep('Contact details')
    expect(screen.getByLabelText('Discord handle')).toHaveValue('kept#1')

    cleanup()
    sessionStorage.setItem('signup_draft', '{not json')
    await renderApp(<SignupPage />)
    await onStep('Account')
    expect(screen.getByLabelText('Your name')).toHaveValue('')
    expect(screen.queryByText(/Your answers so far were kept/)).toBeNull()
  })

  it('shows a server refusal, and signs straight in when approval is off', async () => {
    await createVolunteer({ email: 'taken@example.com' })
    await renderApp(<SignupPage />)
    await onStep('Account')
    await accountStep('taken@example.com')
    await restOfSteps()
    await submitApplication()
    expect(await screen.findByRole('alert')).toHaveTextContent('Email already registered')

    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: false },
    })
    await back('Location')
    await back('Contact details')
    await back('Account')
    await userEvent.clear(screen.getByLabelText('Email'))
    await type('Email', 'open@example.com')
    await type('Password', 'a-long-password')
    await type('Confirm password', 'a-long-password')
    submitStep()
    await onStep('Contact details')
    await next('Location')
    await next('Application')
    await submitApplication()
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard'))
    await prisma.platformSettings.update({
      where: { id: 1 },
      data: { requireApplicationApproval: true },
    })
  })

  it('says the application went in when signing in afterwards fails', async () => {
    await renderApp(<SignupPage />)
    await onStep('Account')
    await accountStep('unlucky@example.com')
    await restOfSteps()
    failNextFetch('auth/me')
    await submitApplication()
    expect(await screen.findByRole('alert')).toHaveTextContent(
      "Your application went in, but we couldn't sign you in just now.",
    )
    expect(navigation.push).not.toHaveBeenCalledWith('/dashboard')
    expect(await prisma.volunteer.count({ where: { email: 'unlucky@example.com' } })).toBe(1)
  })

  it('bounces a signed-in visitor to the dashboard', async () => {
    const vol = await createVolunteer()
    await renderApp(<SignupPage />, { as: vol })
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/dashboard'))
  })
})

describe('signup with Google', () => {
  function installGoogle() {
    let callback: ((r: { credential: string }) => void) | undefined
    const google = {
      accounts: {
        id: {
          initialize: vi.fn((c: { callback: typeof callback }) => {
            callback = c.callback
          }),
          renderButton: vi.fn(),
        },
      },
    }
    Object.assign(window, { google })
    return { google, signIn: (credential: string) => act(() => callback!({ credential })) }
  }

  const stubAuth = () =>
    sessionStorage.setItem(
      'google_pending_auth',
      JSON.stringify({ stub: true, name: 'Stub User', email: 'stub@example.com' }),
    )

  it('the dev stub opens the application form; a bad credential errors; a known one signs in', async () => {
    const { google, signIn } = installGoogle()
    await renderApp(<SignupPage />)
    await waitFor(() => expect(google.accounts.id.renderButton).toHaveBeenCalled())
    await signIn('bad')
    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid Google token')
    const existing = await createVolunteer({ email: 'g-existing@example.com' })
    googleAuth.accept('known', { email: existing.email!, name: existing.name })
    await signIn('known')
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard'))

    cleanup()
    localStorage.clear()
    await renderApp(<SignupPage />)
    vi.spyOn(prisma.volunteer, 'findFirst').mockRejectedValueOnce(new Error('db') as never)
    await userEvent.click(await screen.findByRole('button', { name: /dev stub/ }))
    await screen.findByRole('alert')
    await userEvent.click(await screen.findByRole('button', { name: /dev stub/ }))
    await screen.findByText('Complete your application')
    // Google stands in for the account step.
    await onStep('Contact details')
    expect(screen.getByText('✓ Account (Google)')).toBeInTheDocument()
    expect(screen.getByLabelText('Your name')).toHaveValue('Stub User')
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()
    expect(JSON.parse(sessionStorage.getItem('google_pending_auth')!)).toMatchObject({
      stub: true,
      email: 'stub@example.com',
    })
    Object.assign(window, { google: undefined })
  })

  it('validates and submits the Google application (restored from storage)', async () => {
    stubAuth()
    const town = await createLocalGroup({ name: 'Google Town', country: 'UK' })
    await renderApp(<SignupPage />)
    await screen.findByText('Complete your application')
    await onStep('Contact details')
    expect(screen.getByLabelText('Contact email')).toHaveValue('stub@example.com')
    await userEvent.click(screen.getAllByLabelText('Preferred contact method')[3])
    await type('Contact notes', 'n')
    // Leaving mid-application is guarded.
    const unload = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(unload)
    expect(unload.defaultPrevented).toBe(true)
    await next('Location')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Country is required')
    await pickCountry()
    await userEvent.click(await screen.findByRole('button', { name: 'Select local group' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Google Town' }))
    await next('Application')
    submitStep()
    expect(await screen.findByRole('alert')).toHaveTextContent('Your application must be')
    await applicationStep()
    await submitApplication()
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard'))
    expect(sessionStorage.getItem('google_pending_auth')).toBeNull()
    const row = await prisma.volunteer.findFirstOrThrow({ where: { email: 'stub@example.com' } })
    expect(row).toMatchObject({
      name: 'Stub User',
      bio: null,
      cookieConsentAnalytics: false,
      nationalChapterId: town.nationalChapterId,
      localGroupId: town.id,
      contactPreference: 'email',
      contactNotes: 'n',
      emailDigest: 'match',
      consentContactableByProjectOwners: true,
    })
  })

  it('resumes a Google application at the step it was on, with its answers', async () => {
    sessionStorage.setItem(
      'google_pending_auth',
      JSON.stringify({ stub: true, name: 'Draft User', email: 'draft@example.com' }),
    )
    sessionStorage.setItem(
      'signup_draft',
      JSON.stringify({
        step: 'application',
        name: 'Ignored',
        applicationMessage: 'kept from before',
        consentVisible: false,
      }),
    )
    await renderApp(<SignupPage />)
    await onStep('Application')
    expect(screen.getByLabelText('Your application')).toHaveValue('kept from before')
    expect(screen.getByLabelText('Show me in the volunteer directory')).not.toBeChecked()
    expect(screen.queryByText(/Your answers so far were kept/)).toBeNull()
    await back('Location')
    await back('Contact details')
    expect(screen.getByLabelText('Your name')).toHaveValue('Draft User')
    expect(screen.queryByRole('button', { name: 'Back' })).toBeNull()

    // A draft naming no step of these resumes at Google's first.
    cleanup()
    sessionStorage.setItem('signup_draft', JSON.stringify({ step: 3 }))
    await renderApp(<SignupPage />)
    await onStep('Contact details')
  })

  it('reports a refused Google application, signs in directly when bootstrapped, and ignores corrupt storage', async () => {
    stubAuth()
    if (!(await prisma.volunteer.findFirst({ where: { email: 'stub@example.com' } })))
      await createVolunteer({ email: 'stub@example.com' })
    await renderApp(<SignupPage />)
    await onStep('Contact details')
    await restOfSteps()
    await submitApplication()
    expect(await screen.findByRole('alert')).toHaveTextContent('Email already registered')

    cleanup()
    sessionStorage.clear()
    sessionStorage.setItem(
      'google_pending_auth',
      JSON.stringify({ credential: 'boot', name: 'Boot', email: 'admin12@example.com' }),
    )
    googleAuth.accept('boot', { email: 'admin12@example.com', name: 'Boot' })
    await renderApp(<SignupPage />)
    await onStep('Contact details')
    await restOfSteps()
    await submitApplication()
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard'))
    expect(sessionStorage.getItem('google_pending_auth')).toBeNull()

    cleanup()
    sessionStorage.setItem('google_pending_auth', '{not json')
    await renderApp(<SignupPage />)
    await onStep('Account')
    expect(sessionStorage.getItem('google_pending_auth')).toBeNull()
  })
})

describe('the country picker', () => {
  it('offers only the enabled countries', async () => {
    await prisma.country.update({ where: { code: 'Kenya' }, data: { enabled: false } })
    await renderApp(<SignupPage />)
    await onStep('Account')
    await accountStep()
    await next('Location')
    await userEvent.click(screen.getByRole('button', { name: 'Select country' }))
    expect(await screen.findByRole('option', { name: 'Ghana' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Kenya' })).toBeNull()
    await prisma.country.update({ where: { code: 'Kenya' }, data: { enabled: true } })
  })
})
