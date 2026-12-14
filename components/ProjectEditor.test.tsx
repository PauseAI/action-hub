import { describe, it, expect, vi, afterEach } from 'vitest'
import { screen, waitFor, fireEvent, cleanup, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { prisma } from '@/lib/prisma'
import {
  createVolunteer,
  createAdmin,
  createProject,
  createTask,
  createSkill,
  createTeam,
  createChapter,
  createMember,
  createChapterLead,
  createLocalGroup,
} from '@/test/factories'
import { renderApp } from '@/test/render'
import { holdNextFetch, requestsTo } from '@/test/rpc-fetch'
import { navigation } from '@/test/next-navigation'
import ProjectEditor from './ProjectEditor'
import { dismissToast } from '@/test/toast'

const mount = (
  props: React.ComponentProps<typeof ProjectEditor>,
  as: Awaited<ReturnType<typeof createVolunteer>>,
) => renderApp(<ProjectEditor {...props} />, { as })

const row = (id: number) => prisma.workItem.findUniqueOrThrow({ where: { id } })
const blur = (el: HTMLElement) => fireEvent.blur(el)

afterEach(() => vi.restoreAllMocks())

describe('ProjectEditor — new volunteer proposal', () => {
  it('saves a draft by itself once enough is written, and leaves the form where it is', async () => {
    const me = await createVolunteer()
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    expect(screen.getByText(/reviewed by PauseAI team leads/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Your draft saves automatically')
    // There is no Save draft step, and nothing to delete before a draft exists.
    expect(screen.queryByRole('button', { name: 'Save draft' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(await screen.findByText('A title is required, even for a draft.')).toBeInTheDocument()

    const sawSpinner = screen.findByText('Autosaving', {}, { timeout: 20_000 })
    await userEvent.type(screen.getByLabelText('Project title'), 'My idea')
    await userEvent.type(screen.getByLabelText('Description'), 'Some words')
    // A proposal is a skeleton: effort, dates and skills wait for Planning.
    for (const later of [
      'Hours per week',
      'Start date',
      'Duration (days)',
      'Total hours (estimate)',
    ])
      expect(screen.queryByLabelText(later)).toBeNull()
    expect(screen.queryByText('Skills needed')).toBeNull()
    await userEvent.click(screen.getByLabelText(/I want to lead this project/))
    // The address moving to the edit page is the sign the draft was created.
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/projects\/\d+\/edit$/), {
      timeout: 20_000,
    })
    // Still a skeleton while the new draft loads: the Planning fields never flash in.
    expect(screen.queryByLabelText('Hours per week')).toBeNull()
    await sawSpinner
    expect(await prisma.workItem.count({ where: { creatorId: me.id } })).toBe(1)
    const draft = await prisma.workItem.findFirstOrThrow({ where: { creatorId: me.id } })
    expect(draft).toMatchObject({ status: 'draft', isOrgProposed: false })
    // Under load the draft can be created before the last keystrokes or the ownership click,
    // which then save onto it.
    await waitFor(
      async () => {
        expect((await row(draft.id)).title).toBe('My idea')
        expect((await row(draft.id)).assigneeId).toBe(me.id)
      },
      { timeout: 20_000 },
    )
    // The address moves to the edit page without a navigation, so the form is never replaced.
    await waitFor(() => expect(window.location.pathname).toBe(`/projects/${draft.id}/edit`))
    expect(navigation.replace).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Project title')).toHaveValue('My idea')
    // Once the draft exists, fields commit on blur.
    const link = await screen.findByLabelText('Collaboration doc / link (optional)')
    fireEvent.change(link, { target: { value: 'https://example.com/plan' } })
    blur(link)
    await waitFor(async () =>
      expect((await row(draft.id)).collaborationLink).toBe('https://example.com/plan'),
    )
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Last saved/))
    // Delete draft follows the refetched project, not the save itself.
    expect(
      await screen.findByRole('button', { name: 'Delete draft' }, { timeout: 20_000 }),
    ).toBeInTheDocument()
  })

  it('waits until there is something to save, and can start from the description alone', async () => {
    const me = await createVolunteer()
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'Hi')
    await new Promise((r) => setTimeout(r, 2000))
    expect(await prisma.workItem.count({ where: { creatorId: me.id } })).toBe(0)

    await userEvent.clear(screen.getByLabelText('Project title'))
    await userEvent.type(
      screen.getByLabelText('Description'),
      'A description long enough to start a draft.',
    )
    await waitFor(
      async () =>
        expect(
          await prisma.workItem.findFirst({ where: { creatorId: me.id }, select: { title: true } }),
        ).toEqual({ title: 'Untitled draft' }),
      { timeout: 5000 },
    )
    // The blank title is not pushed over the placeholder when the field is left.
    blur(screen.getByLabelText('Project title'))
    await new Promise((r) => setTimeout(r, 300))
    expect((await prisma.workItem.findFirstOrThrow({ where: { creatorId: me.id } })).title).toBe(
      'Untitled draft',
    )
  })

  it('adding a task creates the draft first; Cancel leaves', async () => {
    const me = await createVolunteer()
    const onCancel = vi.fn()
    await mount({ variant: 'volunteer', onCancel }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    expect(screen.getByRole('button', { name: 'Add to outline' })).toBeDisabled()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('Outline item'), 'First task')
    await userEvent.click(screen.getByRole('button', { name: 'Add to outline' }))
    expect(await screen.findByText('A title is required, even for a draft.')).toBeInTheDocument()
    // Too short to autosave, so the timer cannot start a create under the Add to outline click.
    await userEvent.type(screen.getByLabelText('Project title'), 'Go')
    // An outline item is a title: dates, helpers and what to submit wait for Planning.
    expect(screen.queryByRole('button', { name: 'More details' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Add to outline' }))
    const draft = await waitFor(async () =>
      prisma.workItem.findFirstOrThrow({ where: { creatorId: me.id, type: 'PROJECT' } }),
    )
    await waitFor(async () =>
      expect(await prisma.workItem.count({ where: { parentId: draft.id } })).toBe(1),
    )
    // The just-created draft's first load may have raced the task insert; the editor must still show it.
    const edit = await screen.findByRole('button', { name: 'Edit First task' })
    expect(await prisma.workItem.findFirstOrThrow({ where: { parentId: draft.id } })).toMatchObject(
      { title: 'First task', isOutline: true, helpersWanted: null, featuredAsQuickTask: false },
    )
    expect(screen.getByLabelText('Outline item', { selector: '#new-task-title' })).toHaveValue('')
    // Each item is one line until opened, and can carry a note.
    expect(screen.queryByLabelText('Note (optional)')).toBeNull()
    await userEvent.click(edit)
    expect(screen.getByLabelText('Note (optional)')).toBeInTheDocument()
  })

  it('makes one draft when Add task lands while a create is already in flight', async () => {
    const me = await createVolunteer()
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    // A title too short to autosave, so the clicks below make the only create.
    await userEvent.type(screen.getByLabelText('Project title'), 'Go')
    await userEvent.type(screen.getByLabelText('Outline item'), 'Step')
    const add = screen.getByRole('button', { name: 'Add to outline' })
    // Two clicks before either has re-rendered, so the button is still enabled for the second:
    // both reach the create together.
    act(() => {
      fireEvent.click(add)
      fireEvent.click(add)
    })
    await waitFor(
      async () =>
        expect(
          await prisma.workItem.count({ where: { parent: { creatorId: me.id, title: 'Go' } } }),
        ).toBeGreaterThan(0),
      { timeout: 20_000 },
    )
    expect(
      await prisma.workItem.count({
        where: { creatorId: me.id, type: 'PROJECT', title: 'Go' },
      }),
    ).toBe(1)
  })

  it('saves edits made while the draft is still being created', async () => {
    const me = await createVolunteer()
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'Go')
    await userEvent.type(screen.getByLabelText('Outline item'), 'Step')
    // The create is sent on the click; the title, ownership and seeking-help changes come
    // before it lands, perhaps before the session has loaded too.
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to outline' }))
      fireEvent.change(screen.getByLabelText('Project title'), { target: { value: 'Go far' } })
      fireEvent.click(screen.getByLabelText(/I want to lead this project/))
      fireEvent.click(screen.getByLabelText('Help / contributors'))
    })
    await waitFor(
      async () => {
        const draft = await prisma.workItem.findFirstOrThrow({
          where: { creatorId: me.id, type: 'PROJECT' },
        })
        expect(draft.title).toBe('Go far')
        expect(draft.assigneeId).toBe(me.id)
        expect(draft.isSeekingHelp).toBe(false)
      },
      { timeout: 20_000 },
    )
  })

  it('adds no task when the draft it needs cannot be created', async () => {
    const me = await createVolunteer()
    for (let i = 0; i < 2; i++)
      await createProject({ status: 'draft', creatorId: me.id, isOrgProposed: false })
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'One too many')
    await userEvent.type(screen.getByLabelText('Outline item'), 'Orphan')
    // On a slow run the autosave's own draft create is in flight here, and the button reads
    // "Adding…" until it fails.
    await userEvent.click(await screen.findByRole('button', { name: 'Add to outline' }))
    expect(await screen.findByText(/already have 2 drafts/)).toBeInTheDocument()
    expect(await prisma.workItem.count({ where: { title: 'Orphan' } })).toBe(0)
  })

  it('submits a proposal with no tasks at all', async () => {
    const me = await createVolunteer()
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'One click')
    // Submit creates the draft itself, with no task required first.
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await screen.findByText('Submit draft for review?')
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Submit' }))
    await screen.findByText('Submit draft for review?')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByText('Submit draft for review?')).toBeNull())
    await userEvent.click(await screen.findByRole('button', { name: 'Submit' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))
    await screen.findByText('Draft submitted for review!')
    const draft = await prisma.workItem.findFirstOrThrow({
      where: { creatorId: me.id, type: 'PROJECT' },
      include: { children: true },
    })
    expect(draft.status).toBe('pending_review')
    expect(draft.children).toHaveLength(0)
  })

  it('does not open the publish modal when the no-task draft it needs cannot be created', async () => {
    const me = await createVolunteer()
    for (let i = 0; i < 2; i++)
      await createProject({ status: 'draft', creatorId: me.id, isOrgProposed: false })
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'One too many, no tasks')
    await userEvent.click(await screen.findByRole('button', { name: 'Submit' }))
    expect(await screen.findByText(/already have 2 drafts/)).toBeInTheDocument()
    expect(screen.queryByText('Submit draft for review?')).toBeNull()
  })

  it('lets a task be added after the proposal before submitting', async () => {
    const me = await createVolunteer()
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'One click')
    await userEvent.type(screen.getByLabelText('Outline item'), 'First step')
    // The title's autosave creates the draft, and the button reads "Adding…" until it has.
    await userEvent.click(
      await screen.findByRole('button', { name: 'Add to outline' }, { timeout: 20_000 }),
    )
    // Submit before the task's save lands would read the draft before the task is in it.
    // Remove only renders for a saved outline item.
    await screen.findByRole('button', { name: 'Remove First step' }, { timeout: 20_000 })
    const submit = await screen.findByRole('button', { name: 'Submit' })
    await waitFor(() => expect(submit).toBeEnabled())
    await userEvent.click(submit)
    // The dialog opens only after a fresh read of the draft's tasks.
    await screen.findByText('Submit draft for review?', {}, { timeout: 20_000 })
    await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))
    await screen.findByText('Draft submitted for review!')
    const draft = await prisma.workItem.findFirstOrThrow({
      where: { creatorId: me.id, type: 'PROJECT' },
    })
    expect(draft.status).toBe('pending_review')
  })

  it('keeps a start date and duration typed before an org draft is first saved', async () => {
    const me = await createAdmin()
    await mount({ variant: 'admin' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'Dated')
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2026-07-01' } })
    fireEvent.change(screen.getByLabelText('Duration (days)'), { target: { value: '10' } })
    await waitFor(
      async () => expect(await prisma.workItem.count({ where: { creatorId: me.id } })).toBe(1),
      { timeout: 5000 },
    )
    expect(await prisma.workItem.findFirstOrThrow({ where: { creatorId: me.id } })).toMatchObject({
      startDate: new Date('2026-07-01T00:00:00Z'),
      durationDays: 10,
    })
  })

  it('Cancel falls back to router.back() without onCancel, and admins publish org projects directly', async () => {
    const admin = await createAdmin()
    await mount({ variant: 'admin' }, admin)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    expect(screen.queryByText(/reviewed by PauseAI/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(navigation.back).toHaveBeenCalled()
    await userEvent.type(screen.getByLabelText('Project title'), 'Org thing')
    // An org project still needs a task before it can go live, with nothing to review it first.
    await userEvent.click(screen.getByRole('button', { name: 'Publish' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Add at least one task before submitting.',
    )
    expect(screen.queryByText('Publish this project?')).toBeNull()

    // An org draft's tasks are real from the start, details and all.
    await userEvent.type(screen.getByLabelText('Task title'), 'T1')
    await userEvent.click(screen.getByRole('button', { name: 'More details' }))
    await userEvent.type(screen.getByLabelText('Details (optional)'), 'detail')
    await userEvent.type(screen.getByLabelText('Helpers wanted (optional)'), '3')
    await userEvent.type(screen.getByLabelText('What to submit (optional)'), 'A link')
    // Not yet live, so its tasks can't go on the quick tasks page.
    expect(screen.queryByRole('checkbox', { name: /quick task/i })).toBeNull()
    // The title's autosave turns the button into a disabled "Adding…" while it creates the draft,
    // which can happen between finding the button and clicking it, so the draft comes first.
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/projects\/\d+\/edit$/), {
      timeout: 20_000,
    })
    await userEvent.click(
      await screen.findByRole('button', { name: 'Add task' }, { timeout: 20_000 }),
    )
    // Publish counts the saved tasks, so it waits for the saved task's row.
    await screen.findByRole('button', { name: 'Delete task T1' }, { timeout: 20_000 })
    expect(screen.queryByRole('alert')).toBeNull()
    const draft = await prisma.workItem.findFirstOrThrow({
      where: { creatorId: admin.id, type: 'PROJECT' },
    })
    expect(draft.isOrgProposed).toBe(true)
    await waitFor(
      async () =>
        expect(
          await prisma.workItem.findFirst({ where: { title: 'T1', creatorId: admin.id } }),
        ).toMatchObject({
          description: 'detail',
          helpersWanted: 3,
          submissionPrompt: 'A link',
          isOutline: false,
        }),
      { timeout: 20_000 },
    )
    // The form folds its details away for the next task.
    expect(screen.queryByLabelText('Helpers wanted (optional)')).toBeNull()
    await userEvent.click(await screen.findByRole('button', { name: 'Publish' }))
    // The dialog opens only once a fresh copy of the project has been fetched.
    expect(await screen.findByText('Publish this project?')).toBeInTheDocument()
    await userEvent.click(screen.getAllByRole('button', { name: 'Publish' })[1])
    await waitFor(async () => expect((await row(draft.id)).status).toBe('ready'))
    expect(await screen.findByText('Project published!')).toBeInTheDocument()
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith(`/projects/${draft.id}`), {
      timeout: 3000,
    })
  })
})

