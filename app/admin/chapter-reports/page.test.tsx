import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import { reportQuarters, quarterKey, quarterLabel } from '@/lib/quarters'
import { createAdmin, createChapter, createChapterLead } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { fullText, renderApp } from '@/test/render'
import { failNextFetch, holdNextFetch } from '@/test/rpc-fetch'
import ChapterReportsOverviewPage from './page'

const LONG_AGO = new Date('2026-01-01T00:00:00Z')
/** After Q3's deadline, before the end of Q4. */
const NOW = new Date('2026-12-10T12:00:00Z')

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})
afterEach(() => {
  vi.useRealTimers()
})

describe('the overview of plans and reports', () => {
  it('lists each chapter for the chosen quarter, its totals, and a CSV of it', async () => {
    const [q, earlier] = reportQuarters(NOW)
    const sent = await createChapter({ createdAt: LONG_AGO })
    const silent = await createChapter({ createdAt: LONG_AGO })
    await prisma.chapterReport.create({
      data: {
        nationalChapterId: sent.id,
        ...q,
        attendees: 1200,
        mediaHits: 0,
        estimated: ['attendees'],
        submittedAt: new Date(),
      },
    })
    await prisma.chapterPlan.create({
      data: { nationalChapterId: sent.id, missionFit: 'Here', publishedAt: LONG_AGO },
    })
    await prisma.chapterPlan.create({
      data: { nationalChapterId: silent.id, missionFit: 'Not ready' },
    })
    await renderApp(<ChapterReportsOverviewPage />, { as: await createAdmin() })

    // Nothing has been submitted for the quarter gathered by default.
    expect(await screen.findAllByText('not given')).toHaveLength(9)
    const pick = async (label: string) => {
      await userEvent.click(await screen.findByRole('button', { name: 'Quarter' }))
      await userEvent.click(await screen.findByRole('option', { name: label }))
    }
    await pick(quarterLabel(q))
    const row = async (name: string) =>
      within((await screen.findByRole('link', { name })).closest('li')!)
    expect(await (await row(sent.name)).findByText('Submitted')).toBeInTheDocument()
    expect((await row(sent.name)).getByText(/^Plan updated .* · Report sent /)).toBeInTheDocument()
    expect(
      (await row(silent.name)).getByText('No plan · Plan draft in progress'),
    ).toBeInTheDocument()
    expect(screen.getByRole('link', { name: sent.name })).toHaveAttribute(
      'href',
      `/admin/chapters/${sent.id}/reports`,
    )
    expect(screen.getByText(fullText('1,200from 1 chapter, part estimated'))).toBeInTheDocument()
    expect(screen.getByText(fullText('0from 1 chapter'))).toBeInTheDocument()

    let saved: { name: string; blob: Blob } | undefined
    const createObjectURL = vi.fn((blob: Blob) => {
      saved = { name: '', blob }
      return 'blob:csv'
    })
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() })
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved!.name = this.download
    })
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
    await waitFor(() => expect(saved?.name).toBe(`chapter-reports-${quarterKey(q)}.csv`))
    expect(await saved!.blob.text()).toContain(`${sent.name},${quarterKey(q)}`)
    click.mockRestore()

    const release = holdNextFetch('admin/chapterReports/overview')
    await pick(quarterLabel(earlier))
    // Until the other quarter arrives, the page still holds the last one's.
    expect(screen.getByRole('button', { name: 'Download CSV' })).toBeDisabled()
    release()
    expect(await (await row(sent.name)).findByText('Late: not started')).toBeInTheDocument()

    localStorage.setItem('authToken', 'stale')
    await userEvent.click(screen.getByRole('button', { name: 'Download CSV' }))
    expect(await screen.findByText('Unauthorized')).toBeInTheDocument()
  })

  it('offers another try when it could not load', async () => {
    failNextFetch('admin/chapterReports/overview')
    await renderApp(<ChapterReportsOverviewPage />, { as: await createAdmin() })
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByRole('heading', { name: 'Totals' })).toBeInTheDocument()
  })

  it("turns away a chapter's lead", async () => {
    const lead = await createChapterLead(await createChapter())
    await renderApp(<ChapterReportsOverviewPage />, { as: lead })
    await waitFor(() =>
      expect(navigation.replace).toHaveBeenCalledWith('/projects?notice=global-admin-only'),
    )
    expect(screen.queryByText('Totals')).toBeNull()
  })
})
