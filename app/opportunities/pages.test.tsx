import { beforeAll, describe, expect, it } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Volunteer } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapterDeputy,
  createChapterLead,
  createMember,
  createOpportunity,
} from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import { clientAs } from '@/test/rpc'
import EditOpportunityPage from './[id]/edit/page'
import OpportunityPage from './[id]/page'
import NewOpportunityPage from './new/page'
import OpportunitiesPage from './page'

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
    expect(within(all).getByText('High importance')).toBeInTheDocument()
    expect(within(all).getByText('Date to be confirmed')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Add an opportunity' })).not.toBeInTheDocument()

    expect(screen.queryByRole('link', { name: 'French election' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /for other countries/ }))
    expect((await card('French election')).closest('section')).toHaveAccessibleName(
      'For other countries',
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

    expect((await card('Free, far off')).closest('section')).toHaveAccessibleName('Soonest first')
    expect(screen.getByRole('link', { name: 'Add an opportunity' })).toBeInTheDocument()
    const show = async (option: string) => {
      await userEvent.click(screen.getByRole('button', { name: 'Show' }))
      await userEvent.click(await screen.findByRole('option', { name: option }))
    }
    await show('Due within 30 days, nobody on it')
    expect(await card('Free and due')).toBeInTheDocument()
    for (const title of ['Free, far off', 'Taken']) {
      expect(screen.queryByRole('link', { name: title })).not.toBeInTheDocument()
    }
    await show('Past')
    expect((await card('Over')).closest('section')).toHaveAccessibleName('Latest first')
  })

  it('leaves out a heading with nothing under it', async () => {
    await prisma.opportunity.deleteMany()
    await forCountry('France', { title: 'Only elsewhere' })
    await renderApp(<OpportunitiesPage />, { as: lead })
    await screen.findByRole('button', { name: 'Show 1 for other countries' })
    expect(screen.queryByRole('heading', { level: 2 })).not.toBeInTheDocument()
  })

  it('says so when there is nothing', async () => {
    await prisma.opportunity.deleteMany()
    await renderApp(<OpportunitiesPage />, { as: lead })
    expect(await screen.findByText('Nothing here right now')).toBeInTheDocument()
  })

  it('turns a member away', async () => {
    await renderApp(<OpportunitiesPage />, { as: await createMember(ireland) })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=no-access'),
    )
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
    })
    await renderApp(page(o.id), { as: lead })
    expect(await screen.findByRole('heading', { name: 'Full one' })).toBeInTheDocument()
    expect(screen.getByText('Past')).toBeInTheDocument()
    expect(screen.getByText('Send two pages')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'First' })).toBeInTheDocument()
    expect(screen.getByText('They replied')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Read the source' })).toHaveAttribute(
      'href',
      'https://example.org/consultation',
    )
    expect(screen.queryByRole('link', { name: 'Edit' })).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: 'History of answers' }))
    expect(await screen.findByText('No answers so far.')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /^We're doing this/ }))
    await userEvent.type(await screen.findByLabelText('Note for other chapters'), 'With a partner')
    await userEvent.click(screen.getByRole('button', { name: 'Save note' }))
    const answers = await screen.findByRole('list', { name: 'Answers' })
    expect(await within(answers).findByText('With a partner')).toBeInTheDocument()
    const history = await screen.findByRole('list', { name: 'History of answers' })
    await waitFor(() => expect(within(history).getAllByRole('listitem')).toHaveLength(2))
    expect(within(history).getAllByText(/Irish Lead/)).toHaveLength(2)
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
    await userEvent.click(screen.getByRole('button', { name: 'Add opportunity' }))
    await waitFor(() => expect(navigation.push).toHaveBeenCalled())
    const added = await prisma.opportunity.findFirstOrThrow({
      where: { title: 'Added here' },
      include: { countries: true },
    })
    expect(navigation.push).toHaveBeenCalledWith(`/opportunities/${added.id}`)
    expect(added).toMatchObject({
      type: 'ELECTION',
      allChapters: true,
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
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=global-admin-only'),
    )
  })
})