/** Types enough for a new project to save itself, and returns it once it has. */
async function writeDraft(creatorId: number) {
  await userEvent.type(screen.getByLabelText('Project title'), 'Team idea')
  await userEvent.type(screen.getByLabelText('Description'), 'Enough words to save a draft.')
  return waitFor(() => prisma.workItem.findFirstOrThrow({ where: { creatorId } }), {
    timeout: 20_000,
  })
}

describe('ProjectEditor — priority, type and team on a proposal', () => {
  it('leaves them to the reviewers when the proposer runs no team', async () => {
    const chapter = await createChapter()
    const me = await createMember(chapter)
    const team = await createTeam({ nationalChapterId: chapter.id })
    await prisma.teamMembership.create({ data: { teamId: team.id, volunteerId: me.id } })
    await mount({ variant: 'volunteer' }, me)
    await screen.findByLabelText('Project title')
    // The team list has loaded by the time a draft exists.
    const draft = await writeDraft(me.id)
    expect(draft).toMatchObject({ urgency: 'medium', teamId: null })
    for (const name of ['Select priority', 'Select project type', 'Select team'])
      expect(screen.queryByRole('button', { name })).toBeNull()
  })

  it('starts a team leader in the one team they lead, and offers only teams they lead', async () => {
    const chapter = await createChapter()
    const me = await createMember(chapter)
    const [led, joined] = [
      await createTeam({ nationalChapterId: chapter.id }),
      await createTeam({ nationalChapterId: chapter.id }),
    ]
    await prisma.teamMembership.createMany({
      data: [
        { teamId: led.id, volunteerId: me.id, role: 'leader' },
        { teamId: joined.id, volunteerId: me.id },
      ],
    })
    await mount({ variant: 'volunteer' }, me)
    // The team list loads after the form, and the default follows it.
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Select team' })).toHaveTextContent(led.name),
    )
    expect(screen.queryByRole('button', { name: 'Select priority' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Select team' }))
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual([
      'No team: visible to everyone',
      led.name,
    ])
    await userEvent.keyboard('{Escape}')
    expect((await writeDraft(me.id)).teamId).toBe(led.id)
  })

  it('starts a team deputy in the team they deputise for, as it does a leader', async () => {
    const chapter = await createChapter()
    const me = await createMember(chapter)
    const team = await createTeam({ nationalChapterId: chapter.id })
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: me.id, role: 'deputy' },
    })
    await mount({ variant: 'volunteer', teamId: team.id }, me)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Select team' })).toHaveTextContent(team.name),
    )
    expect((await writeDraft(me.id)).teamId).toBe(team.id)
  })

  it('offers no team a leader leads in another chapter, nor moves one a reviewer chose', async () => {
    const [chapter, other] = [await createChapter(), await createChapter()]
    const me = await createMember(chapter)
    const abroad = await createTeam({ nationalChapterId: other.id })
    const chosen = await createTeam({ nationalChapterId: chapter.id })
    await prisma.teamMembership.create({
      data: { teamId: abroad.id, volunteerId: me.id, role: 'leader' },
    })
    await mount({ variant: 'volunteer', teamId: abroad.id }, me)
    await screen.findByLabelText('Project title')
    expect((await writeDraft(me.id)).teamId).toBeNull()
    expect(screen.queryByRole('button', { name: 'Select team' })).toBeNull()

    cleanup()
    const project = await createProject({
      creatorId: me.id,
      assigneeId: me.id,
      status: 'needs_discussion',
      nationalChapterId: chapter.id,
      teamId: chosen.id,
      title: 'Placed',
    })
    await mount({ projectId: project.id }, me)
    await screen.findByDisplayValue('Placed')
    expect(screen.queryByRole('button', { name: 'Select team' })).toBeNull()
  })

  it('puts a global admin’s project in the chapter of the team it was opened from', async () => {
    const admin = await createAdmin()
    const chapter = await createChapter()
    const team = await createTeam({ nationalChapterId: chapter.id })
    await mount({ variant: 'admin', teamId: team.id }, admin)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Select chapter' })).toHaveTextContent(
        chapter.name,
      ),
    )
    expect(await writeDraft(admin.id)).toMatchObject({
      teamId: team.id,
      nationalChapterId: chapter.id,
    })
  })

  it('starts in the team it was opened from, and lets staff set the priority', async () => {
    const chapter = await createChapter()
    const me = await createChapterLead(chapter)
    await createTeam({ nationalChapterId: chapter.id })
    const second = await createTeam({ nationalChapterId: chapter.id })
    await mount({ variant: 'volunteer', teamId: second.id }, me)
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Select team' })).toHaveTextContent(second.name),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Select priority' }))
    await userEvent.click(screen.getByRole('option', { name: /High/ }))
    expect(screen.getByRole('button', { name: 'Select project type' })).toBeInTheDocument()
    expect(await writeDraft(me.id)).toMatchObject({ teamId: second.id, urgency: 'high' })
  })
})

