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
} from '@/test/factories'
import { renderApp } from '@/test/render'
import AdminFirstStepsPage from './page'
import AdminChapterPage from '../chapters/[id]/page'

const pick = async (button: string, option: string) => {
  await userEvent.click(screen.getByRole('button', { name: button }))
  await userEvent.click(await screen.findByRole('option', { name: option }))
}

async function add(title: string, url: string, body = '', onlyNew = false) {
  await userEvent.click(await screen.findByText('Add a first step'))
  if (onlyNew)
    await userEvent.click(screen.getByLabelText("Only for people who sign up after it's added"))
  await userEvent.type(screen.getByLabelText(/^Title/), title)
  if (body) await userEvent.type(screen.getByLabelText('Text'), body)
  await userEvent.type(screen.getByLabelText(/^Link/), url)
  await userEvent.click(screen.getByRole('button', { name: 'Add' }))
  await screen.findByText(title)
}

const shown = () =>
  screen
    .getAllByRole('listitem')
    .map((li) => li.querySelector('.font-bold')?.textContent)
    .filter(Boolean)

describe('first steps for a global admin', () => {
  it('adds tasks for everyone and for a country, then edits, reorders and removes them', async () => {
    const admin = await createAdmin()
    await renderApp(<AdminFirstStepsPage />, { as: admin })
    expect(await screen.findByText('No first steps yet.')).toBeInTheDocument()

    await add('Join a call', 'https://example.org/call', 'Every Tuesday')
    expect(screen.getByText('Every Tuesday')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'https://example.org/call' })).toHaveAttribute(
      'href',
      'https://example.org/call',
    )
    // The form empties for the next one.
    await waitFor(() => expect(screen.getByLabelText(/^Title/)).toHaveValue(''))
    // A step for new volunteers only says so in the list.
    await add('Read the guide', 'https://example.org/guide', '', true)
    expect(screen.getByText('· New volunteers only', { exact: false })).toBeInTheDocument()
    expect(
      await prisma.firstStep.findFirstOrThrow({ where: { title: 'Read the guide' } }),
    ).toMatchObject({ onlyNewVolunteers: true })
    expect(shown()).toEqual(['Join a call', 'Read the guide'])

    await userEvent.click(screen.getByRole('button', { name: 'Move Read the guide up' }))
    await waitFor(() => expect(shown()).toEqual(['Read the guide', 'Join a call']))
    await userEvent.click(screen.getByRole('button', { name: 'Move Read the guide down' }))
    await waitFor(() => expect(shown()).toEqual(['Join a call', 'Read the guide']))
    expect(screen.getByRole('button', { name: 'Move Join a call up' })).toBeDisabled()

    await userEvent.click(screen.getByRole('button', { name: 'Edit Join a call' }))
    const title = screen.getByDisplayValue('Join a call')
    await userEvent.clear(title)
    await userEvent.type(title, 'Join a welcome call')
    await userEvent.click(screen.getByLabelText('Shown to volunteers'))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await screen.findByText('Join a welcome call')
    expect(screen.getByText('· Off', { exact: false })).toBeInTheDocument()
    expect(
      await prisma.firstStep.findFirstOrThrow({ where: { title: 'Join a welcome call' } }),
    ).toMatchObject({ enabled: false, country: null, nationalChapterId: null })

    // Cancelling an edit keeps the task as it was.
    await userEvent.click(screen.getByRole('button', { name: 'Edit Read the guide' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()

    // Cancelling the removal keeps it.
    await userEvent.click(screen.getByRole('button', { name: 'Remove Read the guide' }))
    await userEvent.click(
      within(await screen.findByRole('dialog', { name: "Remove 'Read the guide'?" })).getByRole(
        'button',
        { name: 'Cancel' },
      ),
    )
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Remove Read the guide' }))
    const dialog = await screen.findByRole('dialog', { name: "Remove 'Read the guide'?" })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(screen.queryByText('Read the guide')).toBeNull())

    // Another scope has its own list, and the picker counts what each holds.
    await pick('Shown to', 'People in Ghana')
    expect(await screen.findByText('No first steps yet.')).toBeInTheDocument()
    await add('Meet Ghana', 'https://example.org/gh')
    expect(
      await prisma.firstStep.findFirstOrThrow({ where: { title: 'Meet Ghana' } }),
    ).toMatchObject({ country: 'Ghana', nationalChapterId: null })
    await userEvent.click(screen.getByRole('button', { name: 'Shown to' }))
    expect(await screen.findByRole('option', { name: 'Everyone (1)' })).toBeInTheDocument()
    expect(screen.getByRole('option', { name: 'People in Ghana (1)' })).toBeInTheDocument()
  })

  it("picks a chapter's list, and says when a save is refused", async () => {
    const admin = await createAdmin()
    const chapter = await createChapter()
    await renderApp(<AdminFirstStepsPage />, { as: admin })
    await screen.findByRole('button', { name: 'Shown to' })
    await pick('Shown to', `${chapter.name} chapter members`)
    expect(await screen.findByText('No first steps yet.')).toBeInTheDocument()
    await add('Chapter call', 'https://example.org/c')
    expect(
      await prisma.firstStep.findFirstOrThrow({ where: { title: 'Chapter call' } }),
    ).toMatchObject({ nationalChapterId: chapter.id, country: null })

    // Removed meanwhile, so the edit is refused.
    await prisma.firstStep.deleteMany()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Chapter call' }))
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('First step not found')).toBeInTheDocument()
  })

  it('shows nothing to someone who is not a global admin', async () => {
    const chapter = await createChapter()
    await renderApp(<AdminFirstStepsPage />, { as: await createChapterLead(chapter) })
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'First steps' })).toBeNull())
  })
})

describe("a chapter's first steps", () => {
  it("are edited by the chapter's staff on its chapter page", async () => {
    const chapter = await createChapter()
    await createMember(chapter)
    const deputy = await createChapterDeputy(chapter)
    await renderApp(<AdminChapterPage params={Promise.resolve({ id: String(chapter.id) })} />, {
      as: deputy,
    })
    expect(await screen.findByRole('heading', { name: 'First steps' })).toBeInTheDocument()
    await add('Our first call', 'https://example.org/ours')
    expect(
      await prisma.firstStep.findFirstOrThrow({ where: { title: 'Our first call' } }),
    ).toMatchObject({ nationalChapterId: chapter.id })
  })
})
