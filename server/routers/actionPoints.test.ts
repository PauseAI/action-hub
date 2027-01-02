import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import type { Volunteer } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { outcome } from '@/test/access-matrix'
import {
  chapterFor,
  createAdmin,
  createChapterLead,
  createCoordinator,
  createMeeting,
  createMember,
  createOrganiser,
  createTeam,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { anon, clientAs } from '@/test/rpc'
import { createMcpServer } from '../mcp'

const join = (teamId: number, person: Volunteer) =>
  prisma.teamMembership.create({ data: { teamId, volunteerId: person.id } })

/** A UK team of two, with a meeting. */
async function setup() {
  const uk = await chapterFor('UK')
  const team = await createTeam({ nationalChapterId: uk.id })
  const ann = await createMember(uk, { name: 'Ann Adder' })
  const bo = await createMember(uk, { name: 'Bo Owner' })
  await join(team.id, ann)
  await join(team.id, bo)
  const meeting = await createMeeting(team.id, {
    title: 'Private meeting',
    startsAt: new Date('2027-01-05T19:00:00Z'),
  })
  return { uk, team, ann, bo, meeting, api: clientAs(ann).actionPoints }
}
const blank = { assigneeId: null, deadline: null }

describe('action points', () => {
  it('are listed on their meeting with owner, date and whether done', async () => {
    const { ann, bo, meeting, api } = await setup()
    const deadline = new Date('2027-01-20T00:00:00Z')
    await api.add({ meetingId: meeting.id, title: 'Book the hall', assigneeId: bo.id, deadline })
    const { id } = await api.add({ meetingId: meeting.id, title: 'Find a printer', ...blank })
    const { points, people } = await api.list({ meetingId: meeting.id })
    expect(points).toMatchObject([
      { title: 'Book the hall', assignee: { name: 'Bo Owner' }, deadline, done: false },
      { title: 'Find a printer', assignee: null, deadline: null, done: false },
    ])
    expect(people.map((p) => p.name)).toEqual(['Ann Adder', 'Bo Owner'])

    await api.update({ id, done: true })
    await api.update({ id, assigneeId: ann.id })
    const after = async () =>
      (await api.list({ meetingId: meeting.id })).points.find((p) => p.id === id)
    expect(await after()).toMatchObject({ done: true, assignee: { id: ann.id } })
    await api.update({ id, done: false, assigneeId: null, title: 'Find a cheap printer' })
    expect(await after()).toMatchObject({
      title: 'Find a cheap printer',
      done: false,
      assignee: null,
    })
    await api.remove({ id })
    expect(await after()).toBeUndefined()
  })

  it('carry over to later meetings of the same team until done', async () => {
    const { team, meeting, api } = await setup()
    const next = await createMeeting(team.id, { startsAt: new Date('2027-01-12T19:00:00Z') })
    const { id } = await api.add({ meetingId: meeting.id, title: 'Carry me', ...blank })
    await api.add({ meetingId: next.id, title: 'Later one', ...blank })
    const elsewhere = await createMeeting((await createTeam()).id, { startsAt: new Date(0) })
    await prisma.workItem.create({
      data: { type: 'TASK', status: 'not_started', title: 'Not ours', meetingId: elsewhere.id },
    })
    expect((await api.list({ meetingId: next.id })).stillOpen).toMatchObject([
      { title: 'Carry me', meeting: { id: meeting.id, title: 'Private meeting' } },
    ])
    expect((await api.list({ meetingId: meeting.id })).stillOpen).toEqual([])
    const sameTime = await createMeeting(team.id, { startsAt: meeting.startsAt })
    expect((await api.list({ meetingId: sameTime.id })).stillOpen).toHaveLength(1)
    await api.update({ id, done: true })
    expect((await api.list({ meetingId: next.id })).stillOpen).toEqual([])
  })

  it('tell a new owner once, and nobody while there is none', async () => {
    const { ann, bo, team, meeting, api } = await setup()
    const told = () =>
      prisma.notification.findMany({ where: { volunteerId: { in: [ann.id, bo.id] } } })
    const { id } = await api.add({ meetingId: meeting.id, title: 'Book the hall', ...blank })
    await api.update({ id, assigneeId: ann.id })
    expect(await told()).toEqual([])
    await api.update({ id, assigneeId: bo.id })
    await api.update({ id, assigneeId: bo.id, title: 'Book the big hall' })
    const link = `/teams/${team.id}/meetings/${meeting.id}`
    expect(await told()).toMatchObject([{ volunteerId: bo.id, body: 'Book the hall', link }])
    await vi.waitFor(() => expect(emails.to(bo.email!)).toHaveLength(1))
    expect(emails.lastTo(bo.email!)!.html).toContain(link)
  })

  it('go only to someone in the team', async () => {
    const { uk, meeting, api } = await setup()
    const stranger = await createMember(uk)
    const refused = { message: 'An action point goes to someone in the team' }
    const point = { meetingId: meeting.id, title: 'x', deadline: null }
    await expect(api.add({ ...point, assigneeId: stranger.id })).rejects.toMatchObject(refused)
    const { id } = await api.add({ ...point, assigneeId: null })
    await expect(api.update({ id, assigneeId: stranger.id })).rejects.toMatchObject(refused)
    expect(await prisma.notification.count({ where: { volunteerId: stranger.id } })).toBe(0)
  })

  it('wait for a member to be approved before going to them', async () => {
    const { uk, team, meeting, api } = await setup()
    const pending = await createMember(uk, { name: 'Pen Ding', approvalStatus: 'pending' })
    await join(team.id, pending)
    const { people } = await api.list({ meetingId: meeting.id })
    expect(people.map((p) => p.name)).not.toContain('Pen Ding')
    await expect(
      api.add({ meetingId: meeting.id, title: 'x', assigneeId: pending.id, deadline: null }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await prisma.workItem.create({
      data: {
        type: 'TASK',
        status: 'not_started',
        title: 'Zebra',
        meetingId: meeting.id,
        assigneeId: pending.id,
      },
    })
    expect(await clientAs(pending).my.projectTasks()).toEqual([])
  })

  it("leave a newcomer's first task still to pick", async () => {
    const { bo, meeting, api } = await setup()
    await api.add({ meetingId: meeting.id, title: 'x', assigneeId: bo.id, deadline: null })
    expect((await clientAs(bo).dashboard.get()).gettingStarted).toMatchObject({ firstTask: false })
  })

  it('go with their meeting, and with its team', async () => {
    const { team, meeting, api } = await setup()
    const { id } = await api.add({ meetingId: meeting.id, title: 'x', ...blank })
    await clientAs(await createAdmin()).meetings.remove({ id: meeting.id })
    expect(await prisma.workItem.count({ where: { id } })).toBe(0)
    const other = await createMeeting(team.id)
    const second = await api.add({ meetingId: other.id, title: 'x', ...blank })
    await clientAs(await createAdmin()).admin.teams.delete({ id: team.id })
    expect(await prisma.workItem.count({ where: { id: second.id } })).toBe(0)
  })
})

describe('who can find one', () => {
  const closers: (() => Promise<void>)[] = []
  afterEach(async () => {
    await Promise.all(closers.splice(0).map((close) => close()))
  })

  it('is whoever can read its meeting, for every procedure', async () => {
    const { uk, team, ann, meeting } = await setup()
    const france = await chapterFor('France')
    const see = {
      member: clientAs(ann),
      chapterLead: clientAs(await createChapterLead(uk)),
      globalAdmin: clientAs(await createAdmin()),
    }
    const refused = {
      chapterMember: clientAs(await createMember(uk)),
      otherChapterLead: clientAs(await createChapterLead(france)),
      coordinator: clientAs(await createCoordinator()),
      organiser: clientAs(await createOrganiser()),
    }
    const attempts: ((c: ReturnType<typeof clientAs>, id: number) => Promise<unknown>)[] = [
      (c) => c.actionPoints.list({ meetingId: meeting.id }),
      (c) => c.actionPoints.add({ meetingId: meeting.id, title: 'x', ...blank }),
      (c, id) => c.actionPoints.update({ id, done: true }),
      (c, id) => c.actionPoints.remove({ id }),
    ]
    for (const attempt of attempts) {
      const answers: Record<string, string> = {}
      for (const [who, client] of Object.entries({ ...see, ...refused, signedOut: anon() })) {
        const { id } = await prisma.workItem.create({
          data: { type: 'TASK', status: 'not_started', title: 'x', meetingId: meeting.id },
        })
        answers[who] = await outcome(() => attempt(client, id))
      }
      expect(answers).toEqual({
        ...Object.fromEntries(Object.keys(see).map((k) => [k, 'ok'])),
        ...Object.fromEntries(Object.keys(refused).map((k) => [k, 'NOT_FOUND'])),
        signedOut: 'UNAUTHORIZED',
      })
    }
    // No other task passes for one.
    const project = await prisma.workItem.create({
      data: { type: 'PROJECT', status: 'in_progress', title: 'p', teamId: team.id },
    })
    await expect(see.globalAdmin.actionPoints.remove({ id: project.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('leaves no trace in any list, page, search, notification or tool an outsider has', async () => {
    const { uk, team, bo, meeting, api } = await setup()
    const SECRET = 'Zebra handover'
    await prisma.meeting.update({ where: { id: meeting.id }, data: { title: 'Zebra meeting' } })
    const { id } = await api.add({ meetingId: meeting.id, title: `${SECRET} open`, ...blank })
    await api.add({
      meetingId: meeting.id,
      title: `${SECRET} owned`,
      assigneeId: bo.id,
      deadline: new Date(Date.now() - 864e5),
    })
    const done = await api.add({ meetingId: meeting.id, title: `${SECRET} done`, ...blank })
    await api.update({ id: done.id, assigneeId: bo.id, done: true })

    const exMember = await createMember(uk)
    await join(team.id, exMember)
    const owned = { meetingId: meeting.id, title: `${SECRET} left`, deadline: null }
    const left = await clientAs(exMember).actionPoints.add({ ...owned, assigneeId: exMember.id })
    await clientAs(exMember).actionPoints.update({ id: left.id, title: `${SECRET} renamed` })
    await clientAs(exMember).teams.leave({ id: team.id })
    const outsiders = {
      chapterMember: await createMember(uk),
      exMember,
      otherChapterLead: await createChapterLead(await chapterFor('France')),
      coordinator: await createCoordinator(),
      organiser: await createOrganiser(),
    }
    for (const [who, person] of Object.entries(outsiders)) {
      const c = clientAs(person)
      const seen = [
        await c.dashboard.get(),
        await c.my.projectTasks(),
        await c.requests.feed(),
        await c.requests.mine(),
        await c.requests.locate({ id }),
        await c.projects.list({ search: 'Zebra' }),
        await c.projects.listGrouped({ search: 'Zebra' }),
        await c.notifications.list({}),
        await c.privacy.export(),
        await c.teams.getById({ id: team.id }).catch(() => null),
        await c.volunteers.getById({ id: bo.id }).catch(() => null),
      ]
      expect(JSON.stringify(seen), who).not.toContain('Zebra')
      for (const attempt of [
        () => c.workItemComments.list({ workItemId: left.id }),
        () => c.workItemComments.add({ workItemId: left.id, content: 'Still here' }),
        () => c.workItemComments.list({ workItemId: id }),
        () => c.projects.getTask({ projectId: id, taskId: id }),
        () => c.schedule.rescheduleItems({ items: [{ id, startDate: new Date() }] }),
        () => c.projects.updateTask({ projectId: id, taskId: id, data: { assigneeId: person.id } }),
      ]) {
        expect(await outcome(attempt), who).not.toBe('ok')
      }

      const server = createMcpServer(
        { volunteer: person },
        ['bug_reports:read', 'bug_reports:write', 'opportunities:read', 'opportunities:write'],
        new Request('http://localhost/api/mcp'),
      )
      const client = new Client({ name: 'test', version: '1.0.0' })
      const [here, there] = InMemoryTransport.createLinkedPair()
      await Promise.all([server.connect(there), client.connect(here)])
      closers.push(() => client.close())
      const { tools } = await client.listTools()
      for (const tool of tools.filter((t) => t.annotations?.readOnlyHint)) {
        const required = tool.inputSchema.required ?? []
        const args = Object.fromEntries(required.map((name) => [name, id]))
        const result = await client.callTool({ name: tool.name, arguments: args })
        expect(JSON.stringify(result), `${who}: ${tool.name}`).not.toContain('Zebra')
      }
    }
    expect(left.id).toBeGreaterThan(0)

    // Asking to schedule one answers as an id that was never used does.
    const reschedule = (itemId: number) =>
      clientAs(outsiders.chapterMember)
        .schedule.rescheduleItems({ items: [{ id: itemId, startDate: new Date() }] })
        .catch((e: { code: string; message: string }) => [e.code, e.message])
    expect(await reschedule(id)).toEqual(await reschedule(999_999))

    // The same lists do show its owner what they took on, linked to the meeting.
    const mine = await clientAs(bo).my.projectTasks()
    expect(mine.map((t) => [t.title, t.meeting?.id, t.projectId])).toEqual(
      expect.arrayContaining([[`${SECRET} owned`, meeting.id, null]]),
    )
    const home = JSON.stringify(await clientAs(bo).dashboard.get())
    expect(home).toContain(`/teams/${team.id}/meetings/${meeting.id}`)
  })
})