describe('ProjectEditor — a first task typed while the autosave lands', () => {
  it('keeps what was typed while the new draft loads', async () => {
    const admin = await createAdmin()
    await mount({ variant: 'admin' }, admin)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    // The draft's first read is held, so the gap between its create and its load stays open.
    const release = holdNextFetch('projects/getById')
    await userEvent.type(screen.getByLabelText('Project title'), 'Org thing')
    await userEvent.type(screen.getByLabelText('Task title'), 'T1')
    await userEvent.click(screen.getByRole('button', { name: 'More details' }))
    await userEvent.type(screen.getByLabelText('Details (optional)'), 'detail')
    await waitFor(() => expect(window.location.pathname).toMatch(/^\/projects\/\d+\/edit$/), {
      timeout: 20_000,
    })
    expect(screen.getByLabelText('Task title')).toHaveValue('T1')
    expect(screen.getByLabelText('Details (optional)')).toHaveValue('detail')
    release()
    await waitFor(() => expect(requestsTo('projects/getById')).toHaveLength(1))
    await userEvent.click(
      await screen.findByRole('button', { name: 'Add task' }, { timeout: 20_000 }),
    )
    expect(await screen.findByRole('button', { name: 'Delete task T1' })).toBeInTheDocument()
    expect(
      await prisma.workItem.findFirst({ where: { title: 'T1', creatorId: admin.id } }),
    ).toMatchObject({ description: 'detail' })
  })
})

