import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import { emails, linkParam } from '@/test/fakes/email'
import { rateLimit } from '@/test/fakes/rate-limit'
import { NO_ACCESS_NOTICE_URL } from '@/lib/hooks/auth'
import sharp from 'sharp'
import { DEFAULT_LUMA_COVER_PREVIEW, MAX_COVER_BYTES, formatCallTime } from '@/lib/onboarding'
import { luma } from '@/test/fakes/luma'
import {
  createAdmin,
  createChapter,
  createOnboardingCall,
  createOnboardingMember,
  createVolunteer,
} from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { clientAs } from '@/test/rpc'
import OnboardingPage from './page'
import LumaEmailPage from './luma-email/page'
import RespondPage from './respond/page'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const inDays = (days: number) => new Date(Math.round((Date.now() + days * DAY) / HOUR) * HOUR)
const card = (name: string, at: Date) =>
  screen.findByRole('region', { name: `${name}, ${formatCallTime(at)}` })
const monthName = (at: Date) =>
  at.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
/** Pages the calendar on to the month `at` falls in. */
async function showMonthOf(at: Date) {
  while (!screen.queryByRole('table', { name: `Calls in ${monthName(at)}` })) {
    await userEvent.click(screen.getByRole('button', { name: 'Next month' }))
  }
}
const call = (id: number) => prisma.onboardingCall.findUniqueOrThrow({ where: { id } })

beforeEach(async () => {
  await prisma.onboardingCall.deleteMany()
  await prisma.onboardingSlot.deleteMany()
  await prisma.onboardingMember.deleteMany()
  await prisma.onboardingSettings.deleteMany()
})

