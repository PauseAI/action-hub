import { describe, it, expect } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createMember,
  createVolunteer,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { navigation } from '@/test/next-navigation'
import { holdNextFetch } from '@/test/rpc-fetch'
import { fullText, renderApp } from '@/test/render'
import AdminChaptersPage from './page'
import AdminChapterPage from './[id]/page'

const pick = async (button: string, option: string) => {
  await userEvent.click(screen.getByRole('button', { name: button }))
  await userEvent.click(await screen.findByRole('option', { name: option }))
}
const chapterPage = (id: number) => (
  <AdminChapterPage params={Promise.resolve({ id: String(id) })} />
)

describe('national chapters list', () => {
  it('opens a chapter and places someone from the holding pool', async () => {
    const admin = await createAdmin()
    const existing = await createChapter()
    await createChapterLead(existing, { name: 'Lea Lead' })
    const waiting = await createVolunteer({ name: 'Wendy Waiting', country: 'Other' })
    await renderApp(<AdminChaptersPage />, { as: admin })

    expect(await screen.findByRole('link', { name: existing.name })).toHaveAttribute(
      'href',
      `/admin/chapters/${existing.id}`,
    )
    // The lead's badge joins the line once their role is looked up.
    const badge = await screen.findByTitle(`${existing.name} chapter lead`)
    expect(
      screen.getByText(fullText(`Led by Lea Lead${badge.textContent} · 0 deputies · 1 member`)),
    ).toBeInTheDocument()
    expect(await screen.findByText('Other', { exact: false })).toBeInTheDocument()

    await pick('Country', 'Kenya')
    await userEvent.click(screen.getByRole('button', { name: 'Open chapter' }))
    await screen.findByText('Kenya chapter opened')
    const kenya = await screen.findByRole('link', { name: 'Kenya' })
    expect(kenya).toBeInTheDocument()

    await pick(`Move ${waiting.name} to`, existing.name)
    await screen.findByText('Moved')
    await waitFor(async () =>
      expect(
        (await prisma.volunteer.findUniqueOrThrow({ where: { id: waiting.id } })).nationalChapterId,
      ).toBe(existing.id),
    )
  })

  it('says so when someone in a stale pool list is already in the chapter', async () => {
    const admin = await createAdmin()
    const chapter = await createChapter()
    const placed = await createVolunteer({ name: 'Pia Placed' })
    await renderApp(<AdminChaptersPage />, { as: admin })
    await screen.findByRole('button', { name: `Move ${placed.name} to` })
    await prisma.volunteer.update({
      where: { id: placed.id },
      data: { nationalChapterId: chapter.id },
    })

    await pick(`Move ${placed.name} to`, chapter.name)
    await screen.findByText('Already there')
    expect(screen.queryByText('Moved')).toBeNull()
  })

  it('searches and filters the holding pool', async () => {
    const admin = await createAdmin()
    const noCountry = await createVolunteer({ name: 'Noel Nocountry', country: null })
    const other = await createVolunteer({
      name: 'Olive Other',
      email: 'olive-other@example.com',
      country: 'Other',
    })
    await createVolunteer({ name: 'Remy Remote', country: 'Remote' })
    await renderApp(<AdminChaptersPage />, { as: admin })

    await screen.findByRole('link', { name: noCountry.name })
    await screen.findByRole('link', { name: other.name })

    await userEvent.type(screen.getByLabelText('Search'), other.email!)
    expect(screen.queryByRole('link', { name: noCountry.name })).toBeNull()
    await screen.findByRole('link', { name: other.name })

    await userEvent.clear(screen.getByLabelText('Search'))
    await userEvent.type(screen.getByLabelText('Search'), 'no volunteer has this name')
    await screen.findByText('Nothing matches.')

    await userEvent.clear(screen.getByLabelText('Search'))
    await pick('Country given at signup', 'No country given')
    await screen.findByRole('link', { name: noCountry.name })
    expect(screen.queryByRole('link', { name: other.name })).toBeNull()
  })

  it('reports a failed open', async () => {
    const admin = await createAdmin()
    await renderApp(<AdminChaptersPage />, { as: admin })
    await screen.findByRole('button', { name: 'Open chapter' })
    await pick('Country', 'Belgium')
    localStorage.setItem('authToken', 'stale')
    await userEvent.click(screen.getByRole('button', { name: 'Open chapter' }))
    await screen.findByText('Unauthorized')
  })

  it('turns away anyone but a global admin', async () => {
    await renderApp(<AdminChaptersPage />, { as: await createChapterLead(await createChapter()) })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=global-admin-only'),
    )
  })
})

