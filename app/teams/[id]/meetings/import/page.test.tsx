import { beforeEach, describe, expect, it } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Volunteer } from '@/generated/prisma/client'
import { LONGER_FIELDS } from '@/lib/input-limits'
import { prisma } from '@/lib/prisma'
import { createAdmin, createTeam, createVolunteer } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch } from '@/test/rpc-fetch'
import TeamDetailPage from '../../page'
import MeetingPage from '../[meetingId]/page'
import ImportMeetingsPage from './page'

let admin: Volunteer
let teamId: number
beforeEach(async () => {
  admin = await createAdmin()
  teamId = (await createTeam({ name: 'Core Team' })).id
})
const open = (id: number | string = teamId, as = admin) =>
  renderApp(<ImportMeetingsPage params={Promise.resolve({ id: String(id) })} />, { as })
const upload = async (contents: string | object[]) => {
  const text =
    typeof contents === 'string' ? contents : JSON.stringify({ version: 1, meetings: contents })
  await userEvent.upload(
    await screen.findByLabelText('Meetings file (JSON)'),
    new File([text], 'meetings.json', { type: 'application/json' }),
  )
}
const entry = (title: string, overrides: object = {}) => ({
  title,
  startsAt: '2026-12-15T12:00:00Z',
  ...overrides,
})
const section = (title: string) => screen.findByRole('region', { name: title })

describe('the import page', () => {
  it('shows what a file would do, does it, and then has nothing left to do', async () => {
    await open()
    await upload([entry('First'), entry('Second')])
    expect(await section('Will be added (2)')).toHaveTextContent('1. First · 15 December 2026')
    expect(screen.getByText(/^Times are in your own time zone, /)).toBeInTheDocument()
    expect(await prisma.meeting.count({ where: { teamId } })).toBe(0)
    await userEvent.click(screen.getByRole('button', { name: 'Import 2 into Core Team' }))
    expect(await section('Added (2)')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'What was imported' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument()
    expect(await prisma.meeting.count({ where: { teamId } })).toBe(2)

    await upload([entry('First')])
    expect(await section('Already here, and left as they are (1)')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Nothing to import' })).toBeDisabled()
  })

  it('names each problem, and offers no import until the file is right', async () => {
    await open()
    await upload([entry('Weekly'), entry('Weekly'), {}])
    const problems = await section('Problems to fix (2)')
    expect(problems).toHaveTextContent('2. Weekly')
    expect(problems).toHaveTextContent('Meeting 1 in this file has the same title and start time')
    expect(problems).toHaveTextContent('3. A meeting with no title')
    expect(await section('Ready, once the problems are fixed (1)')).toHaveTextContent('1. Weekly')
    expect(screen.getByText(/Nothing can be imported until every meeting/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /mport/ })).not.toBeInTheDocument()
  })

  it('says when a file cannot be read, is too big, or the import was cut off', async () => {
    await open()
    await upload('nope')
    await screen.findByText('That file is not JSON')
    await upload('x'.repeat(LONGER_FIELDS.file + 1))
    await screen.findByText(/over 2 MB/)
    await upload([entry('First')])
    const go = await screen.findByRole('button', { name: 'Import 1 into Core Team' })
    failNextFetch('meetings/runImport')
    await userEvent.click(go)
    expect(await screen.findByText(/safe to import twice/)).toBeInTheDocument()
    // Closing the file dialog without a choice clears what was there.
    fireEvent.change(screen.getByLabelText('Meetings file (JSON)'), { target: { files: [] } })
    await waitFor(() => expect(screen.queryByText(/safe to import twice/)).not.toBeInTheDocument())
    await upload([entry('First')])
    await userEvent.click(await screen.findByRole('button', { name: 'Import 1 into Core Team' }))
    expect(await section('Added (1)')).toBeInTheDocument()
  })

  it('is for global admins, who find it on the Meetings tab', async () => {
    const team = (as: Volunteer) =>
      renderApp(<TeamDetailPage params={Promise.resolve({ id: String(teamId) })} />, {
        as,
        url: `/teams/${teamId}?tab=meetings`,
      })
    const mine = await team(admin)
    expect(await screen.findByRole('link', { name: 'Import' })).toHaveAttribute(
      'href',
      `/teams/${teamId}/meetings/import`,
    )
    mine.unmount()
    const leader = await createVolunteer()
    await prisma.teamMembership.create({
      data: { teamId, volunteerId: leader.id, role: 'leader' },
    })
    const theirs = await team(leader)
    await screen.findByRole('link', { name: 'Edit template' })
    expect(screen.queryByRole('link', { name: 'Import' })).not.toBeInTheDocument()
    theirs.unmount()
    await open(teamId, leader)
    await waitFor(() => expect(navigation.replace).toHaveBeenCalled())
    expect(screen.queryByLabelText('Meetings file (JSON)')).not.toBeInTheDocument()
  })

  it('says when there is no such team, and can be retried', async () => {
    const gone = await open(999_999)
    expect(await screen.findByText('Team not found')).toBeInTheDocument()
    gone.unmount()
    failNextFetch('meetings/list')
    await open()
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText('Meetings file (JSON)')).toBeInTheDocument()
  })

  it('brings in notes that show their nested lists, tables and checklists', async () => {
    const notes = [
      '- Stall',
      '  - Table',
      '    - Two chairs',
      '',
      '| Shift | Who |',
      '| --- | --- |',
      '| 10 to 12 | Sam |',
      '',
      '- [x] Print flyers',
      '- [ ] Book the hall',
    ].join('\n')
    const page = await open()
    await upload([entry('First', { notes })])
    await userEvent.click(await screen.findByRole('button', { name: 'Import 1 into Core Team' }))
    await section('Added (1)')
    page.unmount()
    const { id } = await prisma.meeting.findFirstOrThrow({ where: { teamId } })
    const params = Promise.resolve({ id: String(teamId), meetingId: String(id) })
    await renderApp(<MeetingPage params={params} />, { as: admin })
    const shown = within(await screen.findByRole('region', { name: 'Notes' }))
    const innermost = shown.getByText('Two chairs')
    expect(
      innermost.closest('ul')?.parentElement?.closest('ul')?.parentElement?.closest('ul'),
    ).not.toBeNull()
    expect(within(shown.getByRole('table')).getByRole('cell', { name: 'Sam' })).toBeInTheDocument()
    const [done, open_] = shown.getAllByRole('checkbox')
    expect(done).toBeChecked()
    expect(open_).not.toBeChecked()
  })
})