describe('Global Onboarding, as a member', () => {
  it('takes a call, confirms it, asks for cover and swaps', async () => {
    const member = await createOnboardingMember('MEMBER', { name: 'Max Member' })
    const other = await createOnboardingMember('MEMBER', { name: 'Alex Other' })
    const open = await createOnboardingCall({ startsAt: inDays(10) })
    const theirs = await createOnboardingCall({
      name: 'Call A',
      hostId: other.id,
      startsAt: inDays(14),
      lumaGuests: 3,
      lumaUrl: 'https://luma.com/abc',
    })
    await renderApp(<OnboardingPage />, { as: member })

    expect(await screen.findByText(/doesn.t talk to Luma/)).toBeInTheDocument()
    const theirCard = await card('Call A', theirs.startsAt)
    expect(within(theirCard).getByText(/3 registered/)).toBeInTheDocument()
    expect(within(theirCard).getByRole('link', { name: 'Luma page' })).toHaveAttribute(
      'href',
      'https://luma.com/abc',
    )
    expect(within(theirCard).getByText('Not confirmed yet')).toBeInTheDocument()

    const openCard = await card('Call B', open.startsAt)
    expect(within(openCard).getByText('Needs a host')).toBeInTheDocument()
    await userEvent.click(within(openCard).getByRole('button', { name: "I'll host" }))
    await screen.findByText("You're hosting it")
    await userEvent.click(await within(openCard).findByRole('button', { name: "I'm on" }))
    await screen.findByText("Thanks, you're on")
    expect(await within(openCard).findByText('Confirmed')).toBeInTheDocument()

    await userEvent.click(within(openCard).getByRole('button', { name: 'I need cover' }))
    await screen.findByText(/asked to cover it within the hour/)
    expect(await within(openCard).findByText('Cover needed')).toBeInTheDocument()

    await userEvent.selectOptions(within(openCard).getByLabelText('Swap with'), String(theirs.id))
    await userEvent.click(within(openCard).getByRole('button', { name: 'Swap' }))
    await screen.findByText('Swapped with Alex Other')
    expect((await call(theirs.id)).hostId).toBe(member.id)
  })

  it('moves their call, and cancels one nobody registered for', async () => {
    const member = await createOnboardingMember()
    const c = await createOnboardingCall({
      hostId: member.id,
      startsAt: new Date(Date.now() + 20 * HOUR),
      lumaGuests: 0,
    })
    await renderApp(<OnboardingPage />, { as: member })
    const mine = await card('Call B', c.startsAt)
    await userEvent.click(within(mine).getByRole('button', { name: 'Change time' }))
    const at = inDays(5)
    const input = within(mine).getByLabelText('New time (UTC)')
    await userEvent.clear(input)
    await userEvent.type(input, at.toISOString().slice(0, 16))
    await userEvent.click(within(mine).getByRole('button', { name: 'Save time' }))
    await screen.findByText('Time changed')
    expect((await call(c.id)).startsAt).toEqual(at)

    await prisma.onboardingCall.update({
      where: { id: c.id },
      data: { startsAt: new Date(Date.now() + 20 * HOUR) },
    })
    navigation.reset()
    const moved = await call(c.id)
    await renderApp(<OnboardingPage />, { as: member })
    const again = (
      await screen.findAllByRole('region', {
        name: `Call B, ${formatCallTime(moved.startsAt)}`,
      })
    ).at(-1)!
    await userEvent.click(within(again).getByRole('button', { name: 'Cancel call' }))
    await screen.findByText('Call cancelled')
    expect(await within(again).findByText('Cancelled')).toBeInTheDocument()
  })

  it('saves their own Luma email, and sees nobody else’s', async () => {
    const member = await createOnboardingMember('MEMBER', { name: 'Max Member' })
    await createOnboardingMember('MEMBER', { name: 'Alex Other' })
    await renderApp(<OnboardingPage />, { as: member })
    const mine = await screen.findByRole('form', { name: "Max Member's Luma email" })
    expect(screen.queryByRole('form', { name: "Alex Other's Luma email" })).toBeNull()
    await userEvent.type(within(mine).getByRole('textbox'), 'max@luma.test')
    await userEvent.click(within(mine).getByRole('button', { name: 'Save' }))
    await screen.findByText("We've emailed max@luma.test a link to confirm it")
    expect(await screen.findByText(/Waiting for max@luma.test to be confirmed/)).toBeInTheDocument()
    await userEvent.clear(within(mine).getByRole('textbox'))
    await userEvent.click(within(mine).getByRole('button', { name: 'Save' }))
    await screen.findByText('Their Action Hub email is used on Luma')
    await waitFor(() => expect(screen.queryByText(/Waiting for/)).toBeNull())
  })

  it('offers nothing to do on a call that has started', async () => {
    const member = await createOnboardingMember('MEMBER', { name: 'Max Member' })
    const other = await createOnboardingMember('MEMBER', { name: 'Alex Other' })
    const started = await createOnboardingCall({
      name: 'Call A',
      hostId: other.id,
      startsAt: new Date(Date.now() - HOUR / 2),
    })
    const mine = await createOnboardingCall({ hostId: member.id, startsAt: inDays(10) })
    await renderApp(<OnboardingPage />, { as: member })
    const startedCard = await card('Call A', started.startsAt)
    expect(within(startedCard).queryByRole('button')).toBeNull()
    const myCard = await card('Call B', mine.startsAt)
    expect(within(myCard).getByRole('button', { name: "I'm on" })).toBeInTheDocument()
    expect(within(myCard).queryByLabelText('Swap with')).toBeNull()
  })

  it('says so when there are no calls, and shows the Meet link', async () => {
    const member = await createOnboardingMember()
    await prisma.onboardingSettings.create({ data: { meetLink: 'https://meet.google.com/x' } })
    await renderApp(<OnboardingPage />, { as: member })
    expect(await screen.findByText('No calls coming up')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'https://meet.google.com/x' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Regular calls' })).toBeNull()
  })

  it('shows an error from a refused action', async () => {
    const member = await createOnboardingMember()
    const c = await createOnboardingCall()
    await renderApp(<OnboardingPage />, { as: member })
    const open = await card('Call B', c.startsAt)
    await prisma.onboardingCall.update({ where: { id: c.id }, data: { cancelledAt: new Date() } })
    await userEvent.click(within(open).getByRole('button', { name: "I'll host" }))
    expect(await screen.findByText('That call has passed or was cancelled')).toBeInTheDocument()
  })
})

describe('Global Onboarding, as the lead', () => {
  afterEach(() => vi.unstubAllEnvs())

  it('adds calls and regular calls, assigns hosts, and sets the Meet link', async () => {
    const lead = await createOnboardingMember('LEAD', { name: 'Robin Lead' })
    const member = await createOnboardingMember('MEMBER', { name: 'Jo Member' })
    const hosted = await createOnboardingCall({ hostId: member.id, startsAt: inDays(6) })
    await renderApp(<OnboardingPage />, { as: lead })

    expect(await screen.findByText('No regular calls yet')).toBeInTheDocument()
    const add = screen.getByRole('form', { name: 'Add a call' })
    await userEvent.clear(within(add).getByLabelText('Name'))
    await userEvent.type(within(add).getByLabelText('Name'), 'Call C')
    const at = inDays(20)
    await userEvent.type(within(add).getByLabelText('When (UTC)'), at.toISOString().slice(0, 16))
    await userEvent.click(within(add).getByRole('button', { name: 'Add call' }))
    await screen.findByText('Call added')
    const added = await card('Call C', at)

    await userEvent.selectOptions(within(added).getByLabelText('Host'), String(member.id))
    await screen.findByText('Jo Member is hosting it')

    const hostedCard = await card('Call B', hosted.startsAt)
    await userEvent.click(within(hostedCard).getByRole('button', { name: 'Ask for cover' }))
    await screen.findByText(/asked to cover it within the hour/)
    await userEvent.click(within(hostedCard).getByRole('button', { name: 'Cancel call' }))
    await screen.findByText('Call cancelled')

    const slot = screen.getByRole('form', { name: 'Add a regular call' })
    await userEvent.type(within(slot).getByLabelText('Name'), 'Call A')
    await userEvent.type(within(slot).getByLabelText('First call'), '2099-01-07')
    await userEvent.type(within(slot).getByLabelText('Time (UTC)'), '14:00')
    await userEvent.click(within(slot).getByRole('button', { name: 'Add regular call' }))
    expect(
      await screen.findByText('Every other Wednesday at 14:00 UTC, from 7 Jan'),
    ).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Change Call A' }))
    const change = screen.getByRole('form', { name: 'Change Call A' })
    await userEvent.selectOptions(within(change).getByLabelText('Repeats'), '1')
    await userEvent.click(within(change).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Every Wednesday at 14:00 UTC, from 7 Jan')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove Call A' }))
    await screen.findByText('Regular call removed')

    const settings = screen.getByRole('form', { name: 'Every call' })
    await userEvent.type(
      within(settings).getByLabelText('Google Meet link'),
      'https://meet.google.com/abc',
    )
    await userEvent.type(within(settings).getByLabelText('Title on Luma'), 'Welcome!')
    await userEvent.type(within(settings).getByLabelText('Description on Luma'), 'Come along')
    await userEvent.click(within(settings).getByRole('button', { name: 'Save' }))
    await screen.findByText('Saved; Luma is updated within the hour')
    expect(await prisma.onboardingSettings.findUnique({ where: { id: 1 } })).toMatchObject({
      meetLink: 'https://meet.google.com/abc',
      lumaTitle: 'Welcome!',
      lumaDescription: 'Come along',
    })
    await userEvent.clear(within(settings).getByLabelText('Google Meet link'))
    await userEvent.clear(within(settings).getByLabelText('Title on Luma'))
    await userEvent.clear(within(settings).getByLabelText('Description on Luma'))
    await userEvent.click(within(settings).getByRole('button', { name: 'Save' }))
    await waitFor(async () =>
      expect((await prisma.onboardingSettings.findUnique({ where: { id: 1 } }))?.meetLink).toBe(
        null,
      ),
    )
  })

  it('uploads a cover for Luma, and goes back to the usual one', async () => {
    vi.stubEnv('LUMA_API_KEY', 'key')
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    const lead = await createOnboardingMember('LEAD')
    await renderApp(<OnboardingPage />, { as: lead })
    const settings = await screen.findByRole('form', { name: 'Every call' })
    expect(within(settings).getByRole('img', { name: 'The usual cover' })).toHaveAttribute(
      'src',
      DEFAULT_LUMA_COVER_PREVIEW,
    )
    const input = within(settings).getByLabelText('Cover on Luma')
    // The button opens the file picker; closing it without choosing anything does nothing.
    const opened = vi.fn()
    input.addEventListener('click', opened)
    await userEvent.click(within(settings).getByRole('button', { name: 'Upload a cover' }))
    expect(opened).toHaveBeenCalled()
    fireEvent.change(input)
    const png = await sharp({
      create: { width: 800, height: 800, channels: 3, background: '#c33' },
    })
      .png()
      .toBuffer()
    await userEvent.upload(input, new File([png], 'cover.png', { type: 'image/png' }))
    await screen.findByText('Cover saved; Luma is updated within the hour')
    const [url] = luma.images.keys()
    expect(
      await within(settings).findByRole('img', { name: 'The cover uploaded for Luma' }),
    ).toHaveAttribute('src', url)
    expect((await prisma.onboardingSettings.findUnique({ where: { id: 1 } }))?.lumaCoverUrl).toBe(
      url,
    )

    // Too big a file is turned away before it is sent.
    await userEvent.upload(
      input,
      new File([new Uint8Array(MAX_COVER_BYTES + 1)], 'huge.png', { type: 'image/png' }),
    )
    await screen.findByText('Covers must be 10 MB or smaller')
    expect(luma.images.size).toBe(1)

    const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (
      this: FileReader,
    ) {
      this.onerror?.(new ProgressEvent('error') as ProgressEvent<FileReader>)
    })
    try {
      await userEvent.upload(input, new File(['x'], 'offline.png', { type: 'image/png' }))
      expect(await screen.findByText('That file could not be read')).toBeInTheDocument()
    } finally {
      read.mockRestore()
    }
    expect(luma.images.size).toBe(1)

    await userEvent.click(within(settings).getByRole('button', { name: 'Use the usual cover' }))
    await screen.findByText('Back to the usual cover; Luma is updated within the hour')
    expect(await within(settings).findByRole('img', { name: 'The usual cover' })).toBeVisible()
    expect(within(settings).queryByRole('button', { name: 'Use the usual cover' })).toBeNull()
  })

  it('says a copy that does not talk to Luma takes no cover', async () => {
    const lead = await createOnboardingMember('LEAD')
    await renderApp(<OnboardingPage />, { as: lead })
    const settings = await screen.findByRole('form', { name: 'Every call' })
    expect(within(settings).getByText(/Covers are uploaded to Luma/)).toBeInTheDocument()
    expect(within(settings).queryByRole('button', { name: 'Upload a cover' })).toBeNull()
  })

  it('adds people to the team, names a deputy and removes people', async () => {
    const lead = await createOnboardingMember('LEAD', { name: 'Robin Lead' })
    await createOnboardingMember('MEMBER', { name: 'Jo Member' })
    // In another chapter, with a hidden profile: the lead's own directory would not find them.
    const chapter = await createChapter()
    await createVolunteer({
      name: 'Lee Joining',
      country: 'Germany',
      nationalChapterId: chapter.id,
      consentMakeProfileVisibleInDirectory: false,
    })
    await renderApp(<OnboardingPage />, { as: lead })

    const picker = await screen.findByRole('button', { name: 'Person to add to the team' })
    await userEvent.click(picker)
    await userEvent.keyboard('Le')
    expect(await screen.findByText('Type at least 3 letters of their name')).toBeInTheDocument()
    await userEvent.keyboard('e')
    const option = await screen.findByRole('option', { name: /Lee Joining/ })
    expect(within(option).getByText(`${chapter.name} · Germany`)).toBeInTheDocument()
    await userEvent.click(option)
    await userEvent.click(screen.getByRole('button', { name: 'Add to team' }))
    await screen.findByText('Lee Joining is on the team')
    // The search is asked again, so whoever just joined is no longer offered.
    await userEvent.click(screen.getByRole('button', { name: 'Person to add to the team' }))
    await userEvent.keyboard('Lee')
    await waitFor(() => expect(screen.queryByRole('option', { name: /Lee Joining/ })).toBeNull())
    await userEvent.keyboard('{Escape}')
    const row = (await screen.findByText('Lee Joining')).closest('li') as HTMLElement
    expect(screen.getByText(/Deputy is a title only/)).toBeInTheDocument()
    await userEvent.click(within(row).getByRole('button', { name: 'Make deputy' }))
    expect(await within(row).findByText('· Deputy')).toBeInTheDocument()
    await userEvent.click(within(row).getByRole('button', { name: 'Make member' }))
    await screen.findByText('No longer a deputy')
    await userEvent.click(screen.getByRole('button', { name: 'Remove Jo Member from the team' }))
    await screen.findByText('Removed from the team')
    expect(screen.queryByRole('form', { name: 'Team lead' })).toBeNull()
  })

  it('says when a search is too long to run', async () => {
    const lead = await createOnboardingMember('LEAD')
    await renderApp(<OnboardingPage />, { as: lead })
    await userEvent.click(await screen.findByRole('button', { name: 'Person to add to the team' }))
    await userEvent.paste('x'.repeat(101))
    expect(await screen.findByText('Search with at most 100 characters')).toBeInTheDocument()
  })

  it('shows a refused search', async () => {
    const lead = await createOnboardingMember('LEAD')
    await renderApp(<OnboardingPage />, { as: lead })
    await userEvent.click(await screen.findByRole('button', { name: 'Person to add to the team' }))
    rateLimit.denyNext(1000)
    await userEvent.keyboard('Anyone')
    expect(await screen.findByText('Too many searches; try later')).toBeInTheDocument()
  })

  it('offers only people not on the team yet', async () => {
    const lead = await createOnboardingMember('LEAD', { name: 'Robin Lead' })
    await createOnboardingMember('MEMBER', { name: 'Kit Member' })
    await createVolunteer({ name: 'Kit Outside' })
    await renderApp(<OnboardingPage />, { as: lead })
    await userEvent.click(await screen.findByRole('button', { name: 'Person to add to the team' }))
    await userEvent.keyboard('Kit')
    expect(await screen.findByRole('option', { name: /Kit Outside/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Kit Member/ })).toBeNull()
  })

  it('lets a deputy give only their own Luma email', async () => {
    const deputy = await createOnboardingMember('DEPUTY', { name: 'Dana Deputy' })
    await createOnboardingMember('MEMBER', { name: 'Max Member' })
    await renderApp(<OnboardingPage />, { as: deputy })
    expect(
      await screen.findByRole('form', { name: "Dana Deputy's Luma email" }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('form', { name: "Max Member's Luma email" })).toBeNull()
  })

  it('gives a deputy nothing to manage, as for any member', async () => {
    const deputy = await createOnboardingMember('DEPUTY')
    await createOnboardingMember('MEMBER', { name: 'Plain Member' })
    await renderApp(<OnboardingPage />, { as: deputy })
    const row = (await screen.findByText('Plain Member')).closest('li') as HTMLElement
    expect(within(row).queryByRole('button', { name: /Remove|Make/ })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Add to the team' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Add a call' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Regular calls' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Every call' })).toBeNull()
    expect(screen.queryByRole('form', { name: 'Team lead' })).toBeNull()
    expect(screen.queryByText(/Deputy is a title only/)).toBeNull()
  })
})