describe('ProjectEditor — autosave line', () => {
  it('says when changes last saved, task changes included, and retries a failed save', async () => {
    const me = await createVolunteer()
    const project = await createProject({ creatorId: me.id, status: 'draft', title: 'Autosaved' })
    await mount({ projectId: project.id }, me)
    const title = await screen.findByDisplayValue('Autosaved')
    const line = () => screen.getByRole('status')
    expect(line()).toHaveTextContent('Changes save automatically.')
    expect(line()).not.toHaveTextContent('Last saved')

    await userEvent.type(screen.getByLabelText('Outline item'), 'New task')
    await userEvent.click(screen.getByRole('button', { name: 'Add to outline' }))
    await waitFor(() => expect(line()).toHaveTextContent(/Last saved \d/))

    // A save that fails says so and can be retried once the cause is gone.
    const someoneElse = await createVolunteer()
    await prisma.workItem.update({
      where: { id: project.id },
      data: { creatorId: someoneElse.id },
    })
    fireEvent.change(title, { target: { value: 'Renamed' } })
    blur(title)
    await waitFor(() => expect(line()).toHaveTextContent("Couldn't save."))
    await prisma.workItem.update({ where: { id: project.id }, data: { creatorId: me.id } })
    await userEvent.click(within(line()).getByRole('button', { name: 'Retry' }))
    await waitFor(async () => expect((await row(project.id)).title).toBe('Renamed'))
    await waitFor(() => expect(line()).toHaveTextContent(/Last saved/))
  })
})

