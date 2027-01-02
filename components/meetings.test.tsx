import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import TasksPage from '@/app/tasks/page'
import TeamDetailPage from '@/app/teams/[id]/page'
import MeetingPage from '@/app/teams/[id]/meetings/[meetingId]/page'
import MeetingTemplatePage from '@/app/teams/[id]/meetings/template/page'
import NewMeetingPage from '@/app/teams/[id]/meetings/new/page'
import type { Volunteer } from '@/generated/prisma/client'
import { draftKey, keepDraft, readDraft } from '@/lib/meeting-draft'
import { DEFAULT_TEMPLATE, toLocalInput } from '@/lib/meetings'
import { orpc } from '@/lib/orpc'
import { prisma } from '@/lib/prisma'
import { queryClient } from '@/lib/query-client'
import { createMeeting, createTeam, createVolunteer } from '@/test/factories'
import { navigation } from '@/test/next-navigation'
import { renderApp } from '@/test/render'
import { failNextFetch, holdNextFetch } from '@/test/rpc-fetch'

const click = (name: string) => userEvent.click(screen.getByRole('button', { name }))
const retype = async (label: string, text: string) => {
  await userEvent.clear(screen.getByLabelText(label))
  await userEvent.type(screen.getByLabelText(label), text)
}

/** Presses Save, once any save before it has finished: until then the button is off. */
const save = async () => {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
  await click('Save')
}
/** Saves, and waits for the form to close. */
const saveAndClose = async () => {
  await save()
  await screen.findByRole('button', { name: 'Edit' })
}

const answer = async (name: string) =>
  userEvent.click(
    within(await screen.findByRole('dialog', { name: 'Leave without saving?' })).getByRole(
      'button',
      { name },
    ),
  )

async function setup(role: 'member' | 'leader' = 'member') {
  const me = await createVolunteer({ name: 'Me Myself' })
  const colleague = await createVolunteer({ name: 'Col League' })
  const team = await createTeam({ name: 'Core Team' })
  await prisma.teamMembership.createMany({
    data: [
      { teamId: team.id, volunteerId: me.id, role },
      { teamId: team.id, volunteerId: colleague.id },
    ],
  })
  const meeting = await prisma.meeting.create({
    data: {
      teamId: team.id,
      title: 'General meeting 1',
      startsAt: new Date('2027-01-05T19:00:00Z'),
      place: 'https://meet.example.org/abc',
      attendees: 'Ann, a guest',
      notes: 'We **agreed**',
      createdById: colleague.id,
      updatedById: colleague.id,
    },
  })
  return { me, colleague, team, meeting }
}
const inParams = <T,>(value: T) => Promise.resolve(value)
const openTeam = (teamId: number, as: Volunteer, url = `/teams/${teamId}`) =>
  renderApp(<TeamDetailPage params={inParams({ id: String(teamId) })} />, { as, url })
const openNew = (teamId: number, as: Volunteer, query = '') =>
  renderApp(<NewMeetingPage params={inParams({ id: String(teamId) })} />, {
    as,
    url: `/teams/${teamId}/meetings/new${query}`,
  })
const openMeeting = (teamId: number, id: number | string, as: Volunteer) =>
  renderApp(<MeetingPage params={inParams({ id: String(teamId), meetingId: String(id) })} />, {
    as,
    url: `/teams/${teamId}/meetings/${id}`,
  })
/** What a colleague saves from their own screen meanwhile. */
const savedElsewhere = (id: number, by: Volunteer, data: object) =>
  prisma.meeting.update({ where: { id }, data: { ...data, updatedById: by.id } })

beforeEach(() => sessionStorage.clear())

describe('the Meetings tab', () => {
  it("lists a member's team's meetings, and is kept in the address", async () => {
    const { me, team, meeting } = await setup()
    await openTeam(team.id, me)
    await userEvent.click(await screen.findByRole('tab', { name: 'Meetings' }))
    expect(await screen.findByRole('link', { name: 'General meeting 1' })).toHaveAttribute(
      'href',
      `/teams/${team.id}/meetings/${meeting.id}`,
    )
    expect(window.location.search).toBe('?tab=meetings')
    expect(screen.getByRole('link', { name: 'Start the next one' })).toHaveAttribute(
      'href',
      `/teams/${team.id}/meetings/new?from=${meeting.id}`,
    )
    expect(screen.queryByRole('heading', { name: 'Members' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'About' }))
    expect(await screen.findByRole('heading', { name: 'Members' })).toBeInTheDocument()
    expect(window.location.search).toBe('')
  })

  it('is not shown to anyone else, even by its address', async () => {
    const { team } = await setup()
    await openTeam(team.id, await createVolunteer(), `/teams/${team.id}?tab=meetings`)
    expect(await screen.findByText(/2 members/)).toBeInTheDocument()
    expect(screen.queryByRole('tab')).not.toBeInTheDocument()
    expect(screen.queryByText('General meeting 1')).not.toBeInTheDocument()
  })

  it('says when there are none, and when they could not be loaded', async () => {
    const { me, team } = await setup()
    await prisma.meeting.deleteMany({ where: { teamId: team.id } })
    failNextFetch('meetings/list')
    await openTeam(team.id, me, `/teams/${team.id}?tab=meetings`)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    await userEvent.click(retry)
    expect(await screen.findByText('No meetings yet')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Add a meeting' })).toHaveAttribute(
      'href',
      `/teams/${team.id}/meetings/new`,
    )
  })
})

