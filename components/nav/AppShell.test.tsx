import { describe, it, expect, vi } from 'vitest'
import { screen, waitFor, act, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MutationObserver } from '@tanstack/react-query'
import { prisma } from '@/lib/prisma'
import { queryClient } from '@/lib/query-client'
import {
  chapterFor,
  createAdmin,
  createChapterLead,
  createCoordinator,
  createMember,
  createOnboardingMember,
  createTeam,
  createVolunteer,
} from '@/test/factories'
import { renderApp } from '@/test/render'
import { navigation } from '@/test/next-navigation'
import { ThemeProvider } from '@/components/ThemeProvider'
import { RequiredActionsProvider } from '@/lib/required-actions-context'
import RequiredActions from '@/components/required-actions/RequiredActions'
import AppShell from './AppShell'

// One media query for all: `widen()` makes every query match, as a window grown to desktop would.
const media = { matches: false, listeners: new Set<() => void>() }
window.matchMedia = vi.fn(() => ({
  get matches() {
    return media.matches
  },
  addEventListener: (_: string, l: () => void) => media.listeners.add(l),
  removeEventListener: (_: string, l: () => void) => media.listeners.delete(l),
})) as never
function widen() {
  media.matches = true
  media.listeners.forEach((l) => l())
  media.matches = false
}

const mount = (as: Awaited<ReturnType<typeof createVolunteer>> | null, url = '/projects') =>
  renderApp(
    <ThemeProvider>
      <RequiredActionsProvider>
        <AppShell>
          <RequiredActions />
          <main>page</main>
        </AppShell>
      </RequiredActionsProvider>
    </ThemeProvider>,
    { as, url },
  )

const sidebar = () => screen.getByRole('navigation', { name: 'Main' })
const tabs = () => screen.getByRole('navigation', { name: 'Tabs' })
const linkTexts = (el: HTMLElement) =>
  within(el)
    .getAllByRole('link')
    .map((a) => a.textContent)
const confirmed = { locationConfirmedAt: new Date() }

async function openAccountMenu(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: new RegExp(name) }))
  return screen.getByRole('menu', { name: 'Account' })
}

