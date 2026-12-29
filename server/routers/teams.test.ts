import { describe, it, expect, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  createVolunteer,
  createAdmin,
  createTeam,
  createChapter,
  createChapterDeputy,
  createMember,
  createProject,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'

async function withRole(teamId: number, role: 'leader' | 'deputy' | 'member') {
  const volunteer = await createVolunteer()
  await prisma.teamMembership.create({ data: { teamId, volunteerId: volunteer.id, role } })
  return volunteer
}
const leaderOf = (teamId: number) => withRole(teamId, 'leader')

const roleOf = async (teamId: number, volunteerId: number) =>
  (
    await prisma.teamMembership.findUnique({
      where: { teamId_volunteerId: { teamId, volunteerId } },
    })
  )?.role ?? null

describe('teams.list / getById', () => {
  it('serialises teams with viewer-specific fields and hides links from non-members', async () => {
    const team = await createTeam({ name: 'Zulu', lumaUrl: 'https://luma', docUrl: 'https://doc' })
    const leader = await leaderOf(team.id)
    const applicant = await createVolunteer()
    await prisma.teamJoinRequest.create({ data: { teamId: team.id, volunteerId: applicant.id } })

    const asLeader = (await clientAs(leader).teams.list()).teams.find((t) => t.id === team.id)!
    expect(
      (await clientAs(applicant).teams.list()).teams.find((t) => t.id === team.id)!
        .viewerRequestStatus,
    ).toBe('pending')
    expect(asLeader).toMatchObject({
      lumaUrl: 'https://luma',
      viewerRole: 'leader',
      memberCount: 1,
      runners: [{ id: leader.id, role: 'leader' }],
    })
    const asApplicant = await clientAs(applicant).teams.getById({ id: team.id })
    expect(asApplicant).toMatchObject({
      lumaUrl: null,
      docUrl: null,
      viewerRole: null,
      viewerRequestStatus: 'pending',
    })
    const asAdmin = await clientAs(await createAdmin()).teams.getById({ id: team.id })
    expect(asAdmin.docUrl).toBe('https://doc')
    await expect(clientAs(applicant).teams.getById({ id: 999_999 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })
})

describe('team management', () => {
  it('getManageable and update are for leaders and admins', async () => {
    const team = await createTeam()
    const leader = await leaderOf(team.id)
    const member = await createVolunteer()
    await prisma.teamMembership.create({ data: { teamId: team.id, volunteerId: member.id } })
    await expect(clientAs(member).teams.getManageable({ id: team.id })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    const view = await clientAs(leader).teams.getManageable({ id: team.id })
    expect(view.members.map((m) => m.role).sort()).toEqual(['leader', 'member'])
    await expect(
      clientAs(await createAdmin()).teams.getManageable({ id: 999_999 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(
      await clientAs(leader).teams.update({
        id: team.id,
        name: 'New',
        description: 'd',
        lumaUrl: null,
        docUrl: null,
      }),
    ).toEqual({ id: team.id, name: 'New' })
    await expect(
      clientAs(await createAdmin()).teams.update({
        id: 999_999,
        name: 'x',
        description: null,
        lumaUrl: null,
        docUrl: null,
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('apply / review / leave flow with leader notifications', async () => {
    const team = await createTeam()
    const leader = await leaderOf(team.id)
    const vol = await createVolunteer()
    const c = clientAs(vol)
    await expect(c.teams.apply({ id: 999_999 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await c.teams.apply({ id: team.id, message: ' please ' })).toEqual({
      message: 'Application submitted',
    })
    await expect(c.teams.apply({ id: team.id })).rejects.toMatchObject({
      message: 'Already applied, awaiting review',
    })
    await vi.waitFor(async () =>
      expect(
        await prisma.notification.count({
          where: { volunteerId: leader.id, type: 'team_join_request' },
        }),
      ).toBe(1),
    )

    const { requests } = await clientAs(leader).teams.listJoinRequests({ teamId: team.id })
    expect(requests).toEqual([
      expect.objectContaining({
        message: 'please',
        volunteer: { id: vol.id, name: vol.name, email: vol.email },
      }),
    ])
    await expect(c.teams.listJoinRequests({ teamId: team.id })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(
      c.teams.reviewJoinRequest({ id: requests[0].id, action: 'accept' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      clientAs(leader).teams.reviewJoinRequest({ id: 999_999, action: 'accept' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    // The leader's notice names the request, so the Inbox can answer it in place.
    expect(
      await prisma.notification.findFirst({
        where: { volunteerId: leader.id, type: 'team_join_request' },
      }),
    ).toMatchObject({ entityId: requests[0].id })
    expect(
      await clientAs(leader).teams.reviewJoinRequest({ id: requests[0].id, action: 'accept' }),
    ).toEqual({ message: 'Request accepted' })
    // Once answered, it leaves every leader's inbox.
    expect(
      await prisma.notification.count({
        where: { type: 'team_join_request', entityId: requests[0].id },
      }),
    ).toBe(0)
    await expect(
      clientAs(leader).teams.reviewJoinRequest({ id: requests[0].id, action: 'accept' }),
    ).rejects.toMatchObject({ message: 'Request already reviewed' })
    expect((await c.teams.getById({ id: team.id })).viewerRole).toBe('member')
    await vi.waitFor(async () =>
      expect(
        await prisma.notification.findFirst({
          where: { volunteerId: vol.id, type: 'team_join_request_reviewed' },
        }),
      ).toMatchObject({
        title: `Approved: you've joined ${team.name}`,
        link: `/teams/${team.id}`,
      }),
    )
    await expect(c.teams.apply({ id: team.id })).rejects.toMatchObject({
      message: 'Already a member of this team',
    })
    expect(await c.teams.leave({ id: team.id })).toEqual({ message: 'Left team' })

    // Declined path, no message, and a team without leaders notifies nobody.
    const lonely = await createTeam()
    await c.teams.apply({ id: lonely.id, message: '' })
    const req = await prisma.teamJoinRequest.findFirstOrThrow({ where: { teamId: lonely.id } })
    expect(req.message).toBeNull()
    expect(
      await clientAs(await createAdmin()).teams.reviewJoinRequest({
        id: req.id,
        action: 'decline',
      }),
    ).toEqual({ message: 'Request declined' })
    await vi.waitFor(async () =>
      expect(
        await prisma.notification.findFirst({
          where: { volunteerId: vol.id, title: { startsWith: 'Declined' } },
        }),
      ).toMatchObject({
        title: `Declined: your request to join ${lonely.name}`,
        link: `/teams/${lonely.id}`,
      }),
    )
  })

  it('assigns and removes members', async () => {
    const team = await createTeam()
    const leader = await leaderOf(team.id)
    const vol = await createVolunteer()
    const c = clientAs(leader)
    await expect(
      c.teams.assignMember({ teamId: team.id, volunteerId: 999_999 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await c.teams.assignMember({ teamId: team.id, volunteerId: vol.id })).toEqual({
      message: 'Volunteer added to team',
    })
    expect(await roleOf(team.id, vol.id)).toBe('member')
    expect(await c.teams.removeMember({ teamId: team.id, volunteerId: vol.id })).toEqual({
      message: 'Member removed',
    })
    expect(await roleOf(team.id, vol.id)).toBeNull()
  })
})

describe('team leader and deputies', () => {
  it('lets a deputy run the team, but not appoint deputies or touch the leader', async () => {
    const team = await createTeam()
    const leader = await leaderOf(team.id)
    const deputy = await withRole(team.id, 'deputy')
    const otherDeputy = await withRole(team.id, 'deputy')
    const member = await withRole(team.id, 'member')
    const c = clientAs(deputy)

    expect(await c.teams.getManageable({ id: team.id })).toMatchObject({
      viewerRole: 'deputy',
      viewerCanAdmin: false,
      viewerCanAppointDeputies: false,
      viewerCanSetLeader: false,
    })
    expect(
      await c.teams.update({
        id: team.id,
        name: 'Renamed',
        description: null,
        lumaUrl: null,
        docUrl: null,
      }),
    ).toEqual({ id: team.id, name: 'Renamed' })

    const applicant = await createVolunteer()
    await clientAs(applicant).teams.apply({ id: team.id })
    // The leader and both deputies hear of it.
    for (const runner of [leader, deputy, otherDeputy]) {
      await vi.waitFor(async () =>
        expect(
          await prisma.notification.count({
            where: { volunteerId: runner.id, type: 'team_join_request' },
          }),
        ).toBe(1),
      )
    }
    const { requests } = await c.teams.listJoinRequests({ teamId: team.id })
    await c.teams.reviewJoinRequest({ id: requests[0].id, action: 'accept' })
    expect(await roleOf(team.id, applicant.id)).toBe('member')
    expect((await c.teams.list()).teams.find((t) => t.id === team.id)?.runners).toEqual([
      expect.objectContaining({ id: leader.id, role: 'leader' }),
      expect.objectContaining({ role: 'deputy' }),
      expect.objectContaining({ role: 'deputy' }),
    ])

    expect(await c.teams.removeMember({ teamId: team.id, volunteerId: member.id })).toEqual({
      message: 'Member removed',
    })
    // A plain member runs nothing.
    for (const call of [
      () =>
        clientAs(applicant).teams.setMemberRole({
          teamId: team.id,
          volunteerId: applicant.id,
          role: 'deputy',
        }),
      () => clientAs(applicant).teams.removeMember({ teamId: team.id, volunteerId: deputy.id }),
    ]) {
      await expect(call()).rejects.toMatchObject({
        code: 'FORBIDDEN',
        message: 'Only a team leader, deputy or admin can do this',
      })
    }
    await expect(
      c.teams.setMemberRole({ teamId: team.id, volunteerId: applicant.id, role: 'deputy' }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      c.teams.removeMember({ teamId: team.id, volunteerId: otherDeputy.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      c.teams.removeMember({ teamId: team.id, volunteerId: leader.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      c.admin.teams.setLeader({ teamId: team.id, volunteerId: deputy.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(await roleOf(team.id, leader.id)).toBe('leader')
    expect(await roleOf(team.id, otherDeputy.id)).toBe('deputy')
  })

  it('lets the leader appoint and remove deputies, but not change the leader', async () => {
    const team = await createTeam()
    const leader = await leaderOf(team.id)
    const member = await withRole(team.id, 'member')
    const c = clientAs(leader)

    expect(await c.teams.getManageable({ id: team.id })).toMatchObject({
      viewerRole: 'leader',
      viewerCanAppointDeputies: true,
      viewerCanSetLeader: false,
    })
    expect(
      await c.teams.setMemberRole({ teamId: team.id, volunteerId: member.id, role: 'deputy' }),
    ).toEqual({ message: 'Role updated' })
    expect(await roleOf(team.id, member.id)).toBe('deputy')
    await c.teams.setMemberRole({ teamId: team.id, volunteerId: member.id, role: 'member' })
    expect(await roleOf(team.id, member.id)).toBe('member')
    await c.teams.setMemberRole({ teamId: team.id, volunteerId: member.id, role: 'deputy' })
    expect(await c.teams.removeMember({ teamId: team.id, volunteerId: member.id })).toEqual({
      message: 'Member removed',
    })

    await expect(
      c.teams.setMemberRole({ teamId: team.id, volunteerId: leader.id, role: 'member' }),
    ).rejects.toMatchObject({ message: 'Only a global admin can change the leader' })
    await expect(
      c.teams.setMemberRole({ teamId: team.id, volunteerId: 999_999, role: 'deputy' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      // @ts-expect-error The leader is not a role this sets.
      c.teams.setMemberRole({ teamId: team.id, volunteerId: member.id, role: 'leader' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await expect(
      c.teams.removeMember({ teamId: team.id, volunteerId: leader.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      c.admin.teams.setLeader({ teamId: team.id, volunteerId: null }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
  })

  it('lets only a global admin set or remove the leader, keeping one at most', async () => {
    const chapter = await createChapter()
    const team = await createTeam({ nationalChapterId: chapter.id })
    const leader = await leaderOf(team.id)
    const deputy = await withRole(team.id, 'deputy')
    const outsider = await createVolunteer()

    const staff = clientAs(await createChapterDeputy(chapter))
    expect(await staff.teams.getManageable({ id: team.id })).toMatchObject({
      viewerCanAppointDeputies: true,
      viewerCanSetLeader: false,
    })
    await expect(
      staff.admin.teams.setLeader({ teamId: team.id, volunteerId: deputy.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      staff.teams.removeMember({ teamId: team.id, volunteerId: leader.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const admin = clientAs(await createAdmin())
    expect((await admin.teams.getManageable({ id: team.id })).viewerCanSetLeader).toBe(true)
    expect(await admin.admin.teams.setLeader({ teamId: team.id, volunteerId: deputy.id })).toEqual({
      message: 'Leader set',
    })
    expect(await roleOf(team.id, deputy.id)).toBe('leader')
    expect(await roleOf(team.id, leader.id)).toBe('member')

    // Someone outside the team joins it to lead it.
    await admin.admin.teams.setLeader({ teamId: team.id, volunteerId: outsider.id })
    expect(await roleOf(team.id, outsider.id)).toBe('leader')
    expect(await roleOf(team.id, deputy.id)).toBe('member')
    // Setting the same leader again changes nothing.
    await admin.admin.teams.setLeader({ teamId: team.id, volunteerId: outsider.id })
    expect(await prisma.teamMembership.count({ where: { teamId: team.id, role: 'leader' } })).toBe(
      1,
    )

    expect(await admin.admin.teams.setLeader({ teamId: team.id, volunteerId: null })).toEqual({
      message: 'Leader removed',
    })
    expect(await roleOf(team.id, outsider.id)).toBe('member')

    const suspended = await createVolunteer({ name: 'Benched', suspendedAt: new Date() })
    await expect(
      admin.admin.teams.setLeader({ teamId: team.id, volunteerId: suspended.id }),
    ).rejects.toMatchObject({ message: 'Benched is suspended' })
    await expect(
      admin.admin.teams.setLeader({ teamId: team.id, volunteerId: 999_999 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      admin.admin.teams.setLeader({ teamId: 999_999, volunteerId: null }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await admin.teams.removeMember({ teamId: team.id, volunteerId: leader.id })).toEqual({
      message: 'Member removed',
    })
  })

  it('records each change to who runs a team in its chapter audit log', async () => {
    const chapter = await createChapter()
    const team = await createTeam({ nationalChapterId: chapter.id })
    const [first, second] = [await createMember(chapter), await createMember(chapter)]
    const deputy = await withRole(team.id, 'member')
    const adminUser = await createAdmin()
    const admin = clientAs(adminUser)
    await admin.admin.teams.setLeader({ teamId: team.id, volunteerId: first.id })
    await admin.admin.teams.setLeader({ teamId: team.id, volunteerId: second.id })
    await clientAs(second).teams.setMemberRole({
      teamId: team.id,
      volunteerId: deputy.id,
      role: 'deputy',
    })
    await clientAs(second).teams.removeMember({ teamId: team.id, volunteerId: deputy.id })
    await admin.teams.removeMember({ teamId: team.id, volunteerId: second.id })
    const events = await prisma.chapterAuditEvent.findMany({
      where: { details: { path: ['teamId'], equals: team.id } },
      orderBy: { id: 'asc' },
      select: { action: true, actorId: true, targetVolunteerId: true, nationalChapterId: true },
    })
    expect(events).toEqual(
      [
        { action: 'TEAM_LEADER_APPOINTED', actorId: adminUser.id, targetVolunteerId: first.id },
        { action: 'TEAM_LEADER_REMOVED', actorId: adminUser.id, targetVolunteerId: first.id },
        { action: 'TEAM_LEADER_APPOINTED', actorId: adminUser.id, targetVolunteerId: second.id },
        { action: 'TEAM_DEPUTY_APPOINTED', actorId: second.id, targetVolunteerId: deputy.id },
        { action: 'TEAM_DEPUTY_REMOVED', actorId: second.id, targetVolunteerId: deputy.id },
        { action: 'TEAM_LEADER_REMOVED', actorId: adminUser.id, targetVolunteerId: second.id },
      ].map((e) => ({ ...e, nationalChapterId: chapter.id })),
    )
    // Making a deputy a deputy again changes and records nothing.
    const again = await withRole(team.id, 'deputy')
    await admin.teams.setMemberRole({ teamId: team.id, volunteerId: again.id, role: 'deputy' })
    expect(await prisma.chapterAuditEvent.count({ where: { targetVolunteerId: again.id } })).toBe(0)
  })

  it('refuses a suspended suggester as the first leader of their team', async () => {
    const chapter = await createChapter()
    const suggester = await createMember(chapter, { name: 'Benched' })
    const { id } = await clientAs(suggester).teamSuggestions.create({
      name: 'Benched team',
      description: null,
    })
    await prisma.volunteer.update({
      where: { id: suggester.id },
      data: { suspendedAt: new Date() },
    })
    await expect(
      clientAs(await createChapterDeputy(chapter)).admin.teams.reviewSuggestion({
        id,
        action: 'accept',
      }),
    ).rejects.toMatchObject({ message: 'Benched is suspended' })
    expect(await prisma.team.count({ where: { name: 'Benched team' } })).toBe(0)
  })

  it('leaves a team with one leader when several are set at once', async () => {
    const team = await createTeam()
    const people = await Promise.all(Array.from({ length: 6 }, () => createVolunteer()))
    const admin = clientAs(await createAdmin())
    await Promise.all(
      people.map((p) => admin.admin.teams.setLeader({ teamId: team.id, volunteerId: p.id })),
    )
    expect(await prisma.teamMembership.count({ where: { teamId: team.id, role: 'leader' } })).toBe(
      1,
    )
  })

  it("lets a chapter's staff accept a suggestion with its suggester leading, and only a global admin choose another", async () => {
    const chapter = await createChapter()
    const staff = clientAs(await createChapterDeputy(chapter))
    const suggester = await createMember(chapter)
    const other = await createMember(chapter)
    const suggest = (name: string) =>
      clientAs(suggester).teamSuggestions.create({ name, description: null })

    const first = await suggest('First team')
    await expect(
      staff.admin.teams.reviewSuggestion({ id: first.id, action: 'accept', leaderId: other.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await staff.admin.teams.reviewSuggestion({
      id: first.id,
      action: 'accept',
      leaderId: suggester.id,
    })
    const made = await prisma.team.findFirstOrThrow({ where: { name: 'First team' } })
    expect(await roleOf(made.id, suggester.id)).toBe('leader')

    const second = await suggest('Second team')
    await clientAs(await createAdmin()).admin.teams.reviewSuggestion({
      id: second.id,
      action: 'accept',
      leaderId: other.id,
    })
    const chosen = await prisma.team.findFirstOrThrow({ where: { name: 'Second team' } })
    expect(await roleOf(chosen.id, other.id)).toBe('leader')
  })
})

describe('teams by chapter', () => {
  it("shows a member their chapter's teams and their own, and lets them join only their chapter's", async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const me = await createMember(home)
    const ours = await createTeam({ name: 'Ours', nationalChapterId: home.id })
    const theirs = await createTeam({ name: 'Theirs', nationalChapterId: away.id })
    const joined = await createTeam({ name: 'Joined abroad', nationalChapterId: away.id })
    await prisma.teamMembership.create({ data: { teamId: joined.id, volunteerId: me.id } })
    const c = clientAs(me)
    const ids = (await c.teams.list()).teams.map((t) => t.id)
    expect(ids).toEqual(expect.arrayContaining([ours.id, joined.id]))
    expect(ids).not.toContain(theirs.id)
    await expect(c.teams.getById({ id: theirs.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await c.teams.getById({ id: joined.id })).name).toBe('Joined abroad')
    await expect(c.teams.apply({ id: theirs.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(await c.teams.apply({ id: ours.id })).toEqual({ message: 'Application submitted' })
  })

  it("lets a chapter's staff run its teams, and a global admin move one", async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const deputy = await createChapterDeputy(home)
    const c = clientAs(deputy)
    const ours = await createTeam({ nationalChapterId: home.id })
    const theirs = await createTeam({ nationalChapterId: away.id })

    expect((await c.teams.getManageable({ id: ours.id })).viewerCanAdmin).toBe(true)
    await expect(c.teams.getManageable({ id: theirs.id })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    const abroad = await createMember(away)
    await expect(
      c.teams.assignMember({ teamId: ours.id, volunteerId: abroad.id }),
    ).rejects.toMatchObject({ message: 'They are in another national chapter' })
    const listed = (await c.admin.teams.list()).teams.map((t) => t.id)
    expect(listed).toContain(ours.id)
    expect(listed).not.toContain(theirs.id)
    const made = await c.admin.teams.create({
      name: 'New team',
      description: null,
      lumaUrl: null,
      docUrl: null,
    })
    expect(
      (await prisma.team.findUniqueOrThrow({ where: { id: made.id } })).nationalChapterId,
    ).toBe(home.id)
    await expect(c.admin.teams.delete({ id: theirs.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(
      c.admin.teams.setChapter({ id: ours.id, chapterId: away.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const admin = clientAs(await createAdmin())
    expect(await admin.admin.teams.setChapter({ id: ours.id, chapterId: away.id })).toMatchObject({
      message: expect.stringContaining('moved'),
    })
    expect(
      (await prisma.team.findUniqueOrThrow({ where: { id: ours.id } })).nationalChapterId,
    ).toBe(away.id)
    expect(
      await prisma.chapterAuditEvent.findFirst({ where: { action: 'TEAM_CHAPTER_CHANGED' } }),
    ).toMatchObject({ nationalChapterId: away.id })
    await admin.admin.teams.setChapter({ id: ours.id, chapterId: null })
    await expect(
      admin.admin.teams.setChapter({ id: ours.id, chapterId: 999_999 }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(
      admin.admin.teams.setChapter({ id: 999_999, chapterId: null }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it("files a member's team suggestion under their chapter, for its staff to review", async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const deputy = await createChapterDeputy(home)
    const awayDeputy = clientAs(await createChapterDeputy(away))
    const member = await createMember(home)
    const { id } = await clientAs(member).teamSuggestions.create({
      name: 'Ideas',
      description: null,
    })
    expect(
      await prisma.notification.count({
        where: { volunteerId: deputy.id, type: 'team_suggestion' },
      }),
    ).toBe(1)
    expect(
      (await awayDeputy.admin.teams.listSuggestions({})).suggestions.map((x) => x.id),
    ).not.toContain(id)
    await expect(
      awayDeputy.admin.teams.reviewSuggestion({ id, action: 'decline' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await clientAs(deputy).admin.teams.reviewSuggestion({ id, action: 'accept' })
    const team = await prisma.team.findFirstOrThrow({ where: { name: 'Ideas' } })
    expect(team.nationalChapterId).toBe(home.id)
  })

  it("tags a project only with one of its chapter's teams", async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const owner = await createMember(home)
    const project = await createProject({ nationalChapterId: home.id, assigneeId: owner.id })
    const theirs = await createTeam({ nationalChapterId: away.id })
    await expect(
      clientAs(owner).projects.update({ id: project.id, teamId: theirs.id }),
    ).rejects.toMatchObject({ message: "Choose one of the project's chapter's teams" })
    await expect(
      clientAs(owner).projects.update({ id: project.id, teamId: 999_999 }),
    ).rejects.toMatchObject({ message: 'Team not found' })
  })
})
