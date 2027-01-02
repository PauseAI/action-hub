import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Volunteer } from '@/generated/prisma/client'
import {
  OPPORTUNITIES_OPEN_TO_CHAPTERS,
  setOpportunitiesOpenToChapters,
} from '@/lib/opportunities-launch'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapterDeputy,
  createChapterLead,
  createMember,
  createOpportunity,
} from '@/test/factories'
import { globalAdminEmail } from '@/test/admin-emails'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { queryClient, shouldRetry } from '@/lib/query-client'
import { orpc } from '@/lib/orpc'
import { failNextFetch } from '@/test/rpc-fetch'
import { clientAs } from '@/test/rpc'
import EditOpportunityPage from './[id]/edit/page'
import OpportunityPage from './[id]/page'
import NewOpportunityPage from './new/page'
import OpportunitiesPage from './page'
import SuggestOpportunityPage from './suggest/page'

const inDays = (days: number) =>
  new Date(new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10))

let ireland: Awaited<ReturnType<typeof chapterFor>>
let admin: Volunteer
let lead: Volunteer
let deputy: Volunteer

beforeAll(async () => {
  ireland = await chapterFor('Ireland')
  admin = await createAdmin()
  lead = await createChapterLead(ireland, { name: 'Irish Lead' })
  deputy = await createChapterDeputy(ireland)
})

beforeEach(() => setOpportunitiesOpenToChapters(true))
afterEach(() => setOpportunitiesOpenToChapters(OPPORTUNITIES_OPEN_TO_CHAPTERS))

const forCountry = (country: string, overrides: Parameters<typeof createOpportunity>[0] = {}) =>
  createOpportunity({
    allChapters: false,
    countries: { create: [{ countryCode: country }] },
    ...overrides,
  } as Parameters<typeof createOpportunity>[0])

const card = async (title: string) =>
  (await screen.findByRole('link', { name: title })).closest('li') as HTMLElement

const page = (id: number | string) => <OpportunityPage params={Promise.resolve({ id: `${id}` })} />
const editPage = (id: number | string) => (
  <EditOpportunityPage params={Promise.resolve({ id: `${id}` })} />
)

/** Chooses an option of one of the list's dropdowns. */
const pick = async (dropdown: string, option: string) => {
  await userEvent.click(screen.getByRole('button', { name: dropdown }))
  await userEvent.click(await screen.findByRole('option', { name: option }))
}