describe('a new meeting', () => {
  it('starts from the last one, with no notes, and opens once added', async () => {
    const { me, team, meeting } = await setup()
    await openNew(team.id, me, `?from=${meeting.id}`)
    expect(await screen.findByLabelText('Title')).toHaveValue('General meeting 1')
    expect(screen.getByLabelText('Call link or place')).toHaveValue('https://meet.example.org/abc')
    expect(screen.queryByRole('list', { name: 'Who came, so far' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('Notes')).toHaveValue(DEFAULT_TEMPLATE)
    await retype('Title', 'General meeting 2')
    failNextFetch('meetings/create')
    await save()
    await screen.findByRole('alert')
    await save()
    await screen.findByText('Meeting added')
    expect(readDraft(draftKey(me.id, `team-${team.id}`))).toBeNull()
    const added = await prisma.meeting.findFirstOrThrow({ where: { title: 'General meeting 2' } })
    expect(added).toMatchObject({ teamId: team.id, notes: DEFAULT_TEMPLATE, createdById: me.id })
    expect(navigation.replace).toHaveBeenCalledWith(`/teams/${team.id}/meetings/${added.id}`)
  })

  it('starts blank, warns before it is lost, and can be given up', async () => {
    const { me, team } = await setup()
    await openNew(team.id, me)
    const title = await screen.findByLabelText('Title')
    const leave = () => {
      const unload = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(unload)
      return unload.defaultPrevented
    }
    expect(title).toHaveValue('')
    expect(leave()).toBe(false)
    await userEvent.type(title, 'x')
    expect(leave()).toBe(true)
    // A link in the app asks first, and so does Cancel.
    const back = screen.getByRole('link', { name: '← Core Team meetings' })
    await userEvent.click(back)
    await answer('Keep writing')
    expect(title).toHaveValue('x')
    expect(navigation.push).not.toHaveBeenCalled()
    await userEvent.click(back)
    await answer('Leave without saving')
    await click('Cancel')
    await answer('Leave without saving')
    expect(navigation.push.mock.calls).toEqual([
      [`/teams/${team.id}?tab=meetings`],
      [`/teams/${team.id}?tab=meetings`],
    ])
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('is only for those who see them, and can be retried', async () => {
    const { me, team } = await setup()
    const stranger = await createVolunteer()
    const page = await openNew(team.id, stranger)
    expect(await screen.findByText('Team not found')).toBeInTheDocument()
    page.unmount()
    failNextFetch('meetings/list')
    await openNew(team.id, me)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    const release = holdNextFetch('meetings/list')
    await userEvent.click(retry)
    await waitFor(() => expect(retry).not.toBeInTheDocument())
    expect(screen.queryByText('Team not found')).not.toBeInTheDocument()
    release()
    expect(await screen.findByLabelText('Title')).toBeInTheDocument()
  })
})

describe('a meeting', () => {
  it('shows its details and notes, and saves an edit', async () => {
    const { me, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    expect(await screen.findByText('agreed')).toHaveProperty('tagName', 'STRONG')
    expect(screen.getByRole('link', { name: 'https://meet.example.org/abc' })).toBeInTheDocument()
    expect(screen.getByText(/Last changed by Col League/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument()

    await click('Edit')
    expect(screen.getByLabelText('Date and time')).toHaveValue(toLocalInput(meeting.startsAt))
    await retype('Notes', 'First')
    await click('Save and keep writing')
    await screen.findByText('Saved')
    await userEvent.type(screen.getByLabelText('Notes'), ' and second')
    failNextFetch('meetings/save')
    await save()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toBeEnabled())
    expect(screen.getByLabelText('Notes')).toHaveValue('First and second')
    await userEvent.clear(screen.getByLabelText('Call link or place'))
    await click('Remove Ann, a guest')
    await saveAndClose()
    expect(screen.getByText('First and second')).toBeInTheDocument()
    expect(screen.getByText(/Last changed by Me Myself/)).toBeInTheDocument()
    expect(screen.queryByText('Who came')).not.toBeInTheDocument()

    await click('Edit')
    await userEvent.type(screen.getByLabelText('Notes'), ' not kept')
    await click('Cancel')
    await answer('Leave without saving')
    expect(screen.getByText('First and second')).toBeInTheDocument()
    await click('Edit')
    expect(screen.getByLabelText('Notes')).toHaveValue('First and second')
    await click('Cancel')
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument()
  })

  it("brings in a colleague's change to another field before saving again", async () => {
    const { me, colleague, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await retype('Notes', 'Mine')
    await savedElsewhere(meeting.id, colleague, { attendees: 'Ann, Bo' })
    await save()
    const notice = await screen.findByText(/Not saved yet: Col League saved this meeting/)
    expect(notice.closest('[role=alert]')).toHaveTextContent('Their changes are in the form')
    expect(screen.getByRole('button', { name: 'Remove Ann, Bo' })).toBeInTheDocument()
    await saveAndClose()
    expect(screen.getByText('Mine')).toBeInTheDocument()
    expect(await prisma.meeting.findUnique({ where: { id: meeting.id } })).toMatchObject({
      attendees: 'Ann, Bo',
      notes: 'Mine',
    })
  })

  it('shows what a colleague wrote in the same field, and replaces it only when told to', async () => {
    const { me, colleague, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await retype('Notes', 'Mine')
    await userEvent.type(screen.getByLabelText('Who came'), 'Cy{Enter}')
    await userEvent.clear(screen.getByLabelText('Date and time'))
    await userEvent.type(screen.getByLabelText('Date and time'), '2027-01-06T10:00')
    await savedElsewhere(meeting.id, colleague, {
      notes: 'Theirs',
      attendees: null,
      startsAt: new Date(2027, 0, 7, 11, 30),
    })
    await save()
    const their = async (field: string) => screen.findByRole('region', { name: `Their ${field}` })
    expect(within(await their('Notes')).getByText('Theirs')).toBeInTheDocument()
    expect(await their('Who came')).toHaveTextContent('(left empty)')
    expect(await their('Date and time')).toHaveTextContent('7 January 2027')
    expect(screen.getByLabelText('Notes')).toHaveValue('Mine')
    const stored = () => prisma.meeting.findUniqueOrThrow({ where: { id: meeting.id } })
    expect((await stored()).notes).toBe('Theirs')

    // Another save meanwhile is caught as well, by someone whose account has since gone.
    await prisma.meeting.update({
      where: { id: meeting.id },
      data: { notes: 'Theirs again', updatedById: null },
    })
    await save()
    expect(await screen.findByText(/Not saved yet: someone else saved/)).toBeInTheDocument()
    expect(within(await their('Notes')).getByText('Theirs again')).toBeInTheDocument()
    await retype('Notes', 'Mine, and theirs')
    await saveAndClose()
    expect(screen.getByText('Mine, and theirs')).toBeInTheDocument()
    expect((await stored()).notes).toBe('Mine, and theirs')
  })

  it('still shows their notes when they save again without changing them', async () => {
    const { me, colleague, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await retype('Notes', 'Mine')
    await savedElsewhere(meeting.id, colleague, { notes: 'Theirs' })
    await save()
    await screen.findByRole('region', { name: 'Their Notes' })
    await savedElsewhere(meeting.id, colleague, { attendees: 'Ann, Bo' })
    await save()
    await screen.findByRole('button', { name: 'Remove Ann, Bo' })
    expect(screen.getByRole('region', { name: 'Their Notes' })).toHaveTextContent('Theirs')
    expect(screen.getByLabelText('Notes')).toHaveValue('Mine')
  })

  it('keeps what was typed when they are signed out, and a clash with it', async () => {
    const { me, colleague, team, meeting } = await setup()
    const page = await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await retype('Notes', 'Mine')
    await savedElsewhere(meeting.id, colleague, { notes: 'Theirs' })
    await save()
    await screen.findByRole('region', { name: 'Their Notes' })
    await prisma.session.deleteMany({ where: { volunteerId: me.id } })
    await save()
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('/login'))
    page.unmount()

    const other = await openMeeting(team.id, meeting.id, colleague)
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument()
    other.unmount()
    queryClient.clear()

    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Carry on writing' }))
    expect(screen.getByLabelText('Notes')).toHaveValue('Mine')
    await save()
    expect(await screen.findByRole('region', { name: 'Their Notes' })).toHaveTextContent('Theirs')
    await saveAndClose()
    expect(screen.getByText('Mine')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument()
    expect(readDraft(draftKey(me.id, String(meeting.id)))).toBeNull()
  })

  it('lets go of unsaved changes when told to', async () => {
    const { me, team, meeting } = await setup()
    const page = await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await retype('Notes', 'Mine')
    page.unmount()
    const again = await openMeeting(team.id, meeting.id, me)
    const discard = await screen.findByRole('button', { name: 'Discard them' })
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    await userEvent.click(discard)
    await click('Edit')
    expect(screen.getByLabelText('Notes')).toHaveValue('We **agreed**')
    again.unmount()

    const draft = await openNew(team.id, me)
    await userEvent.type(await screen.findByLabelText('Title'), 'Half done')
    draft.unmount()
    const resumed = await openNew(team.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Carry on writing' }))
    expect(screen.getByLabelText('Title')).toHaveValue('Half done')
    resumed.unmount()
    await openNew(team.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Discard them' }))
    expect(screen.getByLabelText('Title')).toHaveValue('')
  })

  it('says when it was deleted under someone writing, and keeps their text', async () => {
    const { me, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await retype('Notes', 'Mine')
    await prisma.meeting.delete({ where: { id: meeting.id } })
    await save()
    expect(await screen.findByText(/this meeting has gone/)).toBeInTheDocument()
    expect(screen.getByLabelText('Notes')).toHaveValue('Mine')
    expect(readDraft(draftKey(me.id, String(meeting.id)))).toBeNull()
  })

  it('is deleted by someone who runs the team, once they confirm', async () => {
    const { me, team, meeting } = await setup('leader')
    await prisma.meeting.update({
      where: { id: meeting.id },
      data: { notes: '', updatedById: null },
    })
    const key = draftKey(me.id, String(meeting.id))
    keepDraft(key, { values: { title: 't', startsAt: '', place: '', attendees: '', notes: 'n' } })
    await openMeeting(team.id, meeting.id, me)
    expect(await screen.findByText(/No notes yet/)).toBeInTheDocument()
    expect(screen.queryByText(/Last changed/)).not.toBeInTheDocument()
    const confirm = async (name: string) =>
      userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name }))
    await click('Delete')
    await confirm('Cancel')
    await click('Delete')
    failNextFetch('meetings/remove')
    await confirm('Delete meeting')
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await click('Delete')
    await confirm('Delete meeting')
    await screen.findByText('Meeting deleted')
    expect(navigation.replace).toHaveBeenCalledWith(`/teams/${team.id}?tab=meetings`)
    expect(readDraft(key)).toBeNull()
    expect(await prisma.meeting.count({ where: { id: meeting.id } })).toBe(0)
  })

  it('reads as not there to anyone else, and can be retried when it fails to load', async () => {
    const { me, team, meeting } = await setup()
    const page = await openMeeting(team.id, meeting.id, await createVolunteer())
    expect(await screen.findByText('Meeting not found')).toBeInTheDocument()
    page.unmount()
    failNextFetch('meetings/getById')
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('agreed')).toBeInTheDocument()
  })
})

describe('action points', () => {
  it('are added, ticked off, changed and deleted on the meeting', async () => {
    const { me, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    const add = await screen.findByRole('form', { name: 'Add an action point' })
    await userEvent.type(within(add).getByLabelText('What needs doing'), 'Book the hall')
    // By keyboard: type part of a name, then pick it.
    await userEvent.click(within(add).getByLabelText('Owner'))
    await userEvent.keyboard('mys{ArrowDown}{Enter}')
    expect(within(add).getByLabelText('Owner')).toHaveTextContent('Me Myself')
    await userEvent.type(within(add).getByLabelText('By when'), '2099-01-20')
    await click('Add action point')
    const list = await screen.findByRole('list', { name: 'Action points' })
    expect(list).toHaveTextContent('Me Myself')
    expect(list).toHaveTextContent('20 Jan 2099')
    await waitFor(() => expect(within(add).getByLabelText('What needs doing')).toHaveValue(''))

    await userEvent.click(screen.getByLabelText('Book the hall'))
    await waitFor(() => expect(list).toHaveTextContent('Done'))
    expect(screen.getByLabelText('Book the hall')).toBeChecked()

    await click('Change Book the hall')
    await click('Close')
    await click('Change Book the hall')
    const change = screen.getByRole('form', { name: 'Change Book the hall' })
    await userEvent.clear(within(change).getByLabelText('What needs doing'))
    await userEvent.type(within(change).getByLabelText('What needs doing'), 'Book a hall')
    await userEvent.click(within(change).getByLabelText('Owner'))
    await userEvent.click(screen.getByRole('option', { name: 'No owner yet' }))
    await userEvent.clear(within(change).getByLabelText('By when'))
    failNextFetch('actionPoints/update')
    await click('Save action point')
    await screen.findByRole('alert')
    await click('Save action point')
    await screen.findByRole('button', { name: 'Change Book a hall' })
    expect(list).toHaveTextContent('No owner yet')
    expect(await prisma.workItem.findFirst({ where: { meetingId: meeting.id } })).toMatchObject({
      title: 'Book a hall',
      assigneeId: null,
      deadline: null,
      status: 'completed',
    })

    await click('Change Book a hall')
    await click('Delete action point')
    await waitFor(() => expect(list).not.toBeInTheDocument())
  })

  it("leave a teammate's change alone when something else is edited", async () => {
    const { me, colleague, team, meeting } = await setup()
    const { id } = await prisma.workItem.create({
      data: { type: 'TASK', status: 'not_started', title: 'Bok the hall', meetingId: meeting.id },
    })
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Change Bok the hall' }))
    await prisma.workItem.update({ where: { id }, data: { assigneeId: colleague.id } })
    await queryClient.invalidateQueries({ queryKey: orpc.actionPoints.key() })
    const change = screen.getByRole('form', { name: 'Change Bok the hall' })
    const title = within(change).getByLabelText('What needs doing')
    await userEvent.clear(title)
    await userEvent.type(title, 'Book the hall')
    await click('Save action point')
    await screen.findByRole('button', { name: 'Change Book the hall' })
    expect(await prisma.workItem.findUnique({ where: { id } })).toMatchObject({
      title: 'Book the hall',
      assigneeId: colleague.id,
    })
  })

  it('hold the form still while one is added', async () => {
    const { me, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    const title = await screen.findByLabelText('What needs doing')
    await userEvent.type(title, 'Book the hall')
    const release = holdNextFetch('actionPoints/add')
    await click('Add action point')
    await waitFor(() => expect(title).toBeDisabled())
    release()
    await waitFor(() => expect(title).toBeEnabled())
    expect(title).toHaveValue('')
  })

  it('carry over from earlier meetings, and name an owner who has left', async () => {
    const { me, team, meeting } = await setup()
    const gone = await createVolunteer({ name: 'Gone Away' })
    await prisma.workItem.create({
      data: {
        type: 'TASK',
        status: 'not_started',
        title: 'Left over',
        meetingId: meeting.id,
        assigneeId: gone.id,
      },
    })
    await prisma.workItem.create({
      data: { type: 'TASK', status: 'not_started', title: 'Unowned', meetingId: meeting.id },
    })
    const next = await openNew(team.id, me, `?from=${meeting.id}`)
    const open = await screen.findByRole('list', { name: 'Still open' })
    expect(open).toHaveTextContent('Left over · Gone Away')
    expect(open).toHaveTextContent('Unowned · No owner yet')
    next.unmount()

    const later = await createMeeting(team.id, { startsAt: new Date('2027-01-12T19:00:00Z') })
    failNextFetch('actionPoints/list')
    await openMeeting(team.id, later.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    const list = await screen.findByRole('list', { name: 'Still open from earlier meetings' })
    expect(within(list).getAllByRole('link', { name: 'General meeting 1' })[0]).toHaveAttribute(
      'href',
      `/teams/${team.id}/meetings/${meeting.id}`,
    )
    await click('Change Left over')
    const change = screen.getByRole('form', { name: 'Change Left over' })
    await userEvent.click(within(change).getByLabelText('Owner'))
    expect(
      screen.getByRole('option', { name: 'Gone Away (not an active member)' }),
    ).toBeInTheDocument()
  })

  it("are among their owner's tasks, linked to the meeting", async () => {
    const { me, team, meeting } = await setup()
    await prisma.workItem.create({
      data: {
        type: 'TASK',
        status: 'not_started',
        title: 'Book the hall',
        meetingId: meeting.id,
        assigneeId: me.id,
        deadline: new Date('2099-01-20'),
      },
    })
    await renderApp(<TasksPage />, { as: me, url: '/tasks' })
    expect(await screen.findByRole('link', { name: 'Book the hall' })).toHaveAttribute(
      'href',
      `/teams/${team.id}/meetings/${meeting.id}`,
    )
    expect(screen.getByText('Action point · General meeting 1')).toBeInTheDocument()
    expect(screen.getByText(/Due 20 Jan/)).toBeInTheDocument()
  })
})

describe('the notes template', () => {
  const openTemplate = (teamId: number, as: Volunteer) =>
    renderApp(<MeetingTemplatePage params={inParams({ id: String(teamId) })} />, {
      as,
      url: `/teams/${teamId}/meetings/template`,
    })
  const templateOf = async (id: number) =>
    (await prisma.team.findUniqueOrThrow({ where: { id } })).meetingTemplate

  it('is edited from the Meetings tab, starts new meetings, and goes back to the default', async () => {
    const { me, team, meeting } = await setup()
    const tab = await openTeam(team.id, me, `/teams/${team.id}?tab=meetings`)
    expect(await screen.findByRole('link', { name: 'Edit template' })).toHaveAttribute(
      'href',
      `/teams/${team.id}/meetings/template`,
    )
    tab.unmount()
    const page = await openTemplate(team.id, me)
    expect(await screen.findByLabelText('Template')).toHaveValue(DEFAULT_TEMPLATE)
    expect(screen.getByRole('button', { name: 'Use the default' })).toBeDisabled()
    await retype('Template', 'Our own')
    failNextFetch('meetings/saveTemplate')
    await save()
    await screen.findByRole('alert')
    await save()
    await waitFor(() =>
      expect(navigation.push).toHaveBeenCalledWith(`/teams/${team.id}?tab=meetings`),
    )
    expect(await templateOf(team.id)).toBe('Our own')
    page.unmount()

    // Untouched, it is nothing to lose.
    const fresh = await openNew(team.id, me, `?from=${meeting.id}`)
    expect(await screen.findByLabelText('Notes')).toHaveValue('Our own')
    await click('Cancel')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fresh.unmount()
    const again = await openMeeting(team.id, meeting.id, me)
    expect(await screen.findByText('agreed')).toBeInTheDocument()
    again.unmount()

    await openTemplate(team.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Use the default' }))
    await click('Cancel')
    await answer('Keep writing')
    await save()
    await waitFor(async () => expect(await templateOf(team.id)).toBeNull())
  })

  it('shows what someone else saved first, and replaces it only when told to', async () => {
    const { me, team } = await setup()
    await openTemplate(team.id, me)
    await userEvent.type(await screen.findByLabelText('Template'), 'Mine')
    const write = (meetingTemplate: string | null) =>
      prisma.team.update({ where: { id: team.id }, data: { meetingTemplate } })
    await write('')
    await save()
    const theirs = await screen.findByRole('region', { name: 'Their version' })
    expect(theirs).toHaveTextContent('(left empty)')
    await write(null)
    await save()
    await waitFor(() => expect(theirs).toHaveTextContent('## Agenda'))
    expect(screen.getByLabelText('Template')).toHaveValue(`${DEFAULT_TEMPLATE}Mine`)
    await save()
    await screen.findByText('Template saved')
    expect(await templateOf(team.id)).toBe(`${DEFAULT_TEMPLATE}Mine`)
  })

  it('starts a meeting with a template saved since the list was read', async () => {
    const { me, team } = await setup()
    const tab = await openTeam(team.id, me, `/teams/${team.id}?tab=meetings`)
    await screen.findByRole('link', { name: 'General meeting 1' })
    tab.unmount()
    await prisma.team.update({ where: { id: team.id }, data: { meetingTemplate: 'Newer' } })
    await openNew(team.id, me)
    expect(await screen.findByLabelText('Notes')).toHaveValue('Newer')
  })

  it('keeps unsaved writing when its page goes away, and a clash with it', async () => {
    const { me, team } = await setup()
    const first = await openTemplate(team.id, me)
    await userEvent.type(await screen.findByLabelText('Template'), 'Mine')
    await prisma.team.update({ where: { id: team.id }, data: { meetingTemplate: 'Theirs' } })
    await save()
    await screen.findByRole('region', { name: 'Their version' })
    first.unmount()

    const second = await openTemplate(team.id, me)
    expect(await screen.findByText(/changes to the template/)).toBeInTheDocument()
    await click('Carry on writing')
    expect(screen.getByLabelText('Template')).toHaveValue(`${DEFAULT_TEMPLATE}Mine`)
    await save()
    expect(await screen.findByRole('region', { name: 'Their version' })).toHaveTextContent('Theirs')
    second.unmount()

    const third = await openTemplate(team.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Discard them' }))
    expect(screen.getByLabelText('Template')).toHaveValue('Theirs')
    await userEvent.type(screen.getByLabelText('Template'), ' again')
    await click('Cancel')
    await answer('Leave without saving')
    third.unmount()
    await openTemplate(team.id, me)
    expect(await screen.findByLabelText('Template')).toHaveValue('Theirs')
  })

  it('is not there for anyone else, and can be retried', async () => {
    const { me, team } = await setup()
    const page = await openTemplate(team.id, await createVolunteer())
    expect(await screen.findByText('Team not found')).toBeInTheDocument()
    page.unmount()
    failNextFetch('meetings/list')
    await openTemplate(team.id, me)
    const retry = await screen.findByRole('button', { name: 'Try again' })
    const release = holdNextFetch('meetings/list')
    await userEvent.click(retry)
    await waitFor(() => expect(retry).not.toBeInTheDocument())
    expect(screen.queryByText('Team not found')).not.toBeInTheDocument()
    release()
    expect(await screen.findByLabelText('Template')).toBeInTheDocument()
  })
})

describe('who came', () => {
  const names = () =>
    within(screen.getByRole('list', { name: 'Who came, so far' }))
      .getAllByRole('listitem')
      .map((li) => li.firstChild!.textContent)
  const startNew = async () => {
    const { me, team } = await setup()
    await openNew(team.id, me)
    await userEvent.type(await screen.findByLabelText('Title'), 'Named')
    return { team, box: screen.getByLabelText('Who came') }
  }
  const attendees = async () =>
    (await prisma.meeting.findFirstOrThrow({ where: { title: 'Named' }, orderBy: { id: 'desc' } }))
      .attendees

  it('offers the team, takes anyone else as a guest, and keeps one name to a line', async () => {
    const { box } = await startNew()
    await userEvent.type(box, 'leag')
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'Col League',
      'Add \u201cleag\u201d as a guest',
    ])
    await userEvent.keyboard('{ArrowUp}{ArrowDown}{ArrowUp}{Enter}')
    expect(screen.getByRole('status')).toHaveTextContent('Added Col League')
    await userEvent.type(box, 'Gus Guest{Enter}{Enter}')
    await userEvent.type(box, 'Sam, col league{Enter}')
    expect(names()).toEqual(['Col League', 'Gus Guest', 'Sam'])
    await click('Remove Gus Guest')
    expect(box).toHaveFocus()
    // By touch, and with a click on the list's own edge, which leaves it open.
    await userEvent.click(screen.getByRole('listbox'))
    await userEvent.click(screen.getByRole('option', { name: 'Me Myself' }))
    await userEvent.type(box, 'col{Escape}')
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    await userEvent.clear(box)
    await userEvent.type(box, 'zo')
    await userEvent.click(screen.getByRole('option', { name: 'Add \u201czo\u201d as a guest' }))
    // Left in the box, it is saved as it reads there.
    await userEvent.type(box, 'Left typed')
    await save()
    await screen.findByText('Meeting added')
    expect(await attendees()).toBe('Col League\nSam\nMe Myself\nzo\nLeft typed')
  })

  it('adds the one highlighted when the box is left, and nobody otherwise', async () => {
    const { box } = await startNew()
    await userEvent.type(box, 'leag{ArrowDown}')
    await userEvent.tab()
    expect(names()).toEqual(['Col League'])
    await userEvent.type(box, 'mys')
    await userEvent.tab()
    expect(names()).toEqual(['Col League'])
    expect(box).toHaveValue('mys')
  })

  it('does not add a member twice, and offers the rest again at a click', async () => {
    const { box } = await startNew()
    await userEvent.type(box, 'leag{ArrowDown}{Enter}')
    await userEvent.type(box, 'col league{Enter}')
    expect(names()).toEqual(['Col League'])
    expect(box).toHaveValue('')
    expect(screen.queryByRole('option')).not.toBeInTheDocument()
    await userEvent.click(box)
    expect(screen.getByRole('option', { name: 'Me Myself' })).toBeInTheDocument()
  })

  it('says a name is already there, and saves it once', async () => {
    const { box } = await startNew()
    await userEvent.type(box, 'Gus Guest{Enter}')
    await userEvent.type(box, 'gus guest{Enter}')
    expect(screen.getByRole('status')).toHaveTextContent('gus guest is already there')
    await userEvent.type(box, 'leag{ArrowDown}{Enter}')
    await userEvent.type(box, 'col league, Gus Guest{Enter}')
    expect(screen.getByRole('status')).toHaveTextContent('is already there')
    await userEvent.type(box, 'col league')
    await save()
    await screen.findByText('Meeting added')
    expect(await attendees()).toBe('Gus Guest\nCol League')
  })

  it('shows HTML in a name as it was typed', async () => {
    const { me, team, meeting } = await setup()
    const attendees = '<b>Bold</b> & <img src=x onerror=alert(1)>'
    await prisma.meeting.update({ where: { id: meeting.id }, data: { attendees } })
    await openMeeting(team.id, meeting.id, me)
    const shown = await screen.findByRole('list', { name: 'Who came' })
    expect(shown).toHaveTextContent(attendees)
    expect(shown.querySelector('b, img')).toBeNull()
    await click('Edit')
    expect(names()).toEqual([attendees])
    expect(
      screen.getByRole('list', { name: 'Who came, so far' }).querySelector('b, img'),
    ).toBeNull()
  })

  it.each([
    ['Windows line endings', 'Ann\r\nBo, and a friend\r\n\r\nCy'],
    ['the longest text', `${'x'.repeat(1000)}\n${'y'.repeat(999)}`],
  ])('saves %s back exactly as they were', async (_, before) => {
    const { me, team, meeting } = await setup()
    await prisma.meeting.update({ where: { id: meeting.id }, data: { attendees: before } })
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await userEvent.click(screen.getByLabelText('Who came'))
    await retype('Notes', 'Only the notes')
    await saveAndClose()
    const { attendees, notes } = await prisma.meeting.findUniqueOrThrow({
      where: { id: meeting.id },
    })
    expect({ attendees, notes }).toEqual({ attendees: before, notes: 'Only the notes' })
  })

  it('adds nobody when only the window is left, and keeps the highlight in sight', async () => {
    const { box } = await startNew()
    await userEvent.click(box)
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView')
    await userEvent.keyboard('{ArrowDown}{ArrowDown}')
    expect(scrolled.mock.contexts.at(-1)).toBe(screen.getByRole('option', { selected: true }))
    scrolled.mockRestore()
    fireEvent.blur(box)
    expect(screen.queryByRole('list', { name: 'Who came, so far' })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { selected: true })).toBeInTheDocument()
  })

  it('tells apart two of one name, and keeps a comma in a name', async () => {
    const { me, team } = await setup()
    for (const name of ['Sam Smith', 'Sam Smith', 'Jane Doe, PhD']) {
      const { id } = await createVolunteer({ name })
      await prisma.teamMembership.create({ data: { teamId: team.id, volunteerId: id } })
    }
    await openNew(team.id, me)
    const box = await screen.findByLabelText('Who came')
    await userEvent.type(box, 'sam')
    expect(screen.getAllByRole('option', { name: 'Sam Smith' })).toHaveLength(2)
    await userEvent.keyboard('{ArrowDown}{Enter}')
    await userEvent.type(box, 'sam{ArrowDown}{Enter}')
    await userEvent.type(box, 'jane{ArrowDown}{Enter}')
    await userEvent.type(box, 'sam')
    expect(screen.queryByRole('option', { name: 'Sam Smith' })).not.toBeInTheDocument()
    expect(names()).toEqual(['Sam Smith', 'Sam Smith', 'Jane Doe, PhD'])
    await userEvent.clear(box)
    await click('Remove Jane Doe, PhD')
    await userEvent.type(box, 'jane doe, phd{Enter}')
    expect(names()).toEqual(['Sam Smith', 'Sam Smith', 'Jane Doe, PhD'])
  })

  it('takes a pasted list apart, and leaves the keys of an input method alone', async () => {
    const { box } = await startNew()
    await userEvent.click(box)
    await userEvent.paste('Ann\r\nBo\n')
    expect(names()).toEqual(['Ann', 'Bo'])
    await userEvent.type(box, 'Half')
    ;(box as HTMLInputElement).setSelectionRange(0, 4)
    await userEvent.paste('Di\nEd')
    expect(names()).toEqual(['Ann', 'Bo', 'Di', 'Ed'])
    await userEvent.paste('Cy')
    expect(box).toHaveValue('Cy')
    fireEvent.keyDown(box, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(box, { key: 'Enter', keyCode: 229 })
    expect(box).toHaveValue('Cy')
    // So that a phone's keyboard adds the name, and does not move on to the next field.
    expect(box).toHaveAttribute('enterkeyhint', 'enter')
  })

  it('keeps a name still in the box when the page goes away', async () => {
    const { me, team, meeting } = await setup()
    const page = await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await userEvent.type(screen.getByLabelText('Who came'), 'Half na')
    page.unmount()
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Carry on writing' }))
    expect(names()).toEqual(['Ann, a guest', 'Half na'])
  })

  it('lets go of the box when a colleague changes the names', async () => {
    const { me, colleague, team, meeting } = await setup()
    await openMeeting(team.id, meeting.id, me)
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }))
    await userEvent.type(screen.getByLabelText('Who came'), '{Backspace}')
    await retype('Notes', 'Mine')
    await savedElsewhere(meeting.id, colleague, { attendees: 'Bo' })
    await save()
    await screen.findByText(/Not saved yet/)
    expect(names()).toEqual(['Bo'])
    expect(screen.getByLabelText('Who came')).toHaveValue('')
  })

  it('leaves text from before exactly as it was, unless it is edited', async () => {
    const { me, team, meeting } = await setup()
    const before = 'Sam, Alex, and a guest from another group\n\n Robin'
    await prisma.meeting.update({ where: { id: meeting.id }, data: { attendees: before } })
    await openMeeting(team.id, meeting.id, me)
    const shown = await screen.findByRole('list', { name: 'Who came' })
    expect(within(shown).getAllByRole('listitem')).toHaveLength(2)
    await click('Edit')
    const box = screen.getByLabelText('Who came')
    await userEvent.type(box, '{Backspace}')
    expect(box).toHaveValue(' Robin')
    await retype('Notes', 'Only the notes')
    await saveAndClose()
    const stored = async () =>
      (await prisma.meeting.findUniqueOrThrow({ where: { id: meeting.id } })).attendees
    expect(await stored()).toBe(before)

    await click('Edit')
    await userEvent.click(screen.getByRole('button', { name: /^Remove +Robin$/ }))
    const again = screen.getByLabelText('Who came')
    await userEvent.keyboard('{ArrowDown}{Backspace}{Enter}')
    expect(names()).toEqual(['Sam, Alex, and a guest from another group'])
    // A key held down stops at the names.
    fireEvent.keyDown(again, { key: 'Backspace', repeat: true })
    expect(again).toHaveValue('')
    await userEvent.type(again, '{Backspace}')
    await userEvent.type(again, '{Backspace}{Enter}')
    expect(names()).toEqual(['Sam', 'Alex', 'and a guest from another grou'])
  })

  it('says when there is no room, and adds nothing', async () => {
    const { box } = await startNew()
    await userEvent.click(box)
    await userEvent.paste('x'.repeat(1995))
    await userEvent.keyboard('{Enter}')
    await userEvent.type(box, 'Annabel')
    expect(box).toHaveValue('Anna')
    await userEvent.clear(box)
    await userEvent.type(box, 'col{ArrowDown}{Enter}')
    expect(screen.getByText(/There is no room for more names/)).toBeInTheDocument()
    expect(names()).toHaveLength(1)
    expect(box).toHaveValue('col')
  })
})