describe('Global Onboarding, as a global admin', () => {
  it('picks who leads, from the team first, and says only global admins can', async () => {
    const admin = await createAdmin()
    await createOnboardingMember('LEAD', { name: 'Old Lead' })
    await createOnboardingMember('MEMBER', { name: 'Robin Next' })
    await renderApp(<OnboardingPage />, { as: admin })
    const form = await screen.findByRole('form', { name: 'Team lead' })
    const oldRow = screen.getByText('Old Lead', { selector: 'li strong' }).closest('li')!
    expect(within(oldRow as HTMLElement).queryByRole('button', { name: 'Make deputy' })).toBeNull()
    expect(
      within(oldRow as HTMLElement).getByRole('button', { name: 'Remove Old Lead from the team' }),
    ).toBeInTheDocument()
    expect(within(form).getByText('Only global admins can change this')).toBeInTheDocument()
    const picker = within(form).getByRole('button', { name: 'Team lead' })
    expect(picker).toHaveTextContent('Old Lead')
    expect(within(form).getByRole('button', { name: 'Make lead' })).toBeDisabled()
    await userEvent.click(picker)
    await userEvent.click(await screen.findByRole('option', { name: /Robin Next/ }))
    await userEvent.click(within(form).getByRole('button', { name: 'Make lead' }))
    await screen.findByText('Robin Next leads Global Onboarding')
    await waitFor(() =>
      expect(
        screen.getByText('Robin Next', { selector: 'li strong' }).closest('li'),
      ).toHaveTextContent('Robin Next · Lead'),
    )
  })

  it('turns away anyone off the team', async () => {
    await renderApp(<OnboardingPage />, { as: await createVolunteer() })
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith(NO_ACCESS_NOTICE_URL))
  })

  it('sends the signed out to log in', async () => {
    await renderApp(<OnboardingPage />)
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/login'))
  })
})

