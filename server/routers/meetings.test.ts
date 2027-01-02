import { describe, expect, it } from 'vitest'
import type { Volunteer } from '@/generated/prisma/client'
import { mergeAccounts } from '@/lib/account-merge'
import { DEFAULT_TEMPLATE } from '@/lib/meetings'
import { createSession, getCurrentVolunteer } from '@/lib/auth'
import { prisma } from '@/lib/prisma'
import { withoutAdminRights } from '@/lib/view-as'
import { outcome } from '@/test/access-matrix'
import {
  chapterFor,
  createAdmin,
  createChapterDeputy,
  createChapterLead,
  createCoordinator,
  createMember,
  createOrganiser,
  createTeam,
  createVolunteer,
} from '@/test/factories'
import { emails } from '@/test/fakes/email'
import { anon, clientAs } from '@/test/rpc'

const join = (teamId: number, person: Volunteer, role: 'leader' | 'deputy' | 'member' = 'member') =>
  prisma.teamMembership.create({ data: { teamId, volunteerId: person.id, role } })

const body = {
  title: 'General meeting 1',
  startsAt: new Date('2027-01-05T19:00:00Z'),
  place: 'https://meet.example.org/abc',
  attendees: 'Ann, a guest',
  meetingNotes: '## Agenda',
}

/** A UK team with a meeting its member added. */
async function setup() {
  const uk = await chapterFor('UK')
  const team = await createTeam({ nationalChapterId: uk.id })
  const member = await createMember(uk, { name: 'Mem Ber' })
  await join(team.id, member)
  const api = clientAs(member).meetings
  const { id } = await api.create({ teamId: team.id, ...body })
  return { uk, team, member, api, id, meeting: await api.getById({ id }) }
}

