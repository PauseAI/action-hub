import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { NationalChapter } from '@/generated/prisma/client'
import { orpc } from '@/lib/orpc'
import { prisma } from '@/lib/prisma'
import { queryClient } from '@/lib/query-client'
import { quarterKey, reportQuarters } from '@/lib/quarters'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createMember,
} from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import ChapterReportsPage from './page'
import ChapterReportPage from './[quarter]/page'

let chapter: NationalChapter
/** After Q3's deadline, before the end of Q4. */
const NOW = new Date('2026-12-10T12:00:00Z')
const quarters = reportQuarters(NOW)
const inProgress = quarters[0]
const ended = quarters[1]

const home = () => <ChapterReportsPage params={Promise.resolve({ id: String(chapter.id) })} />
const report = (quarter = quarterKey(ended)) => (
  <ChapterReportPage params={Promise.resolve({ id: String(chapter.id), quarter })} />
)
const reportRow = () =>
  prisma.chapterReport.findFirst({ where: { nationalChapterId: chapter.id, ...ended } })
/** Whether the browser would ask before leaving the page. */
const asksBeforeLeaving = () => {
  const unload = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(unload)
  return unload.defaultPrevented
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  chapter = await createChapter({ createdAt: new Date('2026-01-01T00:00:00Z') })
})
afterEach(() => {
  vi.useRealTimers()
})

describe("a chapter's plan and reports", () => {
  it('offers a lead a plan to start and a report for each quarter', async () => {
    await renderApp(home(), { as: await createChapterLead(chapter) })
    expect(await screen.findByRole('link', { name: 'Start plan' })).toHaveAttribute(
      'href',
      `/admin/chapters/${chapter.id}/plan/edit`,
    )
    expect(screen.getByRole('link', { name: `${chapter.name} chapter` })).toBeInTheDocument()
    const list = within(screen.getByRole('list'))
    expect(list.getAllByRole('link')).toHaveLength(quarters.length)
    expect(list.getAllByText(/^Due /)).toHaveLength(quarters.length)
    expect(list.getAllByText('Late: not started').length).toBeGreaterThan(0)
  })

  it('shows a global admin what there is to read', async () => {
    const admin = await createAdmin()
    const { unmount } = await renderApp(home(), { as: admin })
    expect(await screen.findByText('None published yet.')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /plan$/ })).toBeNull()
    unmount()

    const lead = await createChapterLead(chapter, { name: 'Lea Lead' })
    await prisma.chapterPlan.create({
      data: {
        nationalChapterId: chapter.id,
        missionFit: 'Here',
        updatedById: lead.id,
        publishedAt: NOW,
      },
    })
    await prisma.chapterReport.create({
      data: { nationalChapterId: chapter.id, ...inProgress, submittedAt: new Date() },
    })
    await renderApp(home(), { as: admin })
    expect(await screen.findByRole('link', { name: 'Open plan' })).toBeInTheDocument()
    expect(await screen.findByText(/^Published .* by Lea Lead\.$/)).toBeInTheDocument()
    expect(screen.getByText('Submitted')).toBeInTheDocument()
  })

  it('says when a draft is under way', async () => {
    await prisma.chapterPlan.create({
      data: { nationalChapterId: chapter.id, missionFit: 'Not ready' },
    })
    await renderApp(home(), { as: await createChapterDeputy(chapter) })
    expect(await screen.findByText(/^None published yet\. Draft last saved /)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open plan' })).toBeInTheDocument()
  })

  it('still leads to the history of a plan since cleared', async () => {
    await prisma.chapterPlan.create({
      data: { nationalChapterId: chapter.id, publishedAt: NOW },
    })
    await renderApp(home(), { as: await createChapterLead(chapter) })
    expect(await screen.findByText('No current plan.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Open plan' })).toBeInTheDocument()
  })
})