describe('reminder link page', () => {
  const open = (query: string) => {
    window.history.replaceState(null, '', `/onboarding/respond${query}`)
    return renderApp(<RespondPage />)
  }

  it('confirms with the button the email’s link chose, signed out', async () => {
    const host = await createOnboardingMember('MEMBER', { name: 'Sam Host' })
    const c = await createOnboardingCall({ hostId: host.id, name: 'Call A' })
    await open(`?token=${c.actionToken}&answer=on`)
    expect(
      await screen.findByRole('heading', { name: `Call A, ${formatCallTime(c.startsAt)}` }),
    ).toBeInTheDocument()
    expect(screen.getByText(/Sam Host, you.re hosting/)).toBeInTheDocument()
    expect((await call(c.id)).confirmedAt).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: "I'm on" }))
    expect(await screen.findByText(/Thanks, you.re on/)).toBeInTheDocument()
    expect((await call(c.id)).confirmedAt).not.toBeNull()
  })

  it('asks for cover, from either link', async () => {
    const host = await createOnboardingMember()
    const c = await createOnboardingCall({ hostId: host.id, confirmedAt: new Date() })
    await open(`?token=${c.actionToken}&answer=cover`)
    expect(await screen.findByText(/already said you.re on/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'I need cover' }))
    expect(await screen.findByText(/ask the rest of the team/)).toBeInTheDocument()

    await prisma.onboardingCall.update({
      where: { id: c.id },
      data: { coverRequestedAt: new Date() },
    })
    await open(`?token=${c.actionToken}&answer=cover`)
    expect(await screen.findByText(/You.ve asked for cover/)).toBeInTheDocument()
    await prisma.onboardingCall.update({ where: { id: c.id }, data: { cancelledAt: new Date() } })
    await userEvent.click(screen.getAllByRole('button', { name: "I'm on" }).at(-1)!)
    expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works')
  })

  it('says when the link is missing its code', async () => {
    await open('')
    expect(await screen.findByRole('alert')).toHaveTextContent('The link is missing its code')
  })

  it('says when the link no longer works', async () => {
    await open('?token=nope')
    expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works')
    expect(screen.getByRole('link', { name: 'Open Global Onboarding' })).toHaveAttribute(
      'href',
      '/onboarding',
    )
  })
})