describe('AppShell', () => {
  it('shows a signed-out visitor the wordmark and the way in, and no app navigation', async () => {
    await mount(null, '/')
    expect(await screen.findByRole('link', { name: 'Login' })).toHaveAttribute('href', '/login')
    expect(screen.getByRole('link', { name: 'Sign up' })).toHaveAttribute('href', '/signup')
    expect(screen.getByRole('link', { name: 'Action Hub' })).toHaveAttribute('href', '/')
    expect(screen.queryByRole('navigation')).toBeNull()
    expect(screen.getByText('page')).toBeInTheDocument()
  })

  it('lays out the frame while a stored session loads', async () => {
    localStorage.setItem('authToken', 'not-yet-checked')
    await mount(null, '/dashboard')
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeInTheDocument()
  })

  it('gives a member their own work in the sidebar and tab bar, marking where they are', async () => {
    const vol = await createVolunteer(confirmed)
    await mount(vol, '/projects/4')
    await waitFor(() =>
      expect(linkTexts(sidebar())).toEqual([
        'Home',
        'Inbox',
        'My tasks',
        'Projects',
        'Calls for volunteers',
        'People',
      ]),
    )
    expect(within(sidebar()).getByRole('link', { name: 'Projects' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(linkTexts(tabs())).toEqual(['Home', 'Projects', 'Tasks', 'Inbox'])
    expect(within(tabs()).getByRole('link', { name: 'Projects' })).toHaveAttribute(
      'aria-current',
      'page',
    )
    expect(within(tabs()).queryByRole('img', { name: 'Something is waiting' })).toBeNull()
    // The phone's top bar names the page.
    expect(screen.getByRole('banner')).toHaveTextContent('Projects')
    expect(screen.getAllByRole('link', { name: 'Action Hub' })[0]).toHaveAttribute(
      'href',
      '/dashboard',
    )
  })

  it('offers an applicant only Home, Inbox and their settings', async () => {
    const applicant = await createVolunteer({ approvalStatus: 'pending', ...confirmed })
    await mount(applicant, '/dashboard')
    await waitFor(() => expect(linkTexts(sidebar())).toEqual(['Home', 'Inbox']))
    const menu = await openAccountMenu(applicant.name)
    expect(within(menu).getByRole('menuitem', { name: 'Settings' })).toBeInTheDocument()
    expect(within(menu).queryByRole('menuitem', { name: 'My profile' })).toBeNull()
  })

  it('counts what needs action and unread messages on Inbox, and refreshes after acting', async () => {
    const vol = await createVolunteer(confirmed)
    await prisma.notification.createMany({
      data: [
        { volunteerId: vol.id, type: 'project_approved', title: 'an update' },
        { volunteerId: vol.id, type: 'mention', title: 'act' },
        { volunteerId: vol.id, type: 'message_received', title: 'msg' },
      ],
    })
    await mount(vol, '/projects')
    await waitFor(() =>
      expect(within(sidebar()).getByRole('link', { name: /^Inbox/ })).toHaveTextContent(
        'Inbox, waiting for you: 2',
      ),
    )
    expect(within(tabs()).getByRole('link', { name: /^Inbox/ })).toHaveTextContent('2')
    expect(screen.queryByRole('img', { name: 'New updates' })).toBeNull()

    await prisma.notification.deleteMany({ where: { volunteerId: vol.id, type: 'mention' } })
    await act(() => new MutationObserver(queryClient, { mutationFn: async () => null }).mutate())
    await waitFor(() =>
      expect(within(sidebar()).getByRole('link', { name: /^Inbox/ })).toHaveTextContent(
        'Inbox, waiting for you: 1',
      ),
    )
  })

  it('shows a dot for updates, and picks up notifications every minute and on focus', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const vol = await createVolunteer(confirmed)
      await prisma.notification.create({
        data: { volunteerId: vol.id, type: 'task_done', title: "Done: 'Leaflets'" },
      })
      await mount(vol, '/projects')
      const inbox = await within(
        await screen.findByRole('navigation', { name: 'Main' }),
      ).findByRole('link', { name: /^Inbox/ })
      expect(await within(inbox).findByRole('img', { name: 'New updates' })).toBeInTheDocument()
      await prisma.notification.create({
        data: { volunteerId: vol.id, type: 'mention', title: 'Sam mentioned you' },
      })
      await act(() => vi.advanceTimersByTimeAsync(60_000))
      await waitFor(() => expect(inbox).toHaveTextContent('Inbox, waiting for you: 1'))
      await prisma.notification.create({
        data: { volunteerId: vol.id, type: 'mention', title: 'Kim mentioned you' },
      })
      act(() => window.dispatchEvent(new Event('visibilitychange')))
      await waitFor(() => expect(inbox).toHaveTextContent('Inbox, waiting for you: 2'))
    } finally {
      vi.useRealTimers()
    }
  })

  it("lists a member's teams, and a leader's join requests beside the team's manage page", async () => {
    const uk = await chapterFor('UK')
    const leader = await createMember(uk, confirmed)
    const applicant = await createMember(uk)
    const team = await createTeam({ name: 'Comms team', nationalChapterId: uk.id })
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: leader.id, role: 'leader' },
    })
    await prisma.teamJoinRequest.create({ data: { teamId: team.id, volunteerId: applicant.id } })
    await mount(leader, `/admin/teams/${team.id}`)
    const manage = await within(sidebar()).findByRole('link', { name: /^Members and requests/ })
    expect(manage).toHaveAttribute('href', `/admin/teams/${team.id}`)
    expect(manage).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(manage).toHaveTextContent('waiting for you: 1'))
    expect(within(sidebar()).getByRole('link', { name: /^Comms team/ })).toHaveTextContent(
      'Comms team · Leader',
    )
    // Waiting behind More on a phone, so More carries a dot.
    expect(within(tabs()).getByRole('img', { name: 'Something is waiting' })).toBeInTheDocument()
  })

  it("names a lead's chapter section after it, with what waits there", async () => {
    const uk = await chapterFor('UK')
    const lead = await createChapterLead(uk, confirmed)
    await createMember(uk, { approvalStatus: 'pending' })
    await mount(lead, '/admin/applications')
    const section = await screen.findByRole('list', { name: `${uk.name} Lead & Deputies` })
    await waitFor(() =>
      expect(within(section).getByRole('link', { name: /^Applications/ })).toHaveTextContent(
        /waiting for you: \d/,
      ),
    )
    expect(within(section).getByRole('link', { name: 'Members and deputies' })).toHaveAttribute(
      'href',
      `/admin/chapters/${uk.id}`,
    )
    expect(screen.getByRole('button', { name: new RegExp(`${uk.name} lead`) })).toBeInTheDocument()
  })

  it("boxes a lead's staff-only section and offers what volunteers see from it", async () => {
    const uk = await chapterFor('UK')
    await mount(await createChapterLead(uk, confirmed), '/admin/applications')
    const heading = await within(sidebar()).findByRole('button', {
      name: `${uk.name} Lead & Deputies`,
    })
    expect(heading.parentElement).toHaveClass('bg-staff')
    expect(
      within(sidebar()).getByRole('list', { name: 'Your work' }).parentElement,
    ).not.toHaveClass('bg-staff')
    const see = within(heading.parentElement!).getByRole('button', {
      name: 'See what volunteers see',
    })
    await userEvent.click(see)
    expect(see).toBeDisabled()
    await waitFor(() =>
      expect(within(sidebar()).queryByRole('button', { name: /Lead & Deputies/ })).toBeNull(),
    )
    expect(localStorage.getItem('viewAs')).toBe('volunteer')
    expect(navigation.push).toHaveBeenCalledWith('/dashboard')
  })

  it('offers what volunteers see from More, and closes it', async () => {
    const uk = await chapterFor('UK')
    await mount(await createChapterLead(uk, confirmed), '/dashboard')
    await userEvent.click(
      within(await screen.findByRole('navigation', { name: 'Tabs' })).getByRole('button', {
        name: 'More',
      }),
    )
    const sheet = screen.getByRole('dialog', { name: 'More' })
    await userEvent.click(within(sheet).getByRole('button', { name: 'See what volunteers see' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull())
    expect(localStorage.getItem('viewAs')).toBe('volunteer')
    expect(navigation.push).not.toHaveBeenCalled()
  })

  it('shows a volunteer no staff-only box', async () => {
    await mount(await createMember(await chapterFor('UK'), confirmed), '/dashboard')
    await within(sidebar()).findByRole('link', { name: 'Projects' })
    expect(sidebar().querySelector('.bg-staff')).toBeNull()
    expect(screen.queryByRole('button', { name: 'See what volunteers see' })).toBeNull()
  })

  it('folds a section away and remembers it, and starts Platform folded for a global admin', async () => {
    const admin = await createAdmin(confirmed)
    const { unmount } = await mount(admin, '/dashboard')
    const platform = await screen.findByRole('button', { name: 'Platform' })
    expect(platform).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('list', { name: 'Platform' })).toBeNull()
    await userEvent.click(platform)
    const list = screen.getByRole('list', { name: 'Platform' })
    expect(within(list).getByRole('link', { name: 'Storybook' })).toHaveAttribute(
      'href',
      '/admin/storybook/view/',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Global Admins' }))
    expect(screen.queryByRole('list', { name: 'Global Admins' })).toBeNull()
    expect(JSON.parse(localStorage.getItem('navCollapsed')!)).toEqual({
      platform: false,
      chapter: true,
    })
    unmount()

    await mount(admin, '/dashboard')
    expect(await screen.findByRole('list', { name: 'Platform' })).toBeInTheDocument()
    expect(screen.queryByRole('list', { name: 'Global Admins' })).toBeNull()
  })

  it('folds sections for the visit when storage is unreadable or refuses them', async () => {
    localStorage.setItem('navCollapsed', '{not json')
    const realSetItem = Storage.prototype.setItem
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string,
    ) {
      if (key === 'navCollapsed') throw new Error('storage refused')
      realSetItem.call(this, key, value)
    })
    try {
      await mount(await createOnboardingMember('MEMBER', confirmed), '/dashboard')
      const heading = await screen.findByRole('button', { name: 'Your teams and groups' })
      expect(heading).toHaveAttribute('aria-expanded', 'true')
      await userEvent.click(heading)
      expect(heading).toHaveAttribute('aria-expanded', 'false')
    } finally {
      setItem.mockRestore()
    }
  })

  it('opens the account menu with profile, settings, theme and sign out', async () => {
    const vol = await createVolunteer(confirmed)
    await mount(vol, '/dashboard')
    let menu = await openAccountMenu(vol.name)
    expect(within(menu).getByRole('menuitem', { name: 'My profile' })).toHaveAttribute(
      'href',
      `/volunteers/${vol.id}`,
    )
    expect(within(menu).queryByRole('menuitem', { name: 'View as a volunteer' })).toBeNull()
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Dark mode' }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Light mode' }))
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')

    // A link closes it; so do Escape and a click elsewhere.
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Settings' }))
    expect(screen.queryByRole('menu')).toBeNull()
    await openAccountMenu(vol.name)
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    await openAccountMenu(vol.name)
    fireEvent.mouseDown(screen.getByText('page'))
    expect(screen.queryByRole('menu')).toBeNull()
    menu = await openAccountMenu(vol.name)
    fireEvent.mouseDown(within(menu).getByRole('menuitem', { name: 'Settings' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()

    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Sign out' }))
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/login'))
  })

  it('reports a bug from the sidebar, outside the account menu, and from More', async () => {
    const vol = await createMember(await chapterFor('UK'), confirmed)
    await mount(vol, '/dashboard')
    const menu = await openAccountMenu(vol.name)
    expect(within(menu).queryByRole('menuitem', { name: /Report a bug/ })).toBeNull()
    await userEvent.click(
      within(screen.getByRole('complementary')).getByRole('button', {
        name: 'Report a bug or idea',
      }),
    )
    const report = await screen.findByRole('dialog', { name: 'Report an issue' })
    // The open account menu closes behind it.
    expect(screen.queryByRole('menu')).toBeNull()
    await userEvent.click(within(report).getByLabelText('Close'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())

    await userEvent.click(within(tabs()).getByRole('button', { name: 'More' }))
    const sheet = screen.getByRole('dialog', { name: 'More' })
    await userEvent.click(
      within(sheet).getByRole('button', { name: 'Report a bug or give feedback' }),
    )
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    expect(await screen.findByRole('dialog', { name: 'Report an issue' })).toBeInTheDocument()
  })

  it('opens More with the rest of the nav and the account, and closes it every way', async () => {
    const coordinator = await createCoordinator(await chapterFor('UK'), confirmed)
    await mount(coordinator, '/dashboard')
    const more = within(await screen.findByRole('navigation', { name: 'Tabs' })).getByRole(
      'button',
      { name: 'More' },
    )
    await userEvent.click(more)
    let sheet = screen.getByRole('dialog', { name: 'More' })
    expect(document.body.style.overflow).toBe('hidden')
    expect(within(sheet).getByText('Coordinator')).toBeInTheDocument()
    const sheetNav = within(sheet).getByRole('navigation', { name: 'More' })
    expect(linkTexts(sheetNav)).toEqual(['Calls for volunteers', 'People', 'Calls you sent'])
    expect(within(sheet).getByRole('link', { name: 'My profile' })).toBeInTheDocument()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    expect(document.body.style.overflow).toBe('')

    await userEvent.click(more)
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()

    await userEvent.click(more)
    sheet = screen.getByRole('dialog', { name: 'More' })
    await userEvent.click(within(sheet).getByText('Coordinator'))
    expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument()
    fireEvent.click(sheet.parentElement!)
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()

    await userEvent.click(more)
    act(() => navigation.push('/coordinate'))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull())

    await userEvent.click(more)
    await userEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: 'Sign out' }),
    )
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/login'))
  })

  it('closes More when the window grows to the sidebar', async () => {
    await mount(await createMember(await chapterFor('UK'), confirmed), '/dashboard')
    const tabBar = await screen.findByRole('navigation', { name: 'Tabs' })
    await userEvent.click(within(tabBar).getByRole('button', { name: 'More' }))
    expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument()
    act(() => media.listeners.forEach((l) => l()))
    expect(screen.getByRole('dialog', { name: 'More' })).toBeInTheDocument()
    act(() => widen())
    expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull()
    expect(document.body.style.overflow).toBe('')
  })

  it("refreshes a lead's counts after an admin action, and not after others", async () => {
    const uk = await chapterFor('UK')
    const lead = await createChapterLead(uk, confirmed)
    const applicant = await createMember(uk, { approvalStatus: 'pending' })
    await mount(lead, '/dashboard')
    const applications = await within(
      await screen.findByRole('list', { name: `${uk.name} Lead & Deputies` }),
    ).findByRole('link', { name: /^Applications/ })
    await waitFor(() => expect(applications).toHaveTextContent(/waiting for you/))
    const before = Number(applications.textContent!.replace(/\D+/g, ''))

    await prisma.volunteer.update({
      where: { id: applicant.id },
      data: { approvalStatus: 'approved' },
    })
    const run = (mutationKey?: unknown[]) =>
      act(() =>
        new MutationObserver(queryClient, { mutationKey, mutationFn: async () => null }).mutate(),
      )
    await run([['projects', 'update'], { type: 'mutation' }])
    await run()
    expect(applications).toHaveTextContent(String(before))
    await run([['admin', 'applications', 'action'], { type: 'mutation' }])
    await waitFor(() => expect(applications).not.toHaveTextContent(`waiting for you: ${before}`))
  })

  it('prompts for a required action from the sidebar', async () => {
    const vol = await createVolunteer({ locationConfirmedAt: null })
    await mount(vol, '/teams')
    // The prompt opens by itself once; after that the sidebar's button opens it.
    await userEvent.click(await screen.findByRole('button', { name: 'Ask me later' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await userEvent.click(screen.getAllByRole('button', { name: /Confirm your location$/ })[0])
    expect(await screen.findByRole('dialog', { name: 'Confirm your location' })).toBeInTheDocument()
  })

  it('lets an admin switch to the volunteer view and back', async () => {
    const admin = await createAdmin(confirmed)
    await mount(admin, '/admin')
    let menu = await openAccountMenu(admin.name)
    const toVolunteer = within(menu).getByRole('menuitem', { name: 'View as a volunteer' })
    await userEvent.click(toVolunteer)
    // The menu stays open, the switch disabled, until the volunteer's view has loaded.
    expect(toVolunteer).toBeDisabled()
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(localStorage.getItem('viewAs')).toBe('volunteer')
    expect(navigation.push).toHaveBeenCalledWith('/dashboard')
    expect(
      await screen.findByRole('button', { name: /Viewing as a volunteer/ }),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Platform' })).toBeNull()

    menu = await openAccountMenu('Viewing as a volunteer')
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Back to the admin view' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(await screen.findByRole('button', { name: /Global admin/ })).toBeInTheDocument()
    expect(localStorage.getItem('viewAs')).toBeNull()
    expect(navigation.push).toHaveBeenCalledTimes(1)
  })
})