describe('who may open the pages', () => {
  it("turns a member away, and shows another chapter's lead nothing", async () => {
    await prisma.chapterReport.create({
      data: { nationalChapterId: chapter.id, ...ended, wentWell: 'Secret win' },
    })
    const member = await createMember(chapter)
    const otherLead = await createChapterLead(await createChapter())
    for (const page of [home, report]) {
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

describe('the report form', () => {
  it('saves a draft, submits it, and takes a correction', async () => {
    await renderApp(report(), { as: await createChapterLead(chapter, { name: 'Lea Lead' }) })
    expect(await screen.findByText('Late: not started')).toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('Total attendees'), '80')
    await userEvent.click(screen.getByRole('checkbox', { name: 'Total attendees is an estimate' }))
    await userEvent.type(screen.getByLabelText('Media hits'), '0')
    await userEvent.type(screen.getByLabelText('What went well'), 'A march')
    await userEvent.click(screen.getByRole('button', { name: 'Save draft' }))
    expect(await screen.findByText('Report saved')).toBeInTheDocument()
    expect(await screen.findByText('Late: draft')).toBeInTheDocument()
    expect(await reportRow()).toMatchObject({
      attendees: 80,
      mediaHits: 0,
      publicEvents: null,
      estimated: ['attendees'],
      wentWell: 'A march',
      submittedAt: null,
    })

    await userEvent.click(screen.getByRole('checkbox', { name: 'Total attendees is an estimate' }))
    await userEvent.click(screen.getByRole('button', { name: 'Submit report' }))
    expect(await screen.findByText('Report submitted')).toBeInTheDocument()
    expect(await screen.findByText(/^Submitted .* by Lea Lead$/)).toBeInTheDocument()
    expect(await reportRow()).toMatchObject({ estimated: [], submittedAt: expect.any(Date) })

    vi.setSystemTime(new Date('2026-12-11T12:00:00Z'))
    await userEvent.clear(screen.getByLabelText('Total attendees'))
    await userEvent.type(screen.getByLabelText('Total attendees'), '85')
    await userEvent.click(await screen.findByRole('button', { name: 'Save changes' }))
    expect(await screen.findByText(/, last edited /)).toBeInTheDocument()
    expect(await reportRow()).toMatchObject({ attendees: 85, submittedAt: expect.any(Date) })
    expect(screen.queryByRole('button', { name: 'Submit report' })).toBeNull()
  })

  it('keeps the reporting guidance folded away until asked for', async () => {
    await renderApp(report(), { as: await createChapterLead(chapter) })
    const summary = await screen.findByText('How to report well')
    const guidance = summary.closest('details')!
    expect(guidance).not.toHaveAttribute('open')
    await userEvent.click(summary)
    expect(guidance).toHaveAttribute('open')
    expect(within(guidance).getByText(/used in public only as totals/)).toBeVisible()
  })

  it('offers only a draft until the quarter ends', async () => {
    await renderApp(report(quarterKey(inProgress)), { as: await createChapterLead(chapter) })
    expect(await screen.findByText(/^This quarter has not ended yet/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save draft' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Submit report' })).toBeNull()
  })

  it('keeps what was typed when a refetch fails, and asks before a link leaves it', async () => {
    await renderApp(report(), { as: await createChapterLead(chapter) })
    await userEvent.type(await screen.findByLabelText('What went well'), 'A march')
    failNextFetch('admin/chapterReports/report')
    await act(() =>
      queryClient.refetchQueries({ queryKey: orpc.admin.chapterReports.report.key() }),
    )
    expect(screen.getByLabelText('What went well')).toHaveValue('A march')

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const back = screen.getByRole('link', { name: 'Plan and reports' })
    const followed = (init?: MouseEventInit) => fireEvent.click(back, init)
    expect(followed()).toBe(false)
    expect(confirm).toHaveBeenCalledOnce()
    followed({ ctrlKey: true })
    expect(confirm).toHaveBeenCalledOnce()
    confirm.mockReturnValue(true)
    followed()
    expect(confirm).toHaveBeenCalledTimes(2)
    confirm.mockRestore()
  })

  it('says when it could not load', async () => {
    failNextFetch('admin/chapterReports/report')
    await renderApp(report(), { as: await createChapterLead(chapter) })
    expect(
      await screen.findByRole('heading', { name: 'This page could not load' }),
    ).toBeInTheDocument()
  })

  it('counts estimates put back as they were as no change', async () => {
    await prisma.chapterReport.create({
      data: {
        nationalChapterId: chapter.id,
        ...ended,
        attendees: 80,
        mediaHits: 2,
        estimated: ['attendees', 'mediaHits'],
      },
    })
    await renderApp(report(), { as: await createChapterLead(chapter) })
    const attendees = await screen.findByRole('checkbox', {
      name: 'Total attendees is an estimate',
    })
    await userEvent.click(attendees)
    expect(asksBeforeLeaving()).toBe(true)
    await userEvent.click(attendees)
    expect(attendees).toBeChecked()
    expect(asksBeforeLeaving()).toBe(false)
  })

  it('saves a draft, never submits, when Enter is pressed in a field', async () => {
    await renderApp(report(), { as: await createChapterLead(chapter) })
    await userEvent.type(await screen.findByLabelText('Media hits'), '4{Enter}')
    expect(await screen.findByText('Report saved')).toBeInTheDocument()
    expect(await reportRow()).toMatchObject({ mediaHits: 4, submittedAt: null })
  })

  it('will not submit a report that says nothing', async () => {
    await renderApp(report(), { as: await createChapterLead(chapter) })
    await userEvent.click(await screen.findByRole('button', { name: 'Submit report' }))
    expect(
      await screen.findByText('Answer at least one question before submitting'),
    ).toBeInTheDocument()
    expect(await reportRow()).toBeNull()
  })

  it('is read, not filled in, by a global admin', async () => {
    await prisma.chapterReport.create({
      data: {
        nationalChapterId: chapter.id,
        ...ended,
        attendees: 80,
        mediaHits: 0,
        estimated: ['attendees'],
        wentWell: 'A march',
      },
    })
    const admin = await createAdmin()
    const { unmount } = await renderApp(report(quarterKey(ended)), { as: admin })
    expect(await screen.findByText('80 (estimate)')).toBeInTheDocument()
    expect(screen.getByText('0')).toBeInTheDocument()
    expect(screen.getAllByText('Not given')).toHaveLength(7)
    expect(screen.getByText('A march')).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    unmount()
    await renderApp(report(quarterKey(inProgress)), { as: admin })
    expect(await screen.findAllByText('Not given')).toHaveLength(9)
  })
})