describe('one chapter', () => {
  it('lets a global admin appoint a lead, move a member and invite a lead', async () => {
    const admin = await createAdmin()
    const chapter = await createChapter()
    const other = await createChapter()
    const ann = await createMember(chapter, { name: 'Ann' })
    const bob = await createMember(chapter, { name: 'Bob' })
    await renderApp(chapterPage(chapter.id), { as: admin })

    expect(
      await screen.findByRole('heading', { name: `${chapter.name} chapter` }),
    ).toBeInTheDocument()
    expect(screen.getByText('No lead yet.')).toBeInTheDocument()
    await pick('Appoint a lead', 'Ann')
    await screen.findByText('Ann now leads the chapter')
    await screen.findByRole('button', { name: 'Remove as lead' })
    await userEvent.click(screen.getByRole('button', { name: 'Remove as lead' }))
    await screen.findByText('The chapter has no lead now')

    await pick(`Move ${bob.name} to`, other.name)
    await screen.findByText('Moved')
    await waitFor(() => expect(screen.queryByRole('link', { name: 'Bob' })).toBeNull())

    await userEvent.type(screen.getByLabelText('Email address'), 'boss@example.com')
    await pick('Role', 'Lead')
    await userEvent.click(screen.getByRole('button', { name: 'Send invite' }))
    await screen.findByText('Invite sent for boss@example.com')
    expect(await screen.findByText(/boss@example.com · Lead/)).toBeInTheDocument()
    expect(emails.lastTo('boss@example.com')).toBeTruthy()
    void ann

    const history = screen.getByRole('heading', { name: 'History' }).parentElement!
    await waitFor(() =>
      expect(within(history).getAllByRole('listitem').length).toBeGreaterThanOrEqual(3),
    )
    expect(within(history).getByText(/made the lead: Ann/)).toBeInTheDocument()
  })

  it('lets a lead invite someone new, or ask for someone already in another chapter', async () => {
    const [mine, theirs] = [await createChapter(), await createChapter()]
    const lead = await createChapterLead(mine)
    await createMember(theirs, { name: 'Elsewhere Ed', email: 'ed@example.org' })
    await createMember(mine, { name: 'Ours Already', email: 'ours@example.org' })
    await renderApp(chapterPage(mine.id), { as: lead })
    const section = await screen.findByRole('region', { name: 'Invite someone to join' })
    const email = within(section).getByLabelText('Their email')

    await userEvent.type(email, 'fresh@example.org')
    await userEvent.click(within(section).getByRole('button', { name: 'Invite to join' }))
    await screen.findByText('Invite sent to fresh@example.org')
    expect(email).toHaveValue('')
    expect(emails.lastTo('fresh@example.org')).toBeTruthy()

    await userEvent.type(email, 'ours@example.org')
    await userEvent.click(within(section).getByRole('button', { name: 'Invite to join' }))
    await screen.findByText(`Ours Already is already a member of ${mine.name}`)

    await userEvent.clear(email)
    await userEvent.type(email, 'ed@example.org')
    await userEvent.click(within(section).getByRole('button', { name: 'Invite to join' }))
    expect(await within(section).findByRole('status')).toHaveTextContent(
      `Elsewhere Ed is already on Action Hub, in the ${theirs.name} chapter.`,
    )
    await userEvent.type(within(section).getByLabelText('Why (optional)'), 'Moved here')
    await userEvent.click(
      within(section).getByRole('button', { name: `Ask to bring Elsewhere Ed into ${mine.name}` }),
    )
    await screen.findByText(`Asked: ${mine.name}'s move for Elsewhere Ed is waiting for an answer`)
    expect(within(section).queryByRole('status')).toBeNull()
    // Editing the address puts the offer away.
    await userEvent.type(email, 'ed@example.org')
    await userEvent.click(within(section).getByRole('button', { name: 'Invite to join' }))
    await within(section).findByRole('status')
    await userEvent.type(email, 'x')
    expect(within(section).queryByRole('status')).toBeNull()
  })

  it('makes no offer from a reply for an address the field no longer holds', async () => {
    const [mine, theirs] = [await createChapter(), await createChapter()]
    await createMember(theirs, { name: 'Late Reply', email: 'late@example.org' })
    await renderApp(chapterPage(mine.id), { as: await createChapterLead(mine) })
    const section = await screen.findByRole('region', { name: 'Invite someone to join' })
    const email = within(section).getByLabelText('Their email')
    await userEvent.type(email, 'late@example.org')
    const release = holdNextFetch('chapterTransfers/inviteToChapter')
    await userEvent.click(within(section).getByRole('button', { name: 'Invite to join' }))
    await userEvent.type(email, '.uk')
    release()
    await screen.findByText(/Late Reply is already on Action Hub/)
    expect(within(section).queryByRole('status')).toBeNull()
  })

  it('names the holding pool for someone in it', async () => {
    const chapter = await createChapter()
    await createVolunteer({ name: 'Pool Pat', email: 'pat@example.org' })
    await renderApp(chapterPage(chapter.id), { as: await createChapterLead(chapter) })
    const section = await screen.findByRole('region', { name: 'Invite someone to join' })
    await userEvent.type(within(section).getByLabelText('Their email'), 'pat@example.org')
    await userEvent.click(within(section).getByRole('button', { name: 'Invite to join' }))
    expect(await within(section).findByRole('status')).toHaveTextContent(
      'Pool Pat is already on Action Hub, in the holding pool.',
    )
  })

  it('tells two same-named members apart by email when appointing a lead', async () => {
    const admin = await createAdmin()
    const chapter = await createChapter()
    await createMember(chapter, { name: 'Sam Twin', email: 'sam-old@example.com' })
    const current = await createMember(chapter, { name: 'Sam Twin', email: 'sam-new@example.com' })
    await createMember(chapter, { name: 'Nell Noemail', email: null })
    await createMember(chapter, {
      name: 'Sam Twin',
      email: 'sam-marked@example.com',
      duplicateOfId: current.id,
    })
    await renderApp(chapterPage(chapter.id), { as: admin })

    expect(await screen.findByText(/sam-old@example.com/)).toBeInTheDocument()
    expect(screen.getByText(/sam-marked@example.com · duplicate of Sam Twin/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Appoint a lead' }))
    // A marked duplicate is not offered.
    await userEvent.type(screen.getByRole('searchbox', { name: 'Appoint a lead' }), 'sam-marked')
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    await userEvent.clear(screen.getByRole('searchbox', { name: 'Appoint a lead' }))
    await userEvent.type(screen.getByRole('searchbox', { name: 'Appoint a lead' }), 'sam-new')
    const options = await screen.findAllByRole('option')
    expect(options).toHaveLength(1)
    await userEvent.click(options[0]!)
    await screen.findByText('Sam Twin now leads the chapter')
    await waitFor(async () =>
      expect(
        (await prisma.nationalChapter.findUniqueOrThrow({ where: { id: chapter.id } })).leadId,
      ).toBe(current.id),
    )
    expect(screen.getByRole('link', { name: 'Nell Noemail' }).parentElement).toHaveTextContent(
      /^Nell Noemail$/,
    )
  })

  it('lets the lead run deputies and invites, and shows a deputy the chapter read-only', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter, { name: 'Lea' })
    const mo = await createMember(chapter, { name: 'Mo' })
    const deputy = await createChapterDeputy(chapter, { name: 'Dee' })
    await renderApp(chapterPage(chapter.id), { as: lead })

    await screen.findByRole('heading', { name: `${chapter.name} chapter` })
    expect(screen.queryByRole('button', { name: 'Appoint a lead' })).toBeNull()
    expect(screen.queryByRole('button', { name: `Move ${mo.name} to` })).toBeNull()
    await pick('Appoint a deputy', 'Mo')
    await screen.findByText('Mo is now a deputy')
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Dee as deputy' }))
    await screen.findByText('Deputy removed')

    await userEvent.type(screen.getByLabelText('Email address'), 'helper@example.com')
    expect(screen.queryByRole('button', { name: 'Role' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Send invite' }))
    await userEvent.click(
      await screen.findByRole('button', { name: 'Cancel invite to helper@example.com' }),
    )
    await screen.findByText('Invite revoked')
    void deputy
  })

  it('shows a deputy the chapter without the staff controls', async () => {
    const chapter = await createChapter()
    const deputy = await createChapterDeputy(chapter, { name: 'Dee' })
    await createMember(chapter, { name: 'Mo' })
    await renderApp(chapterPage(chapter.id), { as: deputy })
    await screen.findByRole('link', { name: 'Mo' })
    expect(screen.queryByRole('button', { name: 'Appoint a deputy' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Invite by email' })).toBeNull()
    expect(screen.getByRole('link', { name: 'Admin' })).toHaveAttribute('href', '/admin')
  })

  it('says so when the chapter is not one the viewer runs', async () => {
    const lead = await createChapterLead(await createChapter())
    await renderApp(chapterPage((await createChapter()).id), { as: lead })
    expect(await screen.findByRole('heading', { name: 'Chapter not found' })).toBeInTheDocument()
  })

  it('reports a failed appointment', async () => {
    const admin = await createAdmin()
    const chapter = await createChapter()
    await createMember(chapter, { name: 'Ann' })
    await renderApp(chapterPage(chapter.id), { as: admin })
    await screen.findByRole('heading', { name: `${chapter.name} chapter` })
    localStorage.setItem('authToken', 'stale')
    await pick('Appoint a lead', 'Ann')
    await screen.findByText('Unauthorized')
  })

  it('does nothing when the placeholder "Move to…" option is picked', async () => {
    const admin = await createAdmin()
    const chapter = await createChapter()
    const member = await createMember(chapter, { name: 'Mo' })
    await renderApp(chapterPage(chapter.id), { as: admin })
    await screen.findByRole('link', { name: 'Mo' })
    await pick('Move Mo to', 'Move to…')
    expect(screen.queryByText('Moved')).toBeNull()
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: member.id } })).nationalChapterId,
    ).toBe(chapter.id)
  })
})