describe("who may see a team's meetings", () => {
  it('answers each kind of person, for every procedure', async () => {
    const { uk, team, member } = await setup()
    const france = await chapterFor('France')
    const leader = await createMember(uk)
    await join(team.id, leader, 'leader')
    const deputy = await createMember(uk)
    await join(team.id, deputy, 'deputy')
    const memberElsewhere = await createMember(france)
    await join(team.id, memberElsewhere)
    const otherTeam = await createTeam({ nationalChapterId: uk.id })
    const leadsOtherTeam = await createMember(uk)
    await join(otherTeam.id, leadsOtherTeam, 'leader')
    const applicant = await createMember(uk)
    await prisma.teamJoinRequest.create({ data: { teamId: team.id, volunteerId: applicant.id } })
    const invited = await createMember(uk)
    await prisma.teamInvite.create({
      data: {
        teamId: team.id,
        email: invited.email!,
        invitedById: leader.id,
        expiresAt: new Date(Date.now() + 864e5),
      },
    })
    const left = await createMember(uk)
    await join(team.id, left)
    await clientAs(left).teams.leave({ id: team.id })
    const unapproved = await createMember(uk, { approvalStatus: 'pending' })
    await join(team.id, unapproved)
    const admin = await createAdmin()

    const see = {
      member: clientAs(member),
      memberElsewhere: clientAs(memberElsewhere),
      leader: clientAs(leader),
      deputy: clientAs(deputy),
      chapterLead: clientAs(await createChapterLead(uk)),
      chapterDeputy: clientAs(await createChapterDeputy(uk)),
      globalAdmin: clientAs(admin),
    }
    const refused = {
      chapterMember: clientAs(await createMember(uk)),
      leadsOtherTeam: clientAs(leadsOtherTeam),
      applicant: clientAs(applicant),
      invited: clientAs(invited),
      left: clientAs(left),
      otherChapterLead: clientAs(await createChapterLead(france)),
      coordinator: clientAs(await createCoordinator()),
      organiser: clientAs(await createOrganiser()),
      adminViewingAsVolunteer: clientAs(withoutAdminRights(admin), { viewingAsVolunteer: true }),
      unapproved: clientAs(unapproved),
      signedOut: anon(),
    }
    const expected: Record<string, string> = {
      ...Object.fromEntries(Object.keys(see).map((k) => [k, 'ok'])),
      ...Object.fromEntries(Object.keys(refused).map((k) => [k, 'NOT_FOUND'])),
      unapproved: 'FORBIDDEN',
      signedOut: 'UNAUTHORIZED',
    }

    const attempts: Record<
      string,
      (c: ReturnType<typeof clientAs>, id: number) => Promise<unknown>
    > = {
      list: (c) => c.meetings.list({ teamId: team.id }),
      getById: (c, id) => c.meetings.getById({ id }),
      create: (c) => c.meetings.create({ teamId: team.id, ...body }),
      saveTemplate: async (c) => {
        const { meetingTemplate } = await prisma.team.findUniqueOrThrow({ where: { id: team.id } })
        const edit = { basedOn: { meetingTemplate }, meetingTemplate: 'x' }
        return c.meetings.saveTemplate({ teamId: team.id, ...edit })
      },
      save: async (c, id) => {
        const { updatedAt } = await prisma.meeting.findUniqueOrThrow({ where: { id } })
        return c.meetings.save({ id, basedOn: updatedAt, ...body })
      },
    }
    for (const [name, attempt] of Object.entries(attempts)) {
      const answers: Record<string, string> = {}
      for (const [who, client] of Object.entries({ ...see, ...refused })) {
        const { id } = await prisma.meeting.create({
          data: { teamId: team.id, title: 'Private', startsAt: new Date() },
        })
        answers[who] = await outcome(() => attempt(client, id))
      }
      expect(answers, name).toEqual(expected)
    }

    // A plain member may delete only what they added.
    const removals: Record<string, string> = {}
    for (const [who, client] of Object.entries({ ...see, ...refused })) {
      const { id } = await prisma.meeting.create({
        data: { teamId: team.id, title: 'Private', startsAt: new Date() },
      })
      removals[who] = await outcome(() => client.meetings.remove({ id }))
      expect(await prisma.meeting.count({ where: { id } })).toBe(removals[who] === 'ok' ? 0 : 1)
    }
    expect(removals).toEqual({ ...expected, member: 'FORBIDDEN', memberElsewhere: 'FORBIDDEN' })
  })

  it('leaves a team with no chapter to its members and global admins', async () => {
    const uk = await chapterFor('UK')
    const team = await createTeam({ nationalChapterId: null })
    const { id } = await prisma.meeting.create({
      data: { teamId: team.id, title: 'Pool', startsAt: new Date() },
    })
    const member = await createMember(uk)
    await join(team.id, member)
    const read = (who: Volunteer) => outcome(() => clientAs(who).meetings.getById({ id }))
    expect(await read(member)).toBe('ok')
    expect(await read(await createAdmin())).toBe('ok')
    expect(await read(await createChapterLead(uk))).toBe('NOT_FOUND')
    expect(await read(await createVolunteer({ nationalChapterId: null }))).toBe('NOT_FOUND')
  })

  it('stops a lead who has changed chapter, and a suspended member', async () => {
    const { uk, team, member, id } = await setup()
    const lead = await createChapterLead(uk)
    const read = (who: Volunteer) => outcome(() => clientAs(who).meetings.getById({ id }))
    expect(await read(lead)).toBe('ok')
    await prisma.nationalChapter.update({ where: { id: uk.id }, data: { leadId: null } })
    const france = await chapterFor('France')
    await prisma.nationalChapter.update({ where: { id: france.id }, data: { leadId: lead.id } })
    const moved = await prisma.volunteer.update({
      where: { id: lead.id },
      data: { nationalChapterId: france.id, country: 'France' },
    })
    expect(await read(moved)).toBe('NOT_FOUND')

    const token = await createSession(member.id)
    expect((await getCurrentVolunteer(`Bearer ${token}`))?.id).toBe(member.id)
    await prisma.volunteer.update({ where: { id: member.id }, data: { suspendedAt: new Date() } })
    const signedIn = await getCurrentVolunteer(`Bearer ${token}`)
    expect(signedIn).toBeNull()
    expect(await outcome(() => clientAs(signedIn).meetings.list({ teamId: team.id }))).toBe(
      'UNAUTHORIZED',
    )
  })

  it('says the same of a meeting that is not there as of one not theirs', async () => {
    const { api, id } = await setup()
    const stranger = clientAs(await createVolunteer()).meetings
    const message = 'Meeting not found'
    await expect(stranger.getById({ id })).rejects.toMatchObject({ message })
    await expect(api.getById({ id: 999_999 })).rejects.toMatchObject({ message })
    await expect(api.list({ teamId: 999_999 })).rejects.toMatchObject({ message: 'Team not found' })
  })

  it('tells nobody of a meeting, by notification or email', async () => {
    const { api, team, uk, meeting } = await setup()
    await join(team.id, await createMember(uk))
    await join(team.id, await createMember(uk), 'leader')
    const before = await prisma.notification.count()
    await api.create({ teamId: team.id, ...body })
    await api.save({ id: meeting.id, basedOn: meeting.updatedAt, ...body, title: 'Changed' })
    await api.remove({ id: meeting.id })
    expect(await prisma.notification.count()).toBe(before)
    expect(emails.sent).toHaveLength(0)
  })
})