describe('ProjectEditor — editing an existing project', () => {
  it('loads the project, autosaves each field on change/blur, and manages tasks', async () => {
    const chapter = await createChapter()
    const group = await createLocalGroup({
      country: chapter.country,
      nationalChapterId: chapter.id,
    })
    const me = await createChapterLead(chapter)
    const team = await createTeam({ nationalChapterId: chapter.id })
    const skill = await createSkill()
    // An org draft has the whole form: it skips review and Planning.
    const project = await createProject({
      creatorId: me.id,
      status: 'draft',
      isOrgProposed: true,
      title: 'Draft',
      description: 'D',
      skills: { create: [{ skillId: (await createSkill()).id }] },
      projectType: 'sprint',
      nationalChapterId: chapter.id,
      timeCommitmentHoursPerWeek: 2,
      startDate: new Date('2026-05-01T00:00:00Z'),
    })
    const task = await createTask(project.id, { title: 'Old title', description: null })
    await mount({ projectId: project.id }, me)
    expect(screen.getByText('Loading project…')).toBeInTheDocument()
    const title = await screen.findByDisplayValue('Draft')
    expect(screen.queryByRole('alert')).toBeNull()
    // Blurring untouched fields writes nothing.
    blur(title)
    blur(screen.getByLabelText('Description'))
    blur(screen.getByLabelText('Estimated duration'))

    fireEvent.change(title, { target: { value: ' Draft 2 ' } })
    blur(title)
    await waitFor(async () => expect((await row(project.id)).title).toBe('Draft 2'))
    blur(title) // unchanged → no write
    const desc = screen.getByLabelText('Description')
    fireEvent.change(desc, { target: { value: 'New desc' } })
    blur(desc)
    await waitFor(async () => expect((await row(project.id)).description).toBe('New desc'))
    blur(desc)

    await userEvent.click(screen.getByRole('button', { name: 'Select project type' }))
    await userEvent.click(screen.getByRole('option', { name: /Time-boxed/ }))
    await waitFor(async () => expect((await row(project.id)).projectType).toBe('container'))
    const duration = screen.getByLabelText('Estimated duration')
    fireEvent.change(duration, { target: { value: '6 weeks' } })
    blur(duration)
    await waitFor(async () => expect((await row(project.id)).estimatedDuration).toBe('6 weeks'))
    blur(duration)

    const hours = screen.getByLabelText('Hours per week')
    blur(hours) // unchanged
    fireEvent.change(hours, { target: { value: '' } })
    blur(hours)
    await waitFor(async () => expect((await row(project.id)).timeCommitmentHoursPerWeek).toBeNull())

    await userEvent.click(screen.getByRole('button', { name: 'Select priority' }))
    await userEvent.click(screen.getByRole('option', { name: /High/ }))
    await waitFor(async () => expect((await row(project.id)).urgency).toBe('high'))

    // In person is anywhere in the country until it names a place; a local group or a town is
    // saved once named, and the chapter's groups are offered.
    const where = { name: 'Select whether the project happens online or in person' }
    const place = { name: 'Select where in person' }
    expect((await row(project.id)).reach).toBe('REMOTE')
    await userEvent.click(screen.getByRole('button', where))
    await userEvent.click(await screen.findByRole('option', { name: 'Online' }))
    await userEvent.click(screen.getByRole('button', where))
    await userEvent.click(await screen.findByRole('option', { name: 'In person' }))
    await waitFor(async () => expect((await row(project.id)).reach).toBe('NATIONWIDE'))
    await userEvent.click(screen.getByRole('button', where))
    await userEvent.click(await screen.findByRole('option', { name: 'In person' }))
    await userEvent.click(screen.getByRole('button', place))
    await userEvent.click(await screen.findByRole('option', { name: 'In a local group' }))
    expect((await row(project.id)).reach).toBe('NATIONWIDE')
    await userEvent.click(screen.getByRole('button', { name: 'Select local group' }))
    await userEvent.click(await screen.findByRole('option', { name: group.name }))
    await waitFor(async () =>
      expect(await row(project.id)).toMatchObject({ reach: 'LOCAL', localGroupId: group.id }),
    )
    await userEvent.click(screen.getByRole('button', place))
    await userEvent.click(await screen.findByRole('option', { name: 'In a town or city' }))
    const town = screen.getByLabelText('Town or city')
    blur(town) // nothing named yet → no write
    fireEvent.change(town, { target: { value: ' Leeds ' } })
    blur(town)
    await waitFor(async () =>
      expect(await row(project.id)).toMatchObject({
        reach: 'CITY',
        city: 'Leeds',
        localGroupId: null,
      }),
    )
    blur(town) // unchanged → no write
    // A town is required: emptying it puts back the saved one.
    fireEvent.change(town, { target: { value: '' } })
    blur(town)
    expect(town).toHaveValue('Leeds')
    await userEvent.click(screen.getByRole('button', place))
    await userEvent.click(await screen.findByRole('option', { name: 'In a local group' }))
    await userEvent.click(screen.getByRole('button', place))
    await userEvent.click(await screen.findByRole('option', { name: 'In a town or city' }))
    await userEvent.click(screen.getByRole('button', place))
    await userEvent.click(await screen.findByRole('option', { name: 'Anywhere in the country' }))
    await waitFor(async () =>
      expect(await row(project.id)).toMatchObject({ reach: 'NATIONWIDE', city: null }),
    )
    await userEvent.click(screen.getByRole('button', where))
    await userEvent.click(await screen.findByRole('option', { name: 'Online' }))
    await waitFor(async () =>
      expect(await row(project.id)).toMatchObject({ reach: 'REMOTE', localGroupId: null }),
    )
    expect(screen.queryByRole('button', { name: 'Select chapter' })).toBeNull()

    await userEvent.click(screen.getByRole('button', { name: 'Select team' }))
    await userEvent.click(await screen.findByRole('option', { name: team.name }))
    await waitFor(async () => expect((await row(project.id)).teamId).toBe(team.id))

    const start = screen.getByLabelText('Start date')
    blur(start) // unchanged
    fireEvent.change(start, { target: { value: '2026-06-01' } })
    blur(start)
    await waitFor(async () =>
      expect((await row(project.id)).startDate).toEqual(new Date('2026-06-01T00:00:00Z')),
    )
    const days = screen.getByLabelText('Duration (days)')
    blur(days)
    fireEvent.change(days, { target: { value: '12' } })
    blur(days)
    await waitFor(async () => expect((await row(project.id)).durationDays).toBe(12))

    const deadline = screen.getByLabelText('Deadline (optional)')
    blur(deadline) // unchanged
    fireEvent.change(deadline, { target: { value: '2026-07-31' } })
    blur(deadline)
    await waitFor(async () =>
      expect((await row(project.id)).deadline).toEqual(new Date('2026-07-31T00:00:00Z')),
    )

    const link = screen.getByLabelText(/Collaboration doc/)
    blur(link)
    fireEvent.change(link, { target: { value: 'https://doc' } })
    blur(link)
    await waitFor(async () => expect((await row(project.id)).collaborationLink).toBe('https://doc'))

    await userEvent.click(await screen.findByLabelText(skill.name))
    await waitFor(async () =>
      expect(await prisma.workItemSkill.count({ where: { workItemId: project.id } })).toBe(2),
    )

    await userEvent.click(screen.getByLabelText('Help / contributors'))
    await waitFor(async () => expect((await row(project.id)).isSeekingHelp).toBe(true))
    await userEvent.click(screen.getByLabelText('Accept submitted work automatically'))
    await waitFor(async () => expect((await row(project.id)).autoAcceptTasks).toBe(false))
    await userEvent.click(screen.getByLabelText('Always ask me'))
    await waitFor(async () => expect((await row(project.id)).alwaysAskToJoin).toBe(true))
    expect(screen.getByLabelText('Show timeline')).not.toBeChecked()
    await userEvent.click(screen.getByLabelText('Show timeline'))
    await waitFor(async () => expect((await row(project.id)).showTimeline).toBe(true))
    await userEvent.click(screen.getByLabelText(/I want to lead/))
    await waitFor(async () => expect((await row(project.id)).assigneeId).toBe(me.id))
    await userEvent.click(screen.getByLabelText('This project needs an owner / lead'))
    await waitFor(async () => expect((await row(project.id)).assigneeId).toBeNull())

    // A task is one line, its title opening it as well as Edit; Done folds it away again.
    expect(screen.queryByDisplayValue('Old title')).toBeNull()
    await userEvent.click(screen.getByText('Old title'))
    expect(screen.getByDisplayValue('Old title')).toHaveFocus()
    await userEvent.click(screen.getByRole('button', { name: 'Done editing Old title' }))
    expect(screen.queryByDisplayValue('Old title')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Edit Old title' }))

    // Task edits save on blur only when changed; delete asks for confirmation.
    const taskTitle = screen.getByDisplayValue('Old title')
    blur(taskTitle)
    fireEvent.change(taskTitle, { target: { value: 'New title' } })
    blur(taskTitle)
    await waitFor(async () => expect((await row(task.id)).title).toBe('New title'))
    // A blank title is never saved: the row goes on naming the task as saved, and folding it
    // away puts the saved title back in the field.
    fireEvent.change(taskTitle, { target: { value: '   ' } })
    blur(taskTitle)
    await userEvent.click(await screen.findByRole('button', { name: 'Done editing New title' }))
    await userEvent.click(screen.getByRole('button', { name: 'Edit New title' }))
    expect(screen.getByDisplayValue('New title')).toBeInTheDocument()
    fireEvent.change(screen.getByDisplayValue('New title'), { target: { value: '   ' } })
    const taskDesc = screen.getByLabelText('Details (optional)', {
      selector: `#task-desc-${task.id}`,
    })
    fireEvent.change(taskDesc, { target: { value: 'more' } })
    fireEvent.change(screen.getByLabelText('Task title', { selector: `#task-title-${task.id}` }), {
      target: { value: 'New title' },
    })
    blur(taskDesc)
    await waitFor(async () => expect((await row(task.id)).description).toBe('more'))
    const deleteTaskButton = screen.getByRole('button', { name: 'Delete task New title' })
    await userEvent.click(deleteTaskButton)
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }),
    )
    expect(await row(task.id)).toBeTruthy()
    await userEvent.click(deleteTaskButton)
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete task' }),
    )
    await waitFor(async () =>
      expect(await prisma.workItem.count({ where: { id: task.id } })).toBe(0),
    )

    await userEvent.click(screen.getByRole('button', { name: 'Delete draft' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete draft' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'Delete draft' }))
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete draft' })[1])
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/admin/projects'))
  })

  it('shows the permission notice to a stranger and refuses their edits', async () => {
    const owner = await createVolunteer()
    const stranger = await createVolunteer()
    const project = await createProject({ assigneeId: owner.id, status: 'in_progress' })
    await mount({ projectId: project.id }, stranger)
    expect(await screen.findByRole('alert')).toHaveTextContent('You do not have permission')
    expect(screen.getByLabelText('Project title')).toBeDisabled()
    expect(screen.getByRole('link', { name: 'View project' })).toHaveAttribute(
      'href',
      `/projects/${project.id}`,
    )
    // Dropdowns are not disabled, so a change reaches the server and is refused there.
    await userEvent.click(
      screen.getByRole('button', {
        name: 'Select whether the project happens online or in person',
      }),
    )
    await userEvent.click(screen.getByRole('option', { name: 'In person' }))
    expect(await screen.findByText('Not authorized to edit this project')).toBeInTheDocument()
    await userEvent.click(
      await screen.findByLabelText((await prisma.skill.findFirstOrThrow()).name),
    )
    expect(await prisma.workItemSkill.count({ where: { workItemId: project.id } })).toBe(0)
  })

  it('lets an admin delete a live project, and submits a volunteer draft for review', async () => {
    const admin = await createAdmin()
    const project = await createProject({ status: 'ready' })
    await mount({ projectId: project.id }, admin)
    await screen.findByDisplayValue(project.title)
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    await userEvent.keyboard('{Escape}')
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete project' })[1])
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/projects'))
    expect(await prisma.workItem.count({ where: { id: project.id } })).toBe(0)

    const me = await createVolunteer()
    const draft = await createProject({ status: 'draft', creatorId: me.id, title: 'Submit me' })
    await createTask(draft.id)
    navigation.reset()
    await mount({ projectId: draft.id }, me)
    await screen.findByDisplayValue('Submit me')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))
    await waitFor(async () => expect((await row(draft.id)).status).toBe('pending_review'))
    await waitFor(() => expect(navigation.push).toHaveBeenCalledWith('/dashboard#tab-projects'), {
      timeout: 3000,
    })
  })

  it('reports server errors for deletes and task writes', async () => {
    const me = await createVolunteer()
    const draft = await createProject({ status: 'draft', creatorId: me.id, title: 'Fragile' })
    const task = await createTask(draft.id, { title: 'T' })
    await mount({ projectId: draft.id }, me)
    await screen.findByDisplayValue('Fragile')
    // Pull the rug: the project disappears underneath the editor.
    await prisma.workItem.delete({ where: { id: draft.id } })
    await userEvent.click(screen.getByRole('button', { name: 'Edit T' }))
    const taskTitle = screen.getByDisplayValue('T')
    fireEvent.change(taskTitle, { target: { value: 'T2' } })
    blur(taskTitle)
    expect(await screen.findByText('Project or task not found')).toBeInTheDocument()
    // The row names the task as saved, not the edit that failed.
    expect(screen.getByRole('button', { name: 'Done editing T' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Remove T' }))
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: 'Remove' }),
    )
    expect(await screen.findByText('Project not found')).toBeInTheDocument()
    await userEvent.type(
      screen.getByLabelText('Outline item', { selector: '#new-task-title' }),
      'N',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Add to outline' }))
    await waitFor(() => expect(screen.getAllByText('Project not found').length).toBeGreaterThan(1))
    await userEvent.click(screen.getByRole('button', { name: 'Delete draft' }))
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete draft' })[1])
    expect(await screen.findByText('Draft not found')).toBeInTheDocument()
    // Submitting checks the draft first, and says it has gone.
    for (const dismiss of screen.queryAllByLabelText('Dismiss')) await userEvent.click(dismiss)
    await waitFor(() => expect(screen.queryByText('Project not found')).toBeNull())
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    expect(await screen.findByText('Project not found')).toBeInTheDocument()
    expect(screen.queryByText('Submit draft for review?')).toBeNull()
    void task
  })

  it('opens Submit even when adding a task cancels the read Submit was waiting on', async () => {
    const me = await createVolunteer()
    const draft = await createProject({ status: 'draft', creatorId: me.id, title: 'Busy' })
    await createTask(draft.id)
    await mount({ projectId: draft.id }, me)
    await screen.findByDisplayValue('Busy')
    const release = holdNextFetch('projects/getById')
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    // Nothing on screen changes while Submit reads, so its request is the only sign it has.
    await waitFor(() => expect(requestsTo('projects/getById').length).toBeGreaterThan(1))
    // The new task's save cancels every in-flight read of the project, Submit's among them.
    await userEvent.type(
      screen.getByLabelText('Outline item', { selector: '#new-task-title' }),
      'More',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Add to outline' }))
    expect(await screen.findByText('Submit draft for review?')).toBeInTheDocument()
    expect(screen.queryByText('CancelledError')).toBeNull()
    release()
  })

  it('reports a submit the server refuses', async () => {
    const me = await createVolunteer()
    const draft = await createProject({ status: 'draft', creatorId: me.id, title: 'Moved on' })
    await createTask(draft.id)
    await mount({ projectId: draft.id }, me)
    await screen.findByDisplayValue('Moved on')
    // Submitted from another tab meanwhile.
    await prisma.workItem.update({ where: { id: draft.id }, data: { status: 'pending_review' } })
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Submit for review' }))
    expect(await screen.findByText('Not authorized to publish this draft')).toBeInTheDocument()
  })

  it('reports a failed create and a failed live delete', async () => {
    const admin = await createAdmin()
    const live = await createProject({ status: 'ready', title: 'Live' })
    await mount({ projectId: live.id }, admin)
    await screen.findByDisplayValue('Live')
    await prisma.workItem.delete({ where: { id: live.id } })
    await userEvent.click(screen.getByRole('button', { name: 'Delete project' }))
    await userEvent.click(screen.getAllByRole('button', { name: 'Delete project' })[1])
    expect(await screen.findByText('Project not found')).toBeInTheDocument()

    const me = await createVolunteer()
    for (let i = 0; i < 2; i++)
      await createProject({ status: 'draft', creatorId: me.id, isOrgProposed: false })
    cleanup()
    await mount({ variant: 'volunteer' }, me)
    await waitFor(() => expect(localStorage.getItem('authToken')).toBeTruthy())
    await userEvent.type(screen.getByLabelText('Project title'), 'Third')
    await dismissToast(/already have 2 drafts/)
    // The status line says so and stops trying until Retry is pressed.
    expect(screen.getByRole('status')).toHaveTextContent("Couldn't save.")
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByText(/already have 2 drafts/)
    expect(await prisma.workItem.count({ where: { creatorId: me.id, type: 'PROJECT' } })).toBe(2)
  })
})