describe('Luma email link page', () => {
  const open = (query: string) => {
    window.history.replaceState(null, '', `/onboarding/luma-email${query}`)
    return renderApp(<LumaEmailPage />)
  }

  async function sentToken() {
    const member = await createOnboardingMember('MEMBER', { name: 'Max Member' })
    await clientAs(member).onboarding.setLumaEmail({
      volunteerId: member.id,
      lumaEmail: 'max@luma.test',
    })
    return { member, token: linkParam(emails.lastTo('max@luma.test'), 'token')! }
  }

  it('asks first, then confirms the address, signed out', async () => {
    const { member, token } = await sentToken()
    await open(`?token=${token}`)
    expect(
      await screen.findByText(/max@luma.test was given as Max Member.s Luma account/),
    ).toBeInTheDocument()
    const row = () =>
      prisma.onboardingMember.findUniqueOrThrow({ where: { volunteerId: member.id } })
    expect((await row()).lumaEmail).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByText(/Confirmed: max@luma.test/)).toBeInTheDocument()
    expect((await row()).lumaEmail).toBe('max@luma.test')
  })

  it('says when the link stopped working before it was confirmed', async () => {
    const { member, token } = await sentToken()
    await open(`?token=${token}`)
    await screen.findByRole('button', { name: 'Confirm' })
    await prisma.onboardingMember.update({
      where: { volunteerId: member.id },
      data: { lumaEmailToken: null },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('This link no longer works')
  })

  it('says when the link is missing its code or no longer works', async () => {
    await open('')
    expect(await screen.findByRole('alert')).toHaveTextContent('The link is missing its code')
    await open('?token=nope')
    expect((await screen.findAllByRole('alert')).at(-1)).toHaveTextContent(
      'This link no longer works',
    )
  })
})

describe('the calendar', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('shows each call’s state on its day, and remembers the view', async () => {
    const lead = await createOnboardingMember('LEAD', { name: 'Robin Lead' })
    const other = await createOnboardingMember('MEMBER', { name: 'Alex Other' })
    const at = inDays(5)
    await createOnboardingCall({ name: 'Open', startsAt: at })
    await createOnboardingCall({ name: 'Mine', hostId: lead.id, startsAt: at })
    await createOnboardingCall({
      name: 'Sure',
      hostId: other.id,
      confirmedAt: new Date(),
      startsAt: at,
    })
    await createOnboardingCall({
      name: 'Cover',
      hostId: other.id,
      coverRequestedAt: new Date(),
      startsAt: at,
    })
    await createOnboardingCall({ name: 'Off', cancelledAt: new Date(), startsAt: at })
    const { unmount } = await renderApp(<OnboardingPage />, { as: lead })
    await userEvent.click(await screen.findByRole('tab', { name: 'Calendar' }))
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeDisabled()
    await showMonthOf(at)
    const when = formatCallTime(at)
    for (const name of [
      `Open, ${when}: Needs a host`,
      `Mine, ${when}: Not confirmed yet, You`,
      `Sure, ${when}: Confirmed, Alex Other`,
      `Cover, ${when}: Cover needed, Alex Other`,
      `Off, ${when}: Cancelled`,
    ]) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    }
    expect(screen.getByRole('list', { name: 'Key' }).children).toHaveLength(5)
    unmount()

    await renderApp(<OnboardingPage />, { as: lead })
    expect(await screen.findByRole('tab', { name: 'Calendar' })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await userEvent.click(screen.getByRole('tab', { name: 'List' }))
    expect(await card('Open', at)).toBeInTheDocument()
  })

  it('opens a call to act on it, and lets the lead add one on a day', async () => {
    const lead = await createOnboardingMember('LEAD')
    const open = await createOnboardingCall({ name: 'Call B', startsAt: inDays(6) })
    await prisma.onboardingSlot.create({
      data: { name: 'Call A', firstDay: inDays(100), everyWeeks: 2, time: '09:30' },
    })
    await renderApp(<OnboardingPage />, { as: lead })
    await userEvent.click(await screen.findByRole('tab', { name: 'Calendar' }))
    await showMonthOf(open.startsAt)
    await userEvent.click(screen.getByRole('button', { name: /^Call B, .*Needs a host/ }))
    const dialog = screen.getByRole('dialog', {
      name: `Call B, ${formatCallTime(open.startsAt)}`,
    })
    await userEvent.click(within(dialog).getByRole('button', { name: "I'll host" }))
    await screen.findByText("You're hosting it")
    expect(await within(dialog).findByText('Not confirmed yet')).toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const day = inDays(8)
    await showMonthOf(day)
    const label = day.toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })
    await userEvent.click(screen.getByRole('button', { name: `Add a call on ${label}` }))
    const adding = screen.getByRole('dialog', { name: 'Add a one-off call' })
    // The page's own form keeps its labels while the dialog's copy is open.
    const page = screen
      .getAllByRole('form', { name: 'Add a call' })
      .find((f) => !adding.contains(f))!
    expect(within(page).getByLabelText('When (UTC)')).toHaveValue('')
    expect(within(adding).getByLabelText('When (UTC)')).toHaveValue(
      `${day.toISOString().slice(0, 10)}T09:30`,
    )
    await userEvent.click(within(adding).getByRole('button', { name: 'Add call' }))
    await screen.findByText('Call added')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(
      await prisma.onboardingCall.findFirst({
        where: { startsAt: new Date(`${day.toISOString().slice(0, 10)}T09:30:00Z`) },
      }),
    ).not.toBeNull()
    await userEvent.click(screen.getByRole('button', { name: `Add a call on ${label}` }))
    await userEvent.click(
      within(screen.getByRole('dialog', { name: 'Add a one-off call' })).getByRole('button', {
        name: 'Close',
      }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('fills in the next hour for a call added today once the usual time has passed', async () => {
    const lead = await createOnboardingMember('LEAD')
    await prisma.onboardingSlot.create({
      data: { name: 'Call A', firstDay: inDays(100), everyWeeks: 1, time: '00:00' },
    })
    await renderApp(<OnboardingPage />, { as: lead })
    await userEvent.click(await screen.findByRole('tab', { name: 'Calendar' }))
    const today = new Date().toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })
    await userEvent.click(screen.getByRole('button', { name: `Add a call on ${today}` }))
    const adding = screen.getByRole('dialog', { name: 'Add a one-off call' })
    const next = new Date(Math.ceil(Date.now() / HOUR) * HOUR)
    const expected =
      next.getUTCDate() === new Date().getUTCDate() ? next.toISOString().slice(0, 16) : ''
    expect(within(adding).getByLabelText('When (UTC)')).toHaveValue(expected)
  })

  it('gives a member no way to add a call, and keeps working without storage', async () => {
    // Only the view's own key is blocked; the session lives in storage too.
    const { getItem, setItem } = Storage.prototype
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, key) {
      if (key === 'onboarding-view') throw new Error('blocked')
      return getItem.call(this, key)
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key, v) {
      if (key === 'onboarding-view') throw new Error('blocked')
      setItem.call(this, key, v)
    })
    const member = await createOnboardingMember()
    await renderApp(<OnboardingPage />, { as: member })
    await userEvent.click(await screen.findByRole('tab', { name: 'Calendar' }))
    expect(screen.getByRole('table')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Add a call on/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Next month' }))
    await userEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeDisabled()
  })
})