describe('the list', () => {
  it("puts a lead's own country first, and folds other countries away", async () => {
    await forCountry('Ireland', { title: 'Irish consultation', actionDeadline: inDays(3) })
    await createOpportunity({ title: 'Day of action', importance: 'HIGH' })
    await forCountry('France', { title: 'French election' })
    await renderApp(<OpportunitiesPage />, { as: lead })

    const own = await card('Irish consultation')
    expect(own.closest('section')).toHaveAccessibleName('For Ireland')
    expect(within(own).getByText('3 days left')).toBeInTheDocument()
    const all = await card('Day of action')
    expect(all.closest('section')).toHaveAccessibleName('For all chapters')
    expect(within(all).getByText('Important')).toBeInTheDocument()
    expect(within(all).getByText('Date to be confirmed')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Add an opportunity' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: "Your country's profile" })).toHaveAttribute(
      'href',
      '/opportunities/countries',
    )

    expect(screen.queryByRole('link', { name: 'French election' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /for other countries/ }))
    expect((await card('French election')).closest('section')).toHaveAccessibleName(
      'For other countries and PauseAI Global',
    )
  })

  it('takes an answer in one click, moves it to done, and takes it back', async () => {
    const o = await forCountry('Ireland', { title: 'One click' })
    await prisma.opportunityResponse.create({ data: { opportunityId: o.id, status: 'DOING' } })
    await renderApp(<OpportunitiesPage />, { as: lead })
    const item = await card('One click')
    expect(within(item).getByText('Also doing this: PauseAI Global')).toBeInTheDocument()

    await userEvent.click(within(item).getByRole('button', { name: /^We're doing this/ }))
    await userEvent.click(await within(item).findByRole('button', { name: /^Mark as done/ }))
    expect(await within(item).findByText('Done')).toBeInTheDocument()
    await userEvent.click(within(item).getByRole('button', { name: /^Take back answer/ }))
    expect(await within(item).findByRole('button', { name: /^Not for us/ })).toBeInTheDocument()
    const versions = await prisma.opportunityResponse.findMany({
      where: { opportunityId: o.id, nationalChapterId: ireland.id },
      orderBy: { id: 'asc' },
    })
    expect(versions.map((v) => v.status)).toEqual(['DOING', 'DONE', 'WITHDRAWN'])
  })

  it('shows the latest answer when a colleague got in first', async () => {
    const o = await forCountry('Ireland', { title: 'Two at once' })
    await renderApp(<OpportunitiesPage />, { as: lead })
    const item = await card('Two at once')
    await clientAs(deputy).opportunities.answer({
      opportunityId: o.id,
      chapterId: ireland.id,
      basedOn: null,
      status: 'NOT_FOR_US',
    })
    await userEvent.click(within(item).getByRole('button', { name: /^We're doing this/ }))
    expect(await screen.findByText(/Someone else has just changed this answer/)).toBeInTheDocument()
    await within(item).findByRole('button', { name: /^Take back answer/ })
    expect(within(item).getByText('Not for us')).toBeInTheDocument()
  })

  it('shows a global admin one list, what nobody has picked up, and past ones', async () => {
    await forCountry('France', { title: 'Free and due', actionDeadline: inDays(5) })
    await forCountry('France', { title: 'Free, far off', actionDeadline: inDays(90) })
    const taken = await forCountry('France', { title: 'Taken', actionDeadline: inDays(5) })
    await prisma.opportunityResponse.create({ data: { opportunityId: taken.id, status: 'DOING' } })
    await forCountry('France', { title: 'Over', actionDeadline: inDays(-5) })
    await renderApp(<OpportunitiesPage />, { as: admin })

    expect((await card('Free, far off')).closest('section')).toHaveAccessibleName(
      'Most urgent and important first',
    )
    expect(screen.getByRole('link', { name: 'Add an opportunity' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show more filters' }))
    await pick('Urgency', 'Urgent')
    await pick("Who's on it", 'Nobody yet')
    expect(await card('Free and due')).toBeInTheDocument()
    for (const title of ['Free, far off', 'Taken']) {
      expect(screen.queryByRole('link', { name: title })).not.toBeInTheDocument()
    }
    await userEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
    expect(screen.queryByRole('list', { name: 'Filters on' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Past' }))
    const over = await card('Over')
    expect(over.closest('section')).toHaveAccessibleName('Latest first')
    expect(within(over).getByText('Nobody took this on')).toBeInTheDocument()
  })

  it('leaves out a heading with nothing under it', async () => {
    await prisma.opportunity.deleteMany()
    await forCountry('France', { title: 'Only elsewhere' })
    await renderApp(<OpportunitiesPage />, { as: lead })
    await screen.findByRole('button', { name: 'Show 1 for other countries and PauseAI Global' })
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument()
  })

  it('says when one is for PauseAI Global, with no country of its own', async () => {
    await createOpportunity({ title: 'UN consultation', allChapters: false, level: 'GLOBAL' })
    await renderApp(<OpportunitiesPage />, { as: lead })
    await userEvent.click(
      await screen.findByRole('button', { name: /for other countries and PauseAI Global$/ }),
    )
    expect(within(await card('UN consultation')).getByText('PauseAI Global')).toBeInTheDocument()
  })

  it('shows comment moments to a global admin in a section of their own, and new ones as new', async () => {
    await createOpportunity({
      title: 'In the news',
      type: 'MEDIA',
      level: 'GLOBAL',
      allChapters: false,
    })
    await createOpportunity({ title: 'Suggested', confirmedAt: null })
    await renderApp(<OpportunitiesPage />, { as: admin })
    const moment = await card('In the news')
    expect(moment.closest('section')).toHaveAccessibleName('Comment moments')
    expect(within(moment).getByText('New')).toBeInTheDocument()
    expect(screen.getAllByRole('link', { name: 'In the news' })).toHaveLength(1)
    const suggested = await card('Suggested')
    expect(within(suggested).getByText('Waiting to be confirmed')).toBeInTheDocument()
  })

  it('says there is nothing for a chapter when all there is are comment moments', async () => {
    await prisma.opportunity.deleteMany()
    await createOpportunity({ type: 'MEDIA', level: 'GLOBAL', allChapters: false })
    const both = await createChapterLead(await chapterFor('Italy'), {
      isAdmin: true,
      email: globalAdminEmail(402),
    })
    await renderApp(<OpportunitiesPage />, { as: both })
    expect(await screen.findByText('Nothing here right now')).toBeInTheDocument()
  })

  it('says so when there is nothing', async () => {
    await prisma.opportunity.deleteMany()
    await renderApp(<OpportunitiesPage />, { as: lead })
    expect(await screen.findByText('Nothing here right now')).toBeInTheDocument()
  })

  it('shows a global admin who runs a chapter both what its lead sees and the whole list', async () => {
    setOpportunitiesOpenToChapters(false)
    const spain = await chapterFor('Spain')
    const both = await createChapterLead(spain, { isAdmin: true, email: globalAdminEmail(401) })
    await forCountry('Spain', { title: 'Spanish hearing', actionDeadline: inDays(9) })
    await createOpportunity({ title: 'Everyone, sooner', actionDeadline: inDays(2) })
    await renderApp(<OpportunitiesPage />, { as: both })

    const own = await card('Spanish hearing')
    expect(own.closest('section')).toHaveAccessibleName('For Spain')
    expect(
      within(own)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(["Spain's answer"])
    await userEvent.click(screen.getByRole('checkbox', { name: "See PauseAI Global's view" }))
    const all = await card('Spanish hearing')
    await userEvent.click(within(all).getByRole('button', { name: /^More about/ }))
    expect(all.closest('section')).toHaveAccessibleName('Most urgent and important first')
    expect(
      within(all)
        .getAllByRole('group')
        .map((g) => g.getAttribute('aria-label')),
    ).toEqual(["PauseAI Global's answer"])
    const titles = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(titles.indexOf('Everyone, sooner')).toBeLessThan(titles.indexOf('Spanish hearing'))
  })

  it('turns a lead away before chapters have it', async () => {
    setOpportunitiesOpenToChapters(false)
    await renderApp(<OpportunitiesPage />, { as: lead })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=opportunities'),
    )
  })

  it('turns a member away', async () => {
    await renderApp(<OpportunitiesPage />, { as: await createMember(ireland) })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=no-access'),
    )
  })
})

describe('suggesting one', () => {
  it('goes from a lead to PauseAI Global, who confirms it', async () => {
    const page1 = await renderApp(<OpportunitiesPage />, { as: lead })
    expect(await screen.findByRole('link', { name: 'Suggest an opportunity' })).toHaveAttribute(
      'href',
      '/opportunities/suggest',
    )
    page1.unmount()
    const form = await renderApp(<SuggestOpportunityPage />, { as: lead })
    await userEvent.type(await screen.findByLabelText(/^Title/), 'Local hearing')
    await userEvent.type(screen.getByLabelText(/^What it is/), 'Made up')
    // What PauseAI Global decides is not asked.
    expect(screen.queryByLabelText('Importance')).not.toBeInTheDocument()
    failNextFetch('opportunities/suggest')
    await userEvent.click(screen.getByRole('button', { name: 'Send suggestion' }))
    await screen.findByRole('alert')
    await userEvent.click(screen.getByRole('button', { name: 'Send suggestion' }))
    await waitFor(() => expect(navigation.push).toHaveBeenCalled())
    form.unmount()

    const { id } = await prisma.opportunity.findFirstOrThrow({ where: { title: 'Local hearing' } })
    queryClient.clear()
    window.history.replaceState(null, '', '/')
    const list = await renderApp(<OpportunitiesPage />, { as: admin })
    const row = await card('Local hearing')
    expect(row.closest('section')).toHaveAccessibleName('Suggestions to check')
    expect(screen.getAllByRole('link', { name: 'Local hearing' })).toHaveLength(1)
    list.unmount()

    await renderApp(page(id), { as: admin })
    expect(await screen.findByText(`Suggested by ${ireland.name}`)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Confirm' }))
    await screen.findByText('Everyone with Opportunities can now see it')
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument(),
    )
  })

  it('waits above everything else, whatever its date and whichever view someone has', async () => {
    const both = await createChapterLead(await chapterFor('Kenya'), {
      isAdmin: true,
      email: globalAdminEmail(403),
    })
    await forCountry('Ireland', {
      title: 'Overdue hearing',
      confirmedAt: null,
      suggestedByChapterId: ireland.id,
      actionDeadline: inDays(-2),
    })
    await renderApp(<OpportunitiesPage />, { as: both })
    expect((await card('Overdue hearing')).closest('section')).toHaveAccessibleName(
      'Suggestions to check',
    )
    await userEvent.click(screen.getByRole('tab', { name: 'Past' }))
    await waitFor(() =>
      expect(screen.queryByRole('link', { name: 'Overdue hearing' })).not.toBeInTheDocument(),
    )
  })

  it('can be turned down, which deletes it', async () => {
    const o = await forCountry('Ireland', {
      title: 'Not for us',
      confirmedAt: null,
      suggestedByChapterId: ireland.id,
    })
    await renderApp(page(o.id), { as: admin })
    await userEvent.click(await screen.findByRole('button', { name: 'Delete suggestion' }))
    const remove = async () =>
      userEvent.click(
        within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }),
      )
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    )
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Delete suggestion' }))
    failNextFetch('admin/opportunities/deleteSuggestion')
    await remove()
    await screen.findByRole('alert')
    await remove()
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/opportunities'))
    expect(await prisma.opportunity.count({ where: { id: o.id } })).toBe(0)
  })

  it('is not offered to someone who runs no chapter, and its own chapter cannot confirm it', async () => {
    const form = await renderApp(<SuggestOpportunityPage />, { as: admin })
    expect(await screen.findByText('Suggestions come from chapters')).toBeInTheDocument()
    form.unmount()
    const o = await forCountry('Ireland', {
      title: 'Ours',
      confirmedAt: null,
      suggestedByChapterId: ireland.id,
    })
    await renderApp(page(o.id), { as: lead })
    expect(await screen.findByText('Waiting to be confirmed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Confirm' })).not.toBeInTheDocument()
  })
})

describe('finding one in the list', () => {
  const shown = () => screen.queryAllByRole('heading', { level: 3 }).map((h) => h.textContent)

  beforeEach(async () => {
    await prisma.opportunity.deleteMany()
    const taken = await forCountry('France', {
      title: 'French summit',
      type: 'CONFERENCE',
      actionDeadline: inDays(40),
      createdAt: new Date('2020-01-01'),
    })
    await prisma.opportunityResponse.createMany({
      data: [
        { opportunityId: taken.id, status: 'DOING' },
        { opportunityId: taken.id, nationalChapterId: ireland.id, status: 'DONE' },
      ],
    })
    await createOpportunity({
      title: 'UN survey',
      allChapters: false,
      level: 'GLOBAL',
      summary: 'The survey asks about safety',
      importance: 'HIGH',
      countries: {
        create: ['Ireland', 'France', 'Spain', 'Italy'].map((countryCode) => ({ countryCode })),
      },
    } as Parameters<typeof createOpportunity>[0])
    await forCountry('Ireland', { title: 'Irish vote', type: 'ELECTION' })
  })

  it('narrows a compact list, says how many match, and clears in one press', async () => {
    await renderApp(<OpportunitiesPage />, { as: admin })
    const summit = await card('French summit')
    expect(screen.getByText('3 opportunities')).toBeInTheDocument()
    expect(within(summit).getByText('Doing: PauseAI Global. Done: Ireland')).toBeInTheDocument()
    expect(within(summit).getByText(/^Act by/)).toBeInTheDocument()
    const survey = await card('UN survey')
    expect(within(survey).getByText('France, Ireland and 2 more')).toBeInTheDocument()
    expect(within(survey).getByText('Nobody yet')).toBeInTheDocument()
    expect(within(survey).getByText('No date')).toBeInTheDocument()

    // The rest is behind a click.
    expect(within(survey).queryByText(/asks about safety/)).not.toBeInTheDocument()
    expect(within(survey).queryByRole('group')).not.toBeInTheDocument()
    await userEvent.click(within(survey).getByRole('button', { name: 'More about UN survey' }))
    expect(within(survey).getByText(/asks about safety/)).toBeInTheDocument()
    await userEvent.click(within(survey).getByRole('button', { name: /^We're doing this/ }))
    expect(await within(survey).findByText('Doing: PauseAI Global')).toBeInTheDocument()
    await userEvent.click(within(survey).getByRole('button', { name: 'Less about UN survey' }))
    expect(within(survey).queryByText(/asks about safety/)).not.toBeInTheDocument()

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), 'survey safety')
    await waitFor(() => expect(shown()).toEqual(['UN survey']))
    expect(screen.getByText('1 of 3 match')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show more filters' }))
    await pick('Type', 'Election')
    expect(await screen.findByText('Nothing matches')).toBeInTheDocument()
    expect(window.location.search).toBe('?q=survey+safety&type=ELECTION')
    await userEvent.click(screen.getAllByRole('button', { name: 'Clear filters' })[0])
    await waitFor(() => expect(shown()).toHaveLength(3))
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('')
    expect(window.location.search).toBe('')
  })

  it('sorts by next date and by newest', async () => {
    await renderApp(<OpportunitiesPage />, { as: admin })
    await card('French summit')
    expect(shown()[0]).toBe('UN survey')
    await pick('Sort by', 'Next date')
    expect(shown()[0]).toBe('French summit')
    expect(screen.getByRole('region', { name: 'Soonest first' })).toBeInTheDocument()
    await pick('Sort by: Next date', 'Newest added')
    expect(shown().at(-1)).toBe('French summit')
    expect(screen.getByRole('region', { name: 'Newest first' })).toBeInTheDocument()
  })

  it('opens as its address says, and is where an opportunity leads back to', async () => {
    window.history.replaceState(null, '', '/opportunities?where=EUROPE&type=CONFERENCE')
    const list = await renderApp(<OpportunitiesPage />, { as: admin })
    await card('French summit')
    expect(shown()).toEqual(['French summit'])
    // The filters used most are always there; the rest are a click away, and say how many are on.
    expect(screen.getByRole('button', { name: 'Country or region: Europe' })).toHaveTextContent(
      'Europe',
    )
    expect(screen.queryByRole('button', { name: /^Type/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show more filters (1)' }))
    expect(screen.getByRole('button', { name: 'Type: Conference or summit' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Hide more filters (1)' }))
    expect(screen.queryByRole('button', { name: /^Type/ })).not.toBeInTheDocument()
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove filter: Type, Conference or summit' }),
    )
    expect(window.location.search).toBe('?where=EUROPE')
    expect(shown()).toHaveLength(3)
    list.unmount()
    const o = await prisma.opportunity.findFirstOrThrow({ where: { title: 'French summit' } })
    await renderApp(page(o.id), { as: admin })
    expect(await screen.findByRole('link', { name: '← All opportunities' })).toHaveAttribute(
      'href',
      '/opportunities?where=EUROPE',
    )
  })

  it("keeps a lead's groups, and opens other countries' when looking for something", async () => {
    await renderApp(<OpportunitiesPage />, { as: lead })
    const own = await card('Irish vote')
    expect(own.closest('section')).toHaveAccessibleName('For Ireland')
    expect(screen.queryByRole('button', { name: 'Guide' })).not.toBeInTheDocument()
    expect(screen.queryByText('French summit')).not.toBeInTheDocument()
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search' }), 'summit')
    expect((await card('French summit')).closest('section')).toHaveAccessibleName(
      'For other countries and PauseAI Global',
    )
    expect(screen.queryByRole('button', { name: /for other countries/ })).not.toBeInTheDocument()
    expect(screen.queryByText('Irish vote')).not.toBeInTheDocument()
  })

  it('has every filter in one sheet for a phone, which says how many it will show', async () => {
    await renderApp(<OpportunitiesPage />, { as: admin })
    await card('French summit')
    await userEvent.click(screen.getByRole('button', { name: 'Show filters' }))
    const sheet = screen.getByRole('dialog', { name: 'Filters' })
    const open = (name: string) => userEvent.click(within(sheet).getByRole('button', { name }))
    expect(within(sheet).getByRole('button', { name: 'Show 3 results' })).toBeInTheDocument()
    await open('Type')
    await userEvent.click(screen.getByRole('option', { name: 'Election' }))
    expect(within(sheet).getByRole('button', { name: 'Show 1 result' })).toBeInTheDocument()
    // Escape closes an open list before it closes the sheet.
    await open('When')
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(sheet).toBeInTheDocument()
    await open('Clear filters')
    await open('Show 3 results')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show filters' })).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Show filters' }))
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('shows everything again when the menu leads back to the plain list', async () => {
    window.history.replaceState(null, '', '/opportunities?q=summit&type=CONFERENCE')
    await renderApp(<OpportunitiesPage />, { as: admin })
    await card('French summit')
    expect(shown()).toEqual(['French summit'])
    // As a link to the page one is already on does: the address changes, the page stays.
    act(() => navigation.push('/opportunities'))
    await waitFor(() => expect(shown()).toHaveLength(3))
    expect(screen.getByRole('searchbox', { name: 'Search' })).toHaveValue('')
  })

  it("keeps a lead's own view when a link asks for PauseAI Global's", async () => {
    window.history.replaceState(null, '', '/opportunities?as=global')
    await renderApp(<OpportunitiesPage />, { as: lead })
    const own = await card('Irish vote')
    expect(own.closest('section')).toHaveAccessibleName('For Ireland')
    expect(within(own).getByRole('button', { name: /^We're doing this/ })).toBeInTheDocument()
  })

  it('groups the list, and opens a ready-made view with one choice', async () => {
    await prisma.opportunity.updateMany({
      where: { title: 'Irish vote' },
      data: { importance: 'HIGH' },
    })
    window.history.replaceState(null, '', '/opportunities?as=global')
    await renderApp(<OpportunitiesPage />, { as: admin })
    await card('French summit')
    await pick('Group by', 'By region')
    const europe = await screen.findByRole('region', { name: 'Europe' })
    expect(within(europe).getAllByRole('heading', { level: 3 })).toHaveLength(3)

    await pick('Views', 'Outcomes')
    expect(window.location.search).toBe('?show=all&group=outcome&as=global')
    const done = await screen.findByRole('region', { name: 'Done' })
    expect(within(done).getByRole('link', { name: 'French summit' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'All' })).toHaveAttribute('aria-selected', 'true')
    await pick('Views', 'Chapters to nudge')
    await waitFor(() => expect(window.location.search).toBe('?who=nudge&as=global'))
    expect((await card('Irish vote')).closest('section')).toHaveAccessibleName(
      'Most urgent and important first',
    )
    expect(shown()).toEqual(['Irish vote'])
  })

  it('ignores a grouping and views in a chapter’s own list', async () => {
    window.history.replaceState(null, '', '/opportunities?group=region')
    await renderApp(<OpportunitiesPage />, { as: lead })
    expect((await card('Irish vote')).closest('section')).toHaveAccessibleName('For Ireland')
    expect(screen.queryByRole('button', { name: 'Views' })).not.toBeInTheDocument()
  })

  it('finds by guide for whoever runs Opportunities', async () => {
    await prisma.opportunity.updateMany({
      where: { title: 'Irish vote' },
      data: { guide: 'Steps' },
    })
    await renderApp(<OpportunitiesPage />, { as: admin })
    await card('Irish vote')
    await userEvent.click(screen.getByRole('button', { name: 'Show more filters' }))
    await pick('Guide', 'Has a guide')
    expect(shown()).toEqual(['Irish vote'])
  })
})

describe('an opportunity', () => {
  it('shows everything about it, and who is on it with their notes', async () => {
    const o = await forCountry('Ireland', {
      title: 'Full one',
      summary: 'The ministry wants views.',
      suggestedAction: 'Send two pages',
      guide: '## First\n\n- [ ] Read the draft',
      sourceUrl: 'https://example.org/consultation',
      outcomeNote: 'They replied',
      eventStart: inDays(-3),
      accessPoints: ['UN', 'PARLIAMENT'],
      sharedDraftUrl: 'https://example.org/draft',
    })
    await renderApp(page(o.id), { as: lead })
    expect(await screen.findByRole('heading', { name: 'Full one' })).toBeInTheDocument()
    expect(screen.getByText('Past')).toBeInTheDocument()
    expect(screen.getByText('Send two pages')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'First' })).toBeInTheDocument()
    expect(screen.getByText('They replied')).toBeInTheDocument()
    expect(screen.getByText('Ways in: UN system, National parliament')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open the draft to share or adapt' })).toHaveAttribute(
      'href',
      'https://example.org/draft',
    )
    expect(screen.getByRole('link', { name: 'Read the source' })).toHaveAttribute(
      'href',
      'https://example.org/consultation',
    )
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'History of answers' }))
    expect(await screen.findByText('No answers so far.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /^We're doing this/ }))
    await userEvent.type(await screen.findByLabelText('Note for other chapters'), 'With a partner')
    await userEvent.type(screen.getByLabelText('Link to what you sent'), 'https://example.org/sent')
    await userEvent.click(screen.getByRole('button', { name: 'Save note and link' }))
    const answers = await screen.findByRole('list', { name: 'Answers' })
    expect(await within(answers).findByText('With a partner')).toBeInTheDocument()
    expect(within(answers).getByRole('link', { name: 'What they sent' })).toHaveAttribute(
      'href',
      'https://example.org/sent',
    )
    const history = await screen.findByRole('list', { name: 'History of answers' })
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(2))
    expect(within(history).getAllByText(/Irish Lead/)).toHaveLength(2)
  })

  it('lets a chapter do it with its region, and says a shared draft is coming', async () => {
    const o = await forCountry('Ireland', { title: 'Together', sharedDraftPlanned: true })
    await renderApp(page(o.id), { as: lead })
    expect(await screen.findByText(/PauseAI is writing a draft/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /^Doing it with our region/ }))
    await screen.findByRole('button', { name: /^Mark as done/ })
    expect(screen.getAllByText('Doing it with the region').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /^Doing it with our region/ })).toBeNull()
  })

  it('lets a global admin answer for PauseAI Global', async () => {
    const o = await forCountry('France', { title: 'For Global' })
    await renderApp(page(o.id), { as: admin })
    const group = await screen.findByRole('group', { name: "PauseAI Global's answer" })
    await userEvent.click(within(group).getByRole('button', { name: /^Not for us/ }))
    await within(group).findByRole('button', { name: /^Take back answer/ })
    expect(
      await prisma.opportunityResponse.findFirst({ where: { opportunityId: o.id } }),
    ).toMatchObject({ nationalChapterId: null, status: 'NOT_FOR_US' })
  })

  it('says when there is no such one', async () => {
    await renderApp(page(987654), { as: lead })
    expect(await screen.findByText('Opportunity not found')).toBeInTheDocument()
  })
})

describe('a note', () => {
  it('stays when the answer moves to done, on the page and in what others read', async () => {
    const o = await forCountry('Ireland', { title: 'Keeps its note' })
    await clientAs(lead).opportunities.answer({
      opportunityId: o.id,
      chapterId: ireland.id,
      basedOn: null,
      status: 'DOING',
      note: 'With a partner',
    })
    await renderApp(page(o.id), { as: lead })
    await userEvent.click(await screen.findByRole('button', { name: /^Mark as done/ }))
    await screen.findByText('Your answer is saved')
    const { responses } = await clientAs(lead).opportunities.getById({ id: o.id })
    expect(responses).toMatchObject([{ status: 'DONE', note: 'With a partner' }])
  })

  it('keeps what was typed when a colleague changes the answer meanwhile', async () => {
    const o = await forCountry('Ireland', { title: 'Typing' })
    const answer = { opportunityId: o.id, chapterId: ireland.id } as const
    await clientAs(lead).opportunities.answer({ ...answer, basedOn: null, status: 'DOING' })
    await renderApp(page(o.id), { as: lead })
    const box = () => screen.findByLabelText('Note for other chapters')
    await userEvent.type(await box(), 'A long note')
    const [{ id: basedOn }] = (await clientAs(deputy).opportunities.getById({ id: o.id })).responses
    await clientAs(deputy).opportunities.answer({ ...answer, basedOn, status: 'DONE' })

    await userEvent.click(screen.getByRole('button', { name: 'Save note and link' }))
    await screen.findByText(/Someone else has just changed this answer/)
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: /^Mark as done/ })).not.toBeInTheDocument(),
    )
    expect(await box()).toHaveValue('A long note')
    await userEvent.click(screen.getByRole('button', { name: 'Save note and link' }))
    const answers = screen.getByRole('list', { name: 'Answers' })
    expect(await within(answers).findByText('A long note')).toBeInTheDocument()
  })
})

describe('changing an answer on the page', () => {
  const answering = async (title: string) => {
    const o = await forCountry('Ireland', { title })
    const answer = { opportunityId: o.id, chapterId: ireland.id } as const
    const current = async () =>
      (await clientAs(deputy).opportunities.getById({ id: o.id })).responses[0]
    await clientAs(lead).opportunities.answer({
      ...answer,
      basedOn: null,
      status: 'DOING',
      note: 'Old note',
    })
    await renderApp(page(o.id), { as: lead })
    await screen.findByLabelText('Note for other chapters')
    return { answer, current }
  }

  it("saves a link without undoing a colleague's change to the note", async () => {
    const { answer, current } = await answering('Two fields')
    const link = screen.getByLabelText('Link to what you sent')
    await userEvent.type(link, 'https://example.org/sent')
    const { id: basedOn } = await current()
    await clientAs(deputy).opportunities.answer({
      ...answer,
      basedOn,
      status: 'DOING',
      note: 'New note',
    })
    await act(() => queryClient.refetchQueries({ queryKey: orpc.opportunities.key() }))
    await waitFor(() =>
      expect(screen.getByLabelText('Note for other chapters')).toHaveValue('New note'),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Save note and link' }))
    await screen.findByText('Your answer is saved')
    expect(await current()).toMatchObject({ note: 'New note', link: 'https://example.org/sent' })
  })

  it('saves what was typed along with a new status, and can go back from the region', async () => {
    const { current } = await answering('Both at once')
    await userEvent.click(screen.getByRole('button', { name: /^Doing it with our region/ }))
    await userEvent.click(await screen.findByRole('button', { name: /^We're doing this/ }))
    await screen.findByRole('button', { name: /^Doing it with our region/ })
    expect(await current()).toMatchObject({ status: 'DOING', note: 'Old note' })
    await userEvent.type(screen.getByLabelText('Link to what you sent'), 'https://example.org/sent')
    await userEvent.click(screen.getByRole('button', { name: /^Mark as done/ }))
    await waitFor(async () =>
      expect(await current()).toMatchObject({
        status: 'DONE',
        note: 'Old note',
        link: 'https://example.org/sent',
      }),
    )
  })
})

describe('adding and editing', () => {
  it('adds one with its countries and dates, and opens it', async () => {
    await renderApp(<NewOpportunityPage />, { as: admin })
    await userEvent.type(await screen.findByLabelText('Title'), 'Added here')
    await userEvent.type(screen.getByLabelText('What it is and why it matters'), 'It matters')
    await userEvent.selectOptions(screen.getByLabelText('Type'), 'Election')
    await userEvent.type(screen.getByLabelText('Act by'), '2030-02-12')

    await userEvent.click(screen.getByRole('button', { name: 'Add opportunity' }))
    expect(await screen.findByText(/Choose a country/)).toBeInTheDocument()

    for (const country of ['France', 'Ireland']) {
      await userEvent.click(screen.getByRole('button', { name: 'Add a country' }))
      await userEvent.click(await screen.findByRole('option', { name: country }))
    }
    await userEvent.click(screen.getByRole('button', { name: 'Remove France' }))
    await userEvent.click(screen.getByLabelText('For all chapters'))
    await userEvent.click(screen.getByLabelText('Needs no guide'))
    await userEvent.click(screen.getByLabelText(/PauseAI is writing a draft/))
    await userEvent.click(screen.getByText('Ways in', { selector: 'summary' }))
    for (const point of ['UN system', 'EU institutions', 'ASEAN', 'ASEAN']) {
      await userEvent.click(screen.getByLabelText(point))
    }
    expect(screen.getByText('Ways in (2 chosen)', { selector: 'summary' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Add opportunity' }))
    await waitFor(() => expect(navigation.push).toHaveBeenCalled())
    // The page being opened takes a moment, when a second click would add it twice.
    expect(screen.getByRole('button', { name: 'Add opportunity' })).toBeDisabled()
    const added = await prisma.opportunity.findFirstOrThrow({
      where: { title: 'Added here' },
      include: { countries: true },
    })
    expect(navigation.push).toHaveBeenCalledWith(`/opportunities/${added.id}`)
    expect(added).toMatchObject({
      type: 'ELECTION',
      allChapters: true,
      noGuideNeeded: true,
      sharedDraftPlanned: true,
      accessPoints: ['EU', 'UN'],
      actionDeadline: new Date('2030-02-12'),
      eventStart: null,
      countries: [{ countryCode: 'Ireland' }],
    })
  })

  it("saves what changed and leaves a colleague's edit alone", async () => {
    const o = await forCountry('Ireland', { title: 'Before', suggestedAction: 'Old step' })
    await renderApp(editPage(o.id), { as: admin })
    const title = await screen.findByLabelText('Title')
    await prisma.opportunity.update({ where: { id: o.id }, data: { suggestedAction: 'New step' } })
    // As coming back to the tab does.
    await act(() => queryClient.refetchQueries({ queryKey: orpc.opportunities.key() }))
    await userEvent.clear(title)
    await userEvent.type(title, 'After')
    await userEvent.type(screen.getByLabelText('What came of it'), 'A meeting')

    failNextFetch('admin/opportunities/update')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByRole('alert')
    expect(navigation.push).not.toHaveBeenCalled()

    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(`/opportunities/${o.id}`))
    expect(await prisma.opportunity.findUnique({ where: { id: o.id } })).toMatchObject({
      title: 'After',
      suggestedAction: 'New step',
      outcomeNote: 'A meeting',
    })
  })

  it('says when there is nothing to edit, and turns a lead away', async () => {
    const { unmount } = await renderApp(editPage(987654), { as: admin })
    expect(await screen.findByText('Opportunity not found')).toBeInTheDocument()
    unmount()
    await renderApp(<NewOpportunityPage />, { as: lead })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=opportunities'),
    )
  })
})

describe('when something cannot be fetched', () => {
  // Without the wait between attempts.
  const retry = (value: false | typeof shouldRetry) =>
    queryClient.setDefaultOptions({ queries: { retry: value } })
  afterEach(() => retry(shouldRetry))

  it('says so rather than that there is nothing, and tries again', async () => {
    retry(false)
    const o = await forCountry('Ireland', { title: 'Hard to reach' })

    failNextFetch('opportunities/list')
    const list = await renderApp(<OpportunitiesPage />, { as: lead })
    expect(await screen.findByText(/Could not load opportunities/)).toBeInTheDocument()
    expect(screen.queryByText('Nothing here right now')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await card('Hard to reach')).toBeInTheDocument()
    list.unmount()

    failNextFetch('opportunities/getById')
    const detail = await renderApp(page(o.id), { as: lead })
    expect(await screen.findByText(/Could not load this opportunity/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    failNextFetch('opportunities/answerHistory')
    await userEvent.click(await screen.findByRole('button', { name: 'History of answers' }))
    expect(await screen.findByText(/Could not load the history/)).toBeInTheDocument()
    detail.unmount()

    queryClient.clear()
    failNextFetch('opportunities/getById')
    await renderApp(editPage(o.id), { as: admin })
    expect(await screen.findByText(/Could not load this opportunity/)).toBeInTheDocument()
  })
})