describe("a team's meetings", () => {
  it('lists them newest first, without their notes', async () => {
    const { api, team, id, member } = await setup()
    const later = await api.create({
      teamId: team.id,
      ...body,
      title: 'General meeting 2',
      startsAt: new Date('2027-01-12T19:00:00Z'),
      place: ' ',
      attendees: null,
    })
    const list = await api.list({ teamId: team.id })
    expect(list).toEqual({
      team: { id: team.id, name: team.name, meetingTemplate: null },
      meetings: [
        { id: later.id, title: 'General meeting 2', startsAt: new Date('2027-01-12T19:00:00Z') },
        { id, title: 'General meeting 1', startsAt: body.startsAt },
      ],
      people: [{ id: member.id, name: 'Mem Ber' }],
    })
    expect(await api.getById({ id: later.id })).toMatchObject({ place: null, attendees: null })
  })

  it('offers only approved, active members by name, with nothing else about them', async () => {
    const { uk, team, api, member } = await setup()
    for (const overrides of [
      { suspendedAt: new Date() },
      { deletedAt: new Date() },
      { approvalStatus: 'pending' as const },
    ]) {
      await join(team.id, await createMember(uk, overrides))
    }
    await createMember(uk)
    expect((await api.list({ teamId: team.id })).people).toEqual([
      { id: member.id, name: 'Mem Ber' },
    ])
  })

  it('refuses an edit based on an older version, and keeps the one that came first', async () => {
    const { api, team, meeting, uk } = await setup()
    const colleague = await createMember(uk, { name: 'Col League' })
    await join(team.id, colleague)
    const edit = { ...body, id: meeting.id, basedOn: meeting.updatedAt }
    const theirs = clientAs(colleague).meetings
    const saved = await theirs.save({ ...edit, meetingNotes: 'Theirs' })
    await expect(api.save({ ...edit, meetingNotes: 'Mine' })).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    const latest = await api.getById({ id: meeting.id })
    expect(latest).toMatchObject({ notes: 'Theirs', updatedBy: 'Col League', ...saved })
    await api.save({ ...edit, basedOn: saved.updatedAt, meetingNotes: 'Both' })
    expect(await api.getById({ id: meeting.id })).toMatchObject({
      notes: 'Both',
      updatedBy: 'Mem Ber',
    })
  })

  it('writes nothing when nothing changed, so an open edit is not made out of date', async () => {
    const { api, meeting } = await setup()
    const same = { ...body, id: meeting.id, basedOn: meeting.updatedAt }
    expect(await api.save(same)).toEqual({ updatedAt: meeting.updatedAt })
    expect(await api.getById({ id: meeting.id })).toEqual(meeting)
    await api.save({ ...same, meetingNotes: 'Changed' })
  })

  it('lets one of two saves made at once through', async () => {
    const { api, meeting } = await setup()
    const edit = { ...body, id: meeting.id, basedOn: meeting.updatedAt }
    const results = await Promise.all(
      ['One', 'Two'].map((meetingNotes) => outcome(() => api.save({ ...edit, meetingNotes }))),
    )
    expect(results.sort()).toEqual(['CONFLICT', 'ok'])
  })
})

