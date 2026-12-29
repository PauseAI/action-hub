import { beforeEach, describe, it, expect } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NationalChapter, Prisma } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { queryClient } from '@/lib/query-client'
import { createAdmin, createChapter, createChapterLead, createMember } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import ChapterPlanPage from './page'
import EditPlanPage from './edit/page'
import PlanVersionPage from './versions/[version]/page'

let chapter: NationalChapter
const params = () => Promise.resolve({ id: String(chapter.id) })
const read = () => <ChapterPlanPage params={params()} />
const edit = () => <EditPlanPage params={params()} />
const version = (id: number) => (
  <PlanVersionPage params={Promise.resolve({ id: String(chapter.id), version: String(id) })} />
)
const MARCH = new Date('2026-03-03T12:00:00Z')
const JUNE = new Date('2026-06-03T12:00:00Z')
const savePlan = (data: Partial<Prisma.ChapterPlanUncheckedCreateInput>) =>
  prisma.chapterPlan.create({ data: { nationalChapterId: chapter.id, ...data } })
const plans = () =>
  prisma.chapterPlan.findMany({
    where: { nationalChapterId: chapter.id },
    orderBy: { id: 'asc' },
  })
const button = (name: string) => screen.getByRole('button', { name })
/** Whether the browser would ask before leaving the page. */
const asksBeforeLeaving = () => {
  const unload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(unload)
  return unload.defaultPrevented
}

beforeEach(async () => {
  chapter = await createChapter()
})

describe('reading a plan', () => {
  it('shows the current version, the draft under way and the history', async () => {
    const lead = await createChapterLead(chapter, { name: 'Lea Lead' })
    const by = { updatedById: lead.id }
    const first = await savePlan({ ...by, missionFit: 'Old', publishedAt: MARCH })
    await savePlan({
      ...by,
      missionFit: 'Summit host',
      countryContext: 'One\nTwo',
      publishedAt: JUNE,
    })
    const draft = await savePlan({ ...by, missionFit: 'Not ready' })
    await renderApp(read(), { as: lead })

    expect(await screen.findByText('Summit host')).toBeInTheDocument()
    expect(screen.getByText('Published 3 June 2026 by Lea Lead.')).toBeInTheDocument()
    expect(screen.getByText(/One\s+Two/)).toHaveClass('whitespace-pre-line')
    expect(screen.getAllByText('Not answered')).toHaveLength(7)
    expect(screen.queryByText('Not ready')).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    const base = `/admin/chapters/${chapter.id}/plan`
    expect(screen.getByRole('link', { name: 'Read the draft' })).toHaveAttribute(
      'href',
      `${base}/versions/${draft.id}`,
    )
    expect(screen.getByRole('link', { name: 'Edit draft' })).toHaveAttribute('href', `${base}/edit`)
    const history = within(screen.getByRole('list', { name: 'History' }))
    expect(history.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      expect.stringMatching(/^3 June 2026 at \d+:00 by Lea Lead · Current$/),
      expect.stringMatching(/^3 March 2026 at \d+:00 by Lea Lead$/),
    ])
    expect(history.getByRole('link', { name: /March/ })).toHaveAttribute(
      'href',
      `${base}/versions/${first.id}`,
    )
  })

  it('offers a lead an empty one to edit, and a global admin nothing', async () => {
    const { unmount } = await renderApp(read(), { as: await createChapterLead(chapter) })
    expect(await screen.findByText('None published yet.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Edit' })).toBeInTheDocument()
    unmount()
    queryClient.clear()
    const admin = await createAdmin()
    const asAdmin = await renderApp(read(), { as: admin })
    expect(await screen.findByText('None published yet.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Edit' })).toBeNull()
    asAdmin.unmount()
    await renderApp(edit(), { as: admin })
    expect(await screen.findByText(/^Only the chapter's lead and deputies/)).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('says when the last version published was empty, and keeps the history', async () => {
    await savePlan({ missionFit: 'Old', publishedAt: MARCH })
    await savePlan({ publishedAt: JUNE })
    await renderApp(read(), { as: await createAdmin() })
    expect(await screen.findByText(/^No current plan: the last version/)).toBeInTheDocument()
    expect(screen.queryByText('Not answered')).toBeNull()
    expect(within(screen.getByRole('list', { name: 'History' })).getAllByRole('link')).toHaveLength(
      2,
    )
  })

  it('has no page for an address naming no version', async () => {
    const admin = await createAdmin()
    for (const id of [NaN, 2 ** 40, 999_999]) {
      const { unmount } = await renderApp(version(id), { as: admin })
      expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
      unmount()
    }
  })

  it('opens a past version, and the draft, to a global admin', async () => {
    const past = await savePlan({ missionFit: 'Old', publishedAt: MARCH })
    const draft = await savePlan({ missionFit: 'Not ready' })
    const admin = await createAdmin()
    const { unmount } = await renderApp(version(past.id), { as: admin })
    expect(await screen.findByText('Published 3 March 2026.')).toBeInTheDocument()
    expect(screen.getByText('Old')).toBeInTheDocument()
    unmount()
    await renderApp(version(draft.id), { as: admin })
    expect(await screen.findByText(/^Not published\. Last saved /)).toBeInTheDocument()
    expect(screen.getByText('Not ready')).toBeInTheDocument()
  })
})