describe('ProjectEditor — a global admin', () => {
  it('moves a project to another chapter or the holding pool', async () => {
    const admin = await createAdmin()
    const [from, to] = [await createChapter(), await createChapter()]
    const group = await createLocalGroup({ country: from.country, nationalChapterId: from.id })
    const project = await createProject({
      creatorId: admin.id,
      status: 'draft',
      title: 'Moving',
      nationalChapterId: from.id,
      reach: 'LOCAL',
      localGroupId: group.id,
    })
    await mount({ projectId: project.id }, admin)
    await screen.findByDisplayValue('Moving')
    await userEvent.click(screen.getByRole('button', { name: 'Select chapter' }))
    await userEvent.click(await screen.findByRole('option', { name: to.name }))
    // Its old local group stays behind.
    await waitFor(async () =>
      expect(await row(project.id)).toMatchObject({
        nationalChapterId: to.id,
        reach: 'NATIONWIDE',
        localGroupId: null,
      }),
    )
    await userEvent.click(screen.getByRole('button', { name: 'Select chapter' }))
    await userEvent.click(await screen.findByRole('option', { name: 'Holding pool' }))
    await waitFor(async () => expect((await row(project.id)).nationalChapterId).toBeNull())
    // The pool has no local groups to be local in.
    await userEvent.click(screen.getByRole('button', { name: 'Select where in person' }))
    expect(screen.queryByRole('option', { name: 'In a local group' })).toBeNull()
  })
})