describe("a team's notes template", () => {
  it('is saved only over the one the writer started from', async () => {
    const { api, team } = await setup()
    const stored = async () => (await api.list({ teamId: team.id })).team.meetingTemplate
    const save = (was: string | null, meetingTemplate: string) =>
      outcome(() =>
        api.saveTemplate({ teamId: team.id, basedOn: { meetingTemplate: was }, meetingTemplate }),
      )
    expect(await save(null, 'First')).toBe('ok')
    expect(await save(null, 'Late')).toBe('CONFLICT')
    // Sent again after its answer was lost.
    expect(await save(null, 'First')).toBe('ok')
    expect(await stored()).toBe('First')
    const both = await Promise.all([save('First', 'A'), save('First', 'B')])
    expect(both.sort()).toEqual(['CONFLICT', 'ok'])
    expect(await save(await stored(), DEFAULT_TEMPLATE)).toBe('ok')
    expect(await stored()).toBeNull()
    expect(await save(null, '')).toBe('ok')
    expect(await stored()).toBe('')
  })

  it('is in no other answer about the team', async () => {
    const { uk, team, member } = await setup()
    await prisma.team.update({ where: { id: team.id }, data: { meetingTemplate: 'Zebra notes' } })
    const outsider = clientAs(await createMember(uk))
    const lead = clientAs(await createChapterLead(uk))
    const answers = [
      await outsider.teams.list(),
      await outsider.teams.getById({ id: team.id }),
      await outsider.projects.list({}),
      await clientAs(member).teams.getById({ id: team.id }),
      await lead.teams.getManageable({ id: team.id }),
      await lead.admin.teams.list(),
    ]
    expect(JSON.stringify(answers)).not.toContain('Zebra')
  })
})

describe('what deleting leaves behind', () => {
  it('a team takes its meetings with it', async () => {
    const { team, id } = await setup()
    await clientAs(await createAdmin()).admin.teams.delete({ id: team.id })
    expect(await prisma.meeting.findUnique({ where: { id } })).toBeNull()
  })

  it('an account leaves the meeting to its team, without its name', async () => {
    const { uk, team, member, id } = await setup()
    await prisma.volunteer.update({ where: { id: member.id }, data: { passwordHash: null } })
    await clientAs(member).auth.deleteAccount({})
    const colleague = await createMember(uk)
    await join(team.id, colleague)
    const meeting = await clientAs(colleague).meetings.getById({ id })
    expect(meeting).toMatchObject({ notes: '## Agenda', updatedBy: '[Deleted User]' })
  })

  it('a row deleted outright leaves no reference to it', async () => {
    const { team } = await setup()
    const gone = await createVolunteer()
    const { id } = await prisma.meeting.create({
      data: {
        teamId: team.id,
        title: 't',
        startsAt: new Date(),
        createdById: gone.id,
        updatedById: gone.id,
      },
    })
    await prisma.volunteer.delete({ where: { id: gone.id } })
    const api = clientAs(await createAdmin()).meetings
    expect((await api.getById({ id })).updatedBy).toBeNull()
  })

  it('a merged account hands its meetings to the one kept', async () => {
    const { member, id } = await setup()
    const kept = await createVolunteer()
    await mergeAccounts(kept.id, member.id, kept.id)
    expect(await prisma.meeting.findUnique({ where: { id } })).toMatchObject({
      createdById: kept.id,
      updatedById: kept.id,
    })
  })

  it("an export says when, and leaves out the team's notes", async () => {
    const { member, id } = await setup()
    const { records } = await clientAs(member).privacy.export()
    expect(records.Meeting.createdBy).toEqual([
      { id, createdById: member.id, createdAt: expect.any(Date) },
    ])
    expect(records.Meeting.updatedBy).toEqual([
      { id, updatedById: member.id, updatedAt: expect.any(Date) },
    ])
  })
})
