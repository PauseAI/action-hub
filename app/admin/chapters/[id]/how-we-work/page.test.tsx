import { beforeEach, describe, it, expect } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NationalChapter } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { createAdmin, createChapter, createChapterLead, createMember } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import ChapterTools from '@/components/ChapterTools'
import HowWeWorkPage from './page'

let chapter: NationalChapter
const page = () => <HowWeWorkPage params={Promise.resolve({ id: String(chapter.id) })} />
const rows = () =>
  prisma.chapterTool.findMany({
    where: { nationalChapterId: chapter.id },
    orderBy: { purpose: 'asc' },
  })
const group = async (name: string) => within(await screen.findByRole('group', { name }))
const choose = async (name: string, tool: string) =>
  userEvent.selectOptions((await group(name)).getByLabelText('What you use'), tool)
const save = () => userEvent.click(screen.getByRole('button', { name: 'Save' }))

beforeEach(async () => {
  chapter = await createChapter()
})

describe('the how we work form', () => {
  it('asks for what goes with each tool, and saves it', async () => {
    await renderApp(page(), { as: await createChapterLead(chapter, { name: 'Lea Lead' }) })
    expect(await screen.findByText('Not filled in yet.')).toBeInTheDocument()
    expect(screen.queryByLabelText(/^Link/)).toBeNull()

    await choose('Chat', 'Signal')
    expect((await group('Chat')).queryByLabelText(/^Link/)).toBeNull()
    await userEvent.type((await group('Chat')).getByLabelText(/^Note/), 'One per city')
    await choose('Events', 'Nothing yet')
    expect((await group('Events')).queryByLabelText(/^Link/)).toBeNull()
    await choose('Website', 'Other')
    await userEvent.type((await group('Website')).getByLabelText('Its name'), 'Hugo')
    await userEvent.type((await group('Website')).getByLabelText(/^Link/), 'https://example.org')
    await save()
    expect(await screen.findByText('Saved how you work')).toBeInTheDocument()
    expect(await rows()).toMatchObject([
      { purpose: 'chat', tool: 'signal', note: 'One per city', link: null },
      { purpose: 'events', tool: 'nothing_yet' },
      { purpose: 'website', tool: 'other', otherName: 'Hugo', link: 'https://example.org' },
    ])
    expect(await screen.findByText(/^Last updated .* by Lea Lead\.$/)).toBeInTheDocument()
  })

  it('says beside the field what is wrong, and saves nothing until it is right', async () => {
    await renderApp(page(), { as: await createChapterLead(chapter) })
    await choose('Events', 'Luma')
    const link = (await group('Events')).getByLabelText(/^Link/)
    await userEvent.type(link, 'https://chat.whatsapp.com/abc')
    await save()
    expect(link).toBeInvalid()
    expect(link).toHaveFocus()
    expect(link).toHaveAccessibleDescription(
      'Leave out invite links, as anyone who has one can join',
    )
    expect(await rows()).toEqual([])
    await userEvent.clear(link)
    await save()
    expect(await screen.findByText('Saved how you work')).toBeInTheDocument()
    expect(link).toBeValid()
  })

  it('ignores what was typed in a field since hidden', async () => {
    await renderApp(page(), { as: await createChapterLead(chapter) })
    await choose('Events', 'Other')
    await userEvent.type((await group('Events')).getByLabelText('Its name'), 'discord.gg/abc')
    await userEvent.type((await group('Events')).getByLabelText(/^Link/), 'lu.ma/x')
    await choose('Events', 'Nothing yet')
    await save()
    expect(await screen.findByText('Saved how you work')).toBeInTheDocument()
    expect(await rows()).toMatchObject([{ tool: 'nothing_yet', otherName: null, link: null }])
  })

  it('asks again for a tool since dropped from the list', async () => {
    await prisma.chapterTool.create({
      data: { nationalChapterId: chapter.id, purpose: 'chat', tool: 'icq' },
    })
    await renderApp(page(), { as: await createChapterLead(chapter) })
    expect((await group('Chat')).getByLabelText('What you use')).toHaveValue('')
    await choose('Events', 'Luma')
    await save()
    expect(await screen.findByText('Saved how you work')).toBeInTheDocument()
  })

  it('keeps what was typed when someone else saved first', async () => {
    await renderApp(page(), { as: await createChapterLead(chapter) })
    await choose('Chat', 'Signal')
    await prisma.chapterTool.create({
      data: { nationalChapterId: chapter.id, purpose: 'chat', tool: 'slack' },
    })
    await save()
    expect(await screen.findByText(/^Someone else saved this/)).toBeInTheDocument()
    expect((await group('Chat')).getByLabelText('What you use')).toHaveValue('signal')
    expect(await rows()).toMatchObject([{ tool: 'slack' }])
  })
})

describe('who may see how a chapter works', () => {
  beforeEach(async () => {
    await prisma.chapterTool.createMany({
      data: [
        {
          nationalChapterId: chapter.id,
          purpose: 'documents',
          tool: 'google_drive',
          link: 'https://drive.example.org/x',
          note: 'Ask the lead',
        },
        { nationalChapterId: chapter.id, purpose: 'chat', tool: 'signal' },
      ],
    })
  })

  it('shows a global admin the answers, with nothing to fill in', async () => {
    await renderApp(page(), { as: await createAdmin() })
    expect(await screen.findByRole('link', { name: 'Google Drive' })).toHaveAttribute(
      'href',
      'https://drive.example.org/x',
    )
    expect(screen.getByText('Ask the lead')).toBeInTheDocument()
    expect(screen.getByText('Signal')).toBeInTheDocument()
    expect(screen.getAllByText('Not answered')).toHaveLength(5)
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.queryByRole('link', { name: /how we work$/ })).toBeNull()
  })

  it('offers the lead a way to change them from the chapter page', async () => {
    const lead = await createChapterLead(chapter)
    const { unmount } = await renderApp(<ChapterTools chapterId={chapter.id} />, { as: lead })
    expect(await screen.findByRole('link', { name: 'Update how we work' })).toHaveAttribute(
      'href',
      `/admin/chapters/${chapter.id}/how-we-work`,
    )
    unmount()
    const other = await createChapter()
    await renderApp(<ChapterTools chapterId={other.id} />, { as: await createChapterLead(other) })
    expect(await screen.findByRole('link', { name: 'Fill in how we work' })).toBeInTheDocument()
  })

  it('says on the chapter page when it could not load', async () => {
    failNextFetch('admin/chapterReports/tools')
    await renderApp(<ChapterTools chapterId={chapter.id} />, { as: await createAdmin() })
    expect(await screen.findByText(/^This could not load/)).toBeInTheDocument()
  })

  it("turns a member away, and shows another chapter's lead nothing", async () => {
    const asMember = await renderApp(page(), { as: await createMember(chapter) })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=no-access'),
    )
    expect(asMember.container.textContent).toBe('')
    asMember.unmount()
    const asOther = await renderApp(page(), { as: await createChapterLead(await createChapter()) })
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
    expect(asOther.container).not.toHaveTextContent('Ask the lead')
  })
})