describe('editing a plan', () => {
  it('saves a draft as often as asked, then publishes it once confirmed', async () => {
    await renderApp(edit(), { as: await createChapterLead(chapter, { name: 'Lea Lead' }) })
    expect(await screen.findByText('No draft yet.')).toBeInTheDocument()
    expect(button('Save draft')).toBeDisabled()
    expect(button('Publish changes')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Discard draft' })).toBeNull()

    await userEvent.type(screen.getByLabelText('Why this country'), 'Summit host')
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Country context' }),
      '- Coalition{Enter}- Election',
    )
    expect(screen.getByText('11 of 1000 characters')).toBeInTheDocument()
    expect(asksBeforeLeaving()).toBe(true)
    await userEvent.click(button('Save draft'))
    expect(await screen.findByText(/^Draft last saved .* by Lea Lead\.$/)).toBeInTheDocument()
    expect(asksBeforeLeaving()).toBe(false)
    await userEvent.type(screen.getByLabelText('Assumptions to test'), 'Many')
    await userEvent.click(button('Save draft'))
    await waitFor(async () =>
      expect(await plans()).toMatchObject([
        {
          missionFit: 'Summit host',
          countryContext: '- Coalition\n- Election',
          assumptions: 'Many',
          publishedAt: null,
        },
      ]),
    )

    await waitFor(() => expect(button('Publish changes')).toBeEnabled())
    await userEvent.click(button('Publish changes'))
    const dialog = within(await screen.findByRole('dialog', { name: 'Publish these changes?' }))
    expect(dialog.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Why this country: added',
      'Country context: added',
      'Assumptions to test: added',
    ])
    await userEvent.click(dialog.getByRole('button', { name: 'Cancel' }))
    expect((await plans())[0].publishedAt).toBeNull()
    expect(screen.getByLabelText('Why this country')).toBeEnabled()
    await userEvent.click(button('Publish changes'))
    await userEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    expect(await screen.findByText('Plan published')).toBeInTheDocument()
    // The page stays until the next one replaces it, with nothing left to press.
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(button('Publish changes')).toBeDisabled()
    expect(button('Save draft')).toBeDisabled()
    expect(navigation.push).toHaveBeenCalledWith(`/admin/chapters/${chapter.id}/plan`)
    expect(await plans()).toMatchObject([{ publishedAt: expect.any(Date) }])
  })

  it('publishes straight from the current plan, listing only what changed', async () => {
    await savePlan({ missionFit: 'Host', risks: 'Apathy', publishedAt: MARCH })
    await renderApp(edit(), { as: await createChapterLead(chapter) })
    expect(await screen.findByText(/^No draft yet\. You are starting from the plan/)).toBeVisible()
    expect(screen.getByText(/the same as the published plan\.$/)).toBeInTheDocument()
    const fit = screen.getByLabelText('Why this country')
    await userEvent.type(fit, '  ')
    expect(button('Publish changes')).toBeDisabled()
    await userEvent.type(fit, 'again')
    await userEvent.clear(screen.getByLabelText('What could block progress'))
    await userEvent.click(button('Publish changes'))
    const dialog = within(await screen.findByRole('dialog'))
    expect(dialog.getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Why this country: changed',
      'What could block progress: cleared',
    ])
    await userEvent.click(dialog.getByRole('button', { name: 'Publish' }))
    expect(await screen.findByText('Plan published')).toBeInTheDocument()
    expect(await plans()).toMatchObject([
      { missionFit: 'Host', risks: 'Apathy', publishedAt: MARCH },
      { missionFit: 'Host  again', risks: null, publishedAt: expect.any(Date) },
    ])
  })

  it('discards a draft only once confirmed', async () => {
    await savePlan({ missionFit: 'Host', publishedAt: MARCH })
    await savePlan({ missionFit: 'Not ready' })
    await renderApp(edit(), { as: await createChapterLead(chapter) })
    expect(await screen.findByLabelText('Why this country')).toHaveValue('Not ready')
    await userEvent.click(button('Discard draft'))
    const dialog = () => within(screen.getByRole('dialog', { name: 'Discard this draft?' }))
    await userEvent.click(dialog().getByRole('button', { name: 'Cancel' }))
    expect(await plans()).toHaveLength(2)
    await userEvent.click(button('Discard draft'))
    await userEvent.click(dialog().getByRole('button', { name: 'Discard draft' }))
    expect(await screen.findByText('Draft discarded')).toBeInTheDocument()
    expect(navigation.push).toHaveBeenCalledWith(`/admin/chapters/${chapter.id}/plan`)
    expect(await plans()).toMatchObject([{ missionFit: 'Host' }])
  })

  it('keeps what was typed when someone else saved first', async () => {
    await renderApp(edit(), { as: await createChapterLead(chapter) })
    await userEvent.type(await screen.findByLabelText('Why this country'), 'Mine')
    await savePlan({ missionFit: 'Theirs' })
    await userEvent.click(button('Publish changes'))
    await userEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    expect(await screen.findByText(/^Someone else saved this/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByLabelText('Why this country')).toHaveValue('Mine')
    expect(await plans()).toMatchObject([{ missionFit: 'Theirs', publishedAt: null }])
  })
})

describe('who may open a plan', () => {
  it("turns a member away, and shows another chapter's lead nothing", async () => {
    const past = await savePlan({ risks: 'Secret risk', publishedAt: MARCH })
    const draft = await savePlan({ risks: 'Secret draft' })
    const member = await createMember(chapter)
    const otherLead = await createChapterLead(await createChapter())
    for (const page of [read, edit, () => version(past.id), () => version(draft.id)]) {
      const asMember = await renderApp(page(), { as: member })
      await waitFor(() =>
        expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=no-access'),
      )
      expect(asMember.container.textContent).toBe('')
      asMember.unmount()
      navigation.replace.mockClear()

      const asOther = await renderApp(page(), { as: otherLead })
      expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeInTheDocument()
      expect(asOther.container).not.toHaveTextContent(/Secret/)
      expect(asOther.container).not.toHaveTextContent(chapter.name)
      asOther.unmount()
    }
  })
})