describe('the calendar feed', () => {
  afterEach(() => vi.restoreAllMocks())

  it('gives a member a feed to copy, a new address, and turns it off', async () => {
    const member = await createOnboardingMember()
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error())
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await renderApp(<OnboardingPage />, { as: member })
    await userEvent.click(await screen.findByRole('button', { name: 'Get my calendar feed' }))
    await screen.findByText('Your calendar feed is ready')
    const mine = await screen.findByRole('textbox', { name: 'Calls you host' })
    const url = (mine as HTMLInputElement).value
    expect(url).toMatch(/\/api\/onboarding\/calendar\/[\w-]+\/mine\.ics$/)
    expect(screen.getByRole('textbox', { name: 'Every team call' })).toHaveValue(
      url.replace('mine.ics', 'all.ics'),
    )
    expect(screen.getAllByRole('link', { name: 'Add to Google Calendar' })[0]).toHaveAttribute(
      'href',
      `https://calendar.google.com/calendar/render?${new URLSearchParams({ cid: url.replace(/^https?:/, 'webcal:') })}`,
    )
    expect(screen.getByText(/refreshes a subscribed calendar only every few hours/)).toBeVisible()
    await userEvent.click(mine)
    await userEvent.click(screen.getByRole('button', { name: 'Copy calls you host address' }))
    await screen.findByText('Address copied')
    expect(writeText).toHaveBeenCalledWith(url)
    await userEvent.click(screen.getByRole('button', { name: 'Copy every team call address' }))
    await screen.findByText(/Copy failed/)

    await userEvent.click(screen.getByRole('button', { name: 'Make a new address' }))
    await screen.findByText(/the old one has stopped working/)
    await waitFor(() =>
      expect(screen.getByRole('textbox', { name: 'Calls you host' })).not.toHaveValue(url),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Turn off the feed' }))
    await screen.findByText('Calendar feed turned off')
    expect(await screen.findByRole('button', { name: 'Get my calendar feed' })).toBeVisible()
  })

  it('is not offered to a global admin off the team', async () => {
    await renderApp(<OnboardingPage />, { as: await createAdmin() })
    await screen.findByRole('heading', { name: 'The team' })
    expect(screen.queryByRole('heading', { name: 'Calls in your own calendar' })).toBeNull()
  })
})