describe('ProjectEditor — a project saying only "across the country"', () => {
  it('asks whether it is online or in person, and no longer offers the old choice', async () => {
    const me = await createVolunteer()
    const project = await createProject({
      creatorId: me.id,
      status: 'draft',
      title: 'Unset',
      reach: 'COUNTRY_WIDE',
    })
    await mount({ projectId: project.id }, me)
    await screen.findByDisplayValue('Unset')
    expect(
      screen.getByText(/doesn.t say whether it happens online or in person/),
    ).toBeInTheDocument()
    const where = { name: 'Select whether the project happens online or in person' }
    expect(screen.getByRole('button', where)).toHaveTextContent('Online or in person?')
    expect(screen.queryByRole('button', { name: 'Select where in person' })).toBeNull()
    await userEvent.click(screen.getByRole('button', where))
    expect(screen.queryByRole('option', { name: /across the country/i })).toBeNull()
    await userEvent.click(await screen.findByRole('option', { name: 'In person' }))
    await waitFor(async () => expect((await row(project.id)).reach).toBe('NATIONWIDE'))
    expect(screen.queryByText(/doesn.t say whether/)).toBeNull()
  })
})

describe('ProjectEditor — an approved project in Planning', () => {
  it('asks for the whole form, total hours included', async () => {
    const me = await createVolunteer()
    const project = await createProject({
      assigneeId: me.id,
      creatorId: me.id,
      status: 'ready',
      plannedAt: null,
      title: 'Planning it',
    })
    await mount({ projectId: project.id }, me)
    await screen.findByDisplayValue('Planning it')
    expect(screen.getByLabelText('Start date')).toBeInTheDocument()
    expect(screen.getByText('Skills needed')).toBeInTheDocument()
    const total = screen.getByLabelText('Total hours (estimate)')
    blur(total)
    fireEvent.change(total, { target: { value: '40' } })
    blur(total)
    await waitFor(async () => expect((await row(project.id)).estimatedTotalHours).toBe(40))
  })
})

describe('ProjectEditor — a planned project sent back for changes', () => {
  it('keeps the whole form, and its tasks are tasks', async () => {
    const me = await createVolunteer()
    const project = await createProject({
      assigneeId: me.id,
      creatorId: me.id,
      status: 'draft',
      plannedAt: new Date(),
      title: 'Planned before',
    })
    await createTask(project.id, { title: 'Real task' })
    await mount({ projectId: project.id }, me)
    await screen.findByDisplayValue('Planned before')
    expect(screen.getByLabelText('Start date')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete task Real task' })).toBeInTheDocument()
  })
})
