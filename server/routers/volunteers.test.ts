import { describe, it, expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  createVolunteer,
  createAdmin,
  createProject,
  createTask,
  createRequest,
  createSkill,
  createLocalGroup,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createMember,
  createCoordinator,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'
import { withoutAdminRights } from '@/lib/view-as'
import { createSession } from '@/lib/auth'
import type { InterestStatus } from '@/generated/prisma/enums'

describe('volunteers.list', () => {
  it("filters by a group's id to its members alone, not those whose location names it", async () => {
    const group = await createLocalGroup({ name: 'Exact Members Group' })
    const me = await createVolunteer({ localGroupId: group.id, name: 'Exact Member' })
    const nearby = await createVolunteer({ name: 'Exact Nearby', location: 'Exact Members Group' })
    // The rest of this file counts the directory, so these leave it whatever happens.
    try {
      const list = (input: Parameters<ReturnType<typeof clientAs>['volunteers']['list']>[0]) =>
        clientAs(me)
          .volunteers.list(input)
          .then((r) => r.volunteers.map((v) => v.name).sort())
      expect(await list({ localGroup: 'Exact Members Group' })).toEqual([
        'Exact Member',
        'Exact Nearby',
      ])
      expect(await list({ localGroupId: group.id })).toEqual(['Exact Member'])
    } finally {
      await prisma.volunteer.deleteMany({ where: { id: { in: [me.id, nearby.id] } } })
    }
  })

  it('filters the approved, visible directory by skill, search and location', async () => {
    const me = await createVolunteer()
    const skill = await createSkill()
    const ann = await createVolunteer({
      name: 'Ann Searchable',
      localGroupId: (await createLocalGroup({ name: 'Lambeth North' })).id,
      bio: 'x',
      country: 'UK',
      skills: { create: [{ skillId: skill.id }] },
    })
    const bob = await createVolunteer({
      name: 'Bob',
      bio: 'Searchable bio',
      country: null,
      location: 'Paris, France',
    })
    await createVolunteer({ name: 'Hidden', consentMakeProfileVisibleInDirectory: false })
    await createVolunteer({ name: 'Pending', approvalStatus: 'pending' })
    await createVolunteer({ name: 'Gone', deletedAt: new Date() })
    const c = clientAs(me)
    const names = async (input: Parameters<typeof c.volunteers.list>[0]) =>
      (await c.volunteers.list(input)).volunteers.map((v) => v.name)

    const all = await c.volunteers.list({})
    expect(all.total).toBe(3)
    expect(all.volunteers.every((v) => v.hiddenFromDirectory === false)).toBe(true)
    expect(await names({ skillIds: [skill.id] })).toEqual(['Ann Searchable'])
    expect(await names({ skillIds: [] })).toHaveLength(3)
    expect((await names({ search: 'Searchable' })).sort()).toEqual(['Ann Searchable', 'Bob'])
    expect(await names({ localGroup: 'Lambeth North' })).toEqual(['Ann Searchable'])
    expect(await names({ localGroup: 'Paris' })).toEqual(['Bob'])
    expect((await c.volunteers.list({ limit: 1, offset: 1 })).volunteers).toHaveLength(1)
    expect(
      (await c.volunteers.list({ skillIds: [skill.id] })).volunteers[0].skills[0],
    ).toMatchObject({ id: skill.id, categoryName: expect.any(String) })

    expect(all.volunteers.every((v) => !('email' in v))).toBe(true)
    expect(await names({ search: ann.email! })).toEqual([])

    const admin = await createAdmin()
    const adminView = await clientAs(admin).volunteers.list({ search: 'Hidden' })
    expect(adminView.volunteers[0].hiddenFromDirectory).toBe(true)
    // A global admin sees each login address and can search by it.
    const byEmail = await clientAs(admin).volunteers.list({ search: ann.email! })
    expect(byEmail.volunteers.map((v) => [v.name, v.email])).toEqual([[ann.name, ann.email]])
    void bob
  })

  it("shows each member their own chapter's directory, and its staff the hidden profiles", async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const me = await createMember(home)
    const neighbour = await createMember(home, { name: 'Nell Neighbour' })
    const hidden = await createMember(home, {
      name: 'Hal Hidden',
      consentMakeProfileVisibleInDirectory: false,
    })
    const abroad = await createMember(away, { name: 'Abe Abroad' })
    const pooled = await createVolunteer({ name: 'Pat Pooled' })
    const ids = async (viewer: typeof me, input = {}) =>
      (await clientAs(viewer).volunteers.list(input)).volunteers.map((v) => v.id)

    const mine = await ids(me)
    expect(mine).toContain(neighbour.id)
    for (const id of [hidden.id, abroad.id, pooled.id]) expect(mine).not.toContain(id)
    // Asking for another chapter changes nothing for a member.
    expect(await ids(me, { chapter: away.id })).toEqual(mine)
    expect(await ids(await createChapterDeputy(home))).toContain(hidden.id)

    const admin = await createAdmin()
    expect(await ids(admin, { chapter: away.id })).toEqual([abroad.id])
    const pool = await ids(admin, { chapter: 'pool' })
    expect(pool).toContain(pooled.id)
    expect(pool).not.toContain(neighbour.id)
    expect(await ids(admin)).toEqual(expect.arrayContaining([neighbour.id, abroad.id, pooled.id]))
  })
})

describe('volunteers.getById across chapters', () => {
  it('hides someone in another chapter, unless the two already work on a project together', async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const me = await createMember(home)
    const abroad = await createMember(away)
    const c = clientAs(me)
    await expect(c.volunteers.getById({ id: abroad.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    const project = await createProject({ assigneeId: abroad.id })
    await prisma.workItemInterest.create({
      data: {
        workItemId: project.id,
        volunteerId: me.id,
        interestType: 'want_to_contribute',
        status: 'accepted',
      },
    })
    const profile = await c.volunteers.getById({ id: abroad.id })
    // Seen, but not reachable: contact stays within a chapter.
    expect(profile).toMatchObject({ id: abroad.id, canMessage: false, canRequestContact: true })
    expect(await clientAs(await createAdmin()).volunteers.getById({ id: abroad.id })).toMatchObject(
      { id: abroad.id, canMessage: true },
    )
  })
})

describe('volunteers.getById', () => {
  it('shows visible profiles with contact details to people who work together, plus history', async () => {
    const me = await createVolunteer()
    const skill = await createSkill()
    const vol = await createVolunteer({
      consentContactableByProjectOwners: true,
      consentShareContactInfoWithProjectOwner: true,
      discordHandle: 'vol#1',
      skills: { create: [{ skillId: skill.id }] },
    })
    await prisma.skillEndorsement.create({
      data: { volunteerId: vol.id, skillId: skill.id, endorsedById: me.id, rating: 'strong' },
    })
    const owned = await createProject({ assigneeId: vol.id })
    // Helping on vol's project puts me and vol together.
    await prisma.workItemInterest.create({
      data: {
        workItemId: owned.id,
        volunteerId: me.id,
        interestType: 'want_to_contribute',
        status: 'accepted',
      },
    })
    const proposed = await createProject({ creatorId: vol.id })
    await createProject({ creatorId: vol.id, status: 'pending_review' })
    await createRequest(null, {
      assigneeId: vol.id,
      status: 'completed',
      reviewRating: 'good',
      skillId: skill.id,
    })
    await createRequest(null, {
      assigneeId: vol.id,
      status: 'completed',
      reviewRating: 'needs_improvement',
    })
    await createRequest(null, { assigneeId: vol.id, status: 'completed', title: 'Unrated' })

    const view = await clientAs(me).volunteers.getById({ id: vol.id })
    expect(view.discordHandle).toBe('vol#1')
    expect(view).toMatchObject({ canMessage: true, canRequestContact: false })
    // How and when it was verified, for the chip's tooltip; never the notes, nor by whom.
    expect(view.endorsements).toEqual([
      {
        skillId: skill.id,
        rating: 'strong',
        skillName: skill.name,
        source: 'direct_observation',
        endorsedByName: null,
        createdAt: expect.any(Date),
      },
    ])
    expect(view.projects.map((p) => [p.id, p.roles.map((r) => r.role)]).sort()).toEqual(
      [
        [owned.id, ['owner']],
        [proposed.id, ['creator']],
      ].sort(),
    )
    expect(view.completedTasks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ reviewRating: 'good', skillName: skill.name }),
        expect.objectContaining({ reviewRating: null, title: 'Unrated' }),
      ]),
    )
    expect(view.completedTasks).toHaveLength(2)

    const shy = await createVolunteer({
      consentShareContactInfoWithProjectOwner: false,
      discordHandle: 'shy#1',
    })
    const stranger = await clientAs(me).volunteers.getById({ id: shy.id })
    expect(stranger.discordHandle).toBeUndefined()
    expect(stranger).toMatchObject({ canMessage: false, canRequestContact: true })
    expect((await clientAs(shy).volunteers.getById({ id: shy.id })).discordHandle).toBe('shy#1')
    const admin = await createAdmin()
    expect((await clientAs(admin).volunteers.getById({ id: shy.id })).discordHandle).toBe('shy#1')
    // The login address is on a profile for a global admin only, not even for the volunteer.
    for (const [viewer, target] of [
      [me, vol],
      [shy, shy],
    ]) {
      expect(await clientAs(viewer).volunteers.getById({ id: target.id })).not.toHaveProperty(
        'email',
      )
    }
    expect((await clientAs(admin).volunteers.getById({ id: shy.id })).email).toBe(shy.email)
    const chapter = await createChapter()
    const member = await createMember(chapter)
    expect(
      await clientAs(await createChapterLead(chapter)).volunteers.getById({ id: member.id }),
    ).not.toHaveProperty('email')
    await expect(clientAs(me).volunteers.getById({ id: 999_999 })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
  })

  it('lists every project and task they had a part in, current and past, as far as the viewer can see', async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const viewer = await createMember(home)
    const vol = await createMember(home)
    const join = (workItemId: number, interestType: string, status: InterestStatus) =>
      prisma.workItemInterest.create({
        data: { workItemId, volunteerId: vol.id, interestType, status, respondedAt: new Date() },
      })
    const inHome = { nationalChapterId: home.id }

    const deputised = await createProject(inHome)
    await prisma.projectDeputy.create({ data: { projectId: deputised.id, volunteerId: vol.id } })
    const joined = await createProject(inHome)
    await join(joined.id, 'want_to_contribute', 'accepted')
    const left = await createProject({ ...inHome, status: 'completed', completedAt: new Date() })
    await join(left.id, 'want_to_contribute', 'removed')
    const tasked = await createProject(inHome)
    const led = await createTask(tasked.id, { assigneeId: vol.id, claimedAt: new Date() })
    const helped = await createTask(tasked.id, { status: 'completed' })
    await join(helped.id, 'want_to_help_task', 'accepted')
    await createTask(tasked.id, { title: 'Not theirs' })
    // An application never accepted is no part in a project.
    const applied = await createProject(inHome)
    await prisma.workItemInterest.create({
      data: { workItemId: applied.id, volunteerId: vol.id, interestType: 'want_to_contribute' },
    })
    const withdrawn = await createProject(inHome)
    await prisma.workItemInterest.create({
      data: {
        workItemId: withdrawn.id,
        volunteerId: vol.id,
        interestType: 'want_to_contribute',
        status: 'withdrawn',
      },
    })
    // Another chapter's project stays out of sight of someone with no part in it.
    const abroad = await createProject({ nationalChapterId: away.id, assigneeId: vol.id })
    // A draft is its creator's and admins' alone.
    const draft = await createProject({ ...inHome, status: 'draft' })
    await join(draft.id, 'want_to_contribute', 'accepted')

    // Who left or was taken off shows only to the volunteer and their chapter's staff.
    const strangerView = await clientAs(viewer).volunteers.getById({ id: vol.id })
    expect(strangerView.projects.map((p) => p.id).sort()).toEqual(
      [deputised.id, joined.id, tasked.id].sort(),
    )
    expect(strangerView.projects.find((p) => p.id === tasked.id)!.tasks).toHaveLength(2)

    const { projects } = await clientAs(vol).volunteers.getById({ id: vol.id })
    const byId = new Map(projects.map((p) => [p.id, p]))
    // Their own project abroad is theirs to see.
    expect([...byId.keys()].sort()).toEqual(
      [deputised.id, joined.id, left.id, tasked.id, abroad.id].sort(),
    )
    expect(byId.get(deputised.id)).toMatchObject({
      current: true,
      roles: [{ role: 'deputy', ended: false }],
    })
    expect(byId.get(joined.id)!.roles).toMatchObject([{ role: 'member', ended: false }])
    expect(byId.get(left.id)).toMatchObject({
      current: false,
      roles: [{ role: 'member', ended: true }],
    })
    expect(byId.get(tasked.id)).toMatchObject({
      current: true,
      roles: [],
      tasks: [
        { id: led.id, role: 'assignee', current: true },
        { id: helped.id, role: 'helper', current: false },
      ],
    })
    expect(projects.at(-1)!.id).toBe(left.id)

    const leadView = await clientAs(await createChapterLead(home)).volunteers.getById({
      id: vol.id,
    })
    expect(leadView.projects.map((p) => p.id)).toContain(left.id)
    expect(leadView.projects.map((p) => p.id)).not.toContain(draft.id)

    const adminView = await clientAs(await createAdmin()).volunteers.getById({ id: vol.id })
    expect(adminView.projects.map((p) => p.id)).toEqual(
      expect.arrayContaining([abroad.id, draft.id]),
    )
  })

  it('shows a draft to the volunteer who created it', async () => {
    const chapter = await createChapter()
    const vol = await createMember(chapter)
    const draft = await createProject({
      nationalChapterId: chapter.id,
      status: 'draft',
      creatorId: vol.id,
    })
    const own = await clientAs(vol).volunteers.getById({ id: vol.id })
    expect(own.projects.map((p) => p.id)).toEqual([draft.id])
    const other = await clientAs(await createMember(chapter)).volunteers.getById({ id: vol.id })
    expect(other.projects).toEqual([])
  })

  it('reveals a hidden profile only to themselves, global admins, or an involving project owner', async () => {
    const hidden = await createVolunteer({ consentMakeProfileVisibleInDirectory: false })
    const stranger = await createVolunteer()
    const owner = await createVolunteer()
    await expect(clientAs(stranger).volunteers.getById({ id: hidden.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    await expect(clientAs(owner).volunteers.getById({ id: hidden.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect((await clientAs(hidden).volunteers.getById({ id: hidden.id })).id).toBe(hidden.id)
    expect((await clientAs(await createAdmin()).volunteers.getById({ id: hidden.id })).id).toBe(
      hidden.id,
    )
    const project = await createProject({ assigneeId: owner.id })
    await prisma.workItemInterest.create({
      data: { workItemId: project.id, volunteerId: hidden.id, interestType: 'want_to_contribute' },
    })
    expect((await clientAs(owner).volunteers.getById({ id: hidden.id })).id).toBe(hidden.id)
    const owner2 = await createVolunteer()
    const project2 = await createProject({ assigneeId: owner2.id })
    await createTask(project2.id, { assigneeId: hidden.id })
    expect((await clientAs(owner2).volunteers.getById({ id: hidden.id })).id).toBe(hidden.id)
  })
})

describe('application procedures', () => {
  it('reports and resubmits my application', async () => {
    const pending = await createVolunteer({
      approvalStatus: 'needs_info',
      applicationMessage: 'msg',
      applicationApplicantNotes: 'n',
    })
    expect(await clientAs(pending).volunteers.myApplication()).toEqual({
      approvalStatus: 'needs_info',
      applicationMessage: 'msg',
      applicationApplicantNotes: 'n',
    })
    expect(await clientAs(pending).volunteers.resubmitApplication()).toEqual({
      message: 'Application resubmitted for review',
    })
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: pending.id } })).approvalStatus,
    ).toBe('under_review')
    const approved = await createVolunteer()
    await expect(clientAs(approved).volunteers.resubmitApplication()).rejects.toMatchObject({
      message: 'Cannot resubmit a approved application',
    })
  })
})

describe('volunteers.updateMe and chapters', () => {
  it('lets someone with no country name one, but changes of country go by transfer', async () => {
    const chapter = await createChapter()
    const group = await createLocalGroup({
      country: chapter.country,
      nationalChapterId: chapter.id,
    })
    const fresh = await createVolunteer({ country: null })
    const out = await clientAs(fresh).volunteers.updateMe({
      country: chapter.country,
      localGroup: group.name,
    })
    expect(out).toMatchObject({ country: chapter.country, localGroup: group.name })
    const placed = await prisma.volunteer.findUniqueOrThrow({ where: { id: fresh.id } })
    expect(placed).toMatchObject({ nationalChapterId: chapter.id, localGroupId: group.id })

    // Sending the same country again is harmless; a different one is refused.
    expect(
      await clientAs(placed).volunteers.updateMe({ country: chapter.country, localGroup: null }),
    ).toMatchObject({ localGroup: null })
    // Chapters take countries in order, so this test's depends on how many came before.
    const elsewhere = chapter.country === 'Ghana' ? 'Kenya' : 'Ghana'
    await expect(
      clientAs(placed).volunteers.updateMe({ country: elsewhere }),
    ).rejects.toMatchObject({
      message: expect.stringContaining('transfer'),
    })
    const other = await createLocalGroup({ country: elsewhere })
    await expect(
      clientAs(placed).volunteers.updateMe({ localGroup: other.name }),
    ).rejects.toMatchObject({ message: "Choose one of your country's local groups" })
  })
})

describe('volunteers.updateMe', () => {
  it('updates scalar fields, consents, cookie choice and skills', async () => {
    const me = await createVolunteer({
      consentMakeProfileVisibleInDirectory: false,
      consentContactableByProjectOwners: false,
    })
    const s1 = await createSkill()
    const s2 = await createSkill()
    const c = clientAs(me)
    const out = await c.volunteers.updateMe({
      name: 'Renamed',
      country: 'UK',
      consentMakeProfileVisibleInDirectory: true,
      consentContactableByProjectOwners: true,
      consentShareContactInfoWithProjectOwner: true,
      cookieConsentAnalytics: null,
      skillIds: [s1.id, s2.id],
    })
    expect(out).toMatchObject({
      name: 'Renamed',
      country: 'UK',
      email: me.email,
      cookieConsentAnalytics: null,
    })
    expect(out.skills?.map((s) => s.id).sort()).toEqual([s1.id, s2.id].sort())
    const row = await prisma.volunteer.findUniqueOrThrow({ where: { id: me.id } })
    expect(row.locationConfirmedAt).not.toBeNull()
    expect(row.consentGivenAt).not.toBeNull()

    const cleared = await c.volunteers.updateMe({
      skillIds: [],
      cookieConsentAnalytics: true,
      consentMakeProfileVisibleInDirectory: false,
      consentContactableByProjectOwners: false,
      consentShareContactInfoWithProjectOwner: false,
    })
    expect(cleared.skills).toEqual([])
    expect(cleared.cookieConsentAnalytics).toBe(true)
    await prisma.skillEndorsement.create({
      data: { volunteerId: me.id, skillId: s1.id, endorsedById: me.id },
    })
    const untouched = await c.volunteers.updateMe({ bio: 'A different bio that is long enough' })
    expect(untouched.endorsements).toEqual([
      { skillId: s1.id, rating: 'verified', skillName: s1.name },
    ])
    expect(untouched.skills).toEqual([])
    expect(untouched.bio).toBe('A different bio that is long enough')
  })
})

describe('volunteers.getById manage.chapterDeputy', () => {
  it("offers a chapter's lead and global admins the deputy control, and nobody else", async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const member = await createMember(chapter, { consentMakeProfileVisibleInDirectory: true })
    const deputy = await createChapterDeputy(chapter)
    const control = async (viewer: Parameters<typeof clientAs>[0], id: number) =>
      (await clientAs(viewer).volunteers.getById({ id })).manage?.chapterDeputy ?? null

    expect(await control(lead, member.id)).toEqual({ chapterId: chapter.id, isDeputy: false })
    expect(await control(lead, deputy.id)).toEqual({ chapterId: chapter.id, isDeputy: true })
    expect(await control(await createAdmin(), member.id)).toEqual({
      chapterId: chapter.id,
      isDeputy: false,
    })
    // Nobody gets it for themselves or for the lead, nor does a deputy or a fellow member.
    expect(await control(lead, lead.id)).toBeNull()
    expect(await control(await createAdmin(), lead.id)).toBeNull()
    const admin = await createAdmin({ nationalChapterId: chapter.id, country: chapter.country })
    expect(await control(admin, admin.id)).toBeNull()
    expect(await control(deputy, member.id)).toBeNull()
    expect(await control(await createMember(chapter), member.id)).toBeNull()
    // Nor does anyone for someone in the holding pool.
    expect(await control(await createAdmin(), (await createVolunteer()).id)).toBeNull()
  })

  it('is not offered to appoint a duplicate account, but is to stand one down', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const original = await createMember(chapter)
    const duplicate = await createMember(chapter, { duplicateOfId: original.id })
    expect(
      (await clientAs(lead).volunteers.getById({ id: duplicate.id })).manage?.chapterDeputy,
    ).toBeNull()
    await prisma.chapterDeputy.create({
      data: { nationalChapterId: chapter.id, volunteerId: duplicate.id },
    })
    expect(
      (await clientAs(lead).volunteers.getById({ id: duplicate.id })).manage?.chapterDeputy,
    ).toEqual({
      chapterId: chapter.id,
      isDeputy: true,
    })
  })
})

describe('volunteers.getById manage', () => {
  const manageOf = async (viewer: Parameters<typeof clientAs>[0], id: number) =>
    (await clientAs(viewer).volunteers.getById({ id })).manage

  it('is offered to nobody who cannot run the member, nor to anyone on their own profile', async () => {
    const chapter = await createChapter()
    const member = await createMember(chapter, { consentMakeProfileVisibleInDirectory: true })
    const other = await createChapter()
    const lead = await createChapterLead(chapter)

    expect(await manageOf(await createMember(chapter), member.id)).toBeNull()
    expect(await manageOf(await createCoordinator(chapter), member.id)).toBeNull()
    expect(await manageOf(await createCoordinator(), member.id)).toBeNull()
    // Another chapter's staff do not see the member at all.
    await expect(manageOf(await createChapterLead(other), member.id)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    expect(await manageOf(lead, lead.id)).toBeNull()
    const admin = await createAdmin()
    expect(await manageOf(admin, admin.id)).toBeNull()
    // Viewing as a volunteer takes it away.
    const chapterAdmin = await createAdmin({
      nationalChapterId: chapter.id,
      country: chapter.country,
    })
    expect(await manageOf(chapterAdmin, member.id)).not.toBeNull()
    const asVolunteer = await clientAs(withoutAdminRights(chapterAdmin), {
      viewingAsVolunteer: true,
    }).volunteers.getById({ id: member.id })
    expect(asVolunteer.manage).toBeNull()
  })

  it("gives a chapter's deputy only the account controls, and its lead the deputy control too", async () => {
    const chapter = await createChapter()
    const member = await createMember(chapter)
    await createSession(member.id)
    // An expired session is not counted.
    await prisma.session.create({
      data: { volunteerId: member.id, tokenHash: `expired-${member.id}`, expiresAt: new Date(0) },
    })
    const noRoles = {
      chapterDeputy: null,
      chapterLead: null,
      coordinator: null,
      moveChapter: null,
      merge: null,
      removePicture: true,
      signOutEverywhere: { signedIn: true, apiTokens: 0 },
      suspend: { suspension: null },
      work: true,
      fastTrack: { on: false },
    }
    expect(await manageOf(await createChapterDeputy(chapter), member.id)).toEqual(noRoles)
    // Nor may they sign out anyone who outranks them: a deputy their lead, staff a global admin.
    const lead = await createChapterLead(chapter)
    const deputy = await createChapterDeputy(chapter)
    expect((await manageOf(deputy, lead.id))?.signOutEverywhere).toBeNull()
    const admin = await createAdmin({ nationalChapterId: chapter.id, country: chapter.country })
    expect((await manageOf(lead, admin.id))?.signOutEverywhere).toBeNull()
    // A lead signs out a deputy, but suspending one is a global admin's.
    expect(await manageOf(lead, deputy.id)).toMatchObject({
      removePicture: true,
      signOutEverywhere: { signedIn: false, apiTokens: 0 },
      suspend: null,
    })
    expect(await manageOf(deputy, lead.id)).toMatchObject({ removePicture: false, suspend: null })
    expect(await manageOf(lead, member.id)).toEqual({
      ...noRoles,
      chapterDeputy: { chapterId: chapter.id, isDeputy: false },
      merge: { pending: null },
    })
  })

  it('gives a global admin the lead, coordinator and move controls', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter, { name: 'Current Lead' })
    const member = await createMember(chapter)
    const admin = await createAdmin()

    expect(await manageOf(admin, member.id)).toEqual({
      chapterDeputy: { chapterId: chapter.id, isDeputy: false },
      chapterLead: {
        chapterId: chapter.id,
        isLead: false,
        currentLead: { id: lead.id, name: 'Current Lead' },
      },
      coordinator: { isCoordinator: false, remit: null },
      moveChapter: { chapterId: chapter.id },
      merge: { pending: null },
      removePicture: true,
      signOutEverywhere: { signedIn: false, apiTokens: 0 },
      suspend: { suspension: null },
      work: true,
      fastTrack: { on: false },
    })
    expect(await manageOf(admin, lead.id)).toMatchObject({
      chapterDeputy: null,
      chapterLead: { chapterId: chapter.id, isLead: true, currentLead: null },
    })
    const coordinator = await createCoordinator(chapter)
    expect((await manageOf(admin, coordinator.id))?.coordinator).toEqual({
      isCoordinator: true,
      remit: 'Media',
    })
  })

  it('offers no role a member cannot take, but still lets one be taken away', async () => {
    const chapter = await createChapter()
    await createChapterLead(chapter)
    const admin = await createAdmin()
    const original = await createMember(chapter)
    const duplicate = await createMember(chapter, { duplicateOfId: original.id })
    expect(await manageOf(admin, duplicate.id)).toMatchObject({
      chapterDeputy: null,
      chapterLead: null,
      coordinator: null,
      work: false,
    })
    const applicant = await createMember(chapter, { approvalStatus: 'pending' })
    expect((await manageOf(admin, applicant.id))?.work).toBe(false)
    const unconfirmed = await createMember(chapter, { emailConfirmed: false })
    expect((await manageOf(admin, unconfirmed.id))?.coordinator).toBeNull()
    const leadless = await createChapter()
    const coordinating = await createCoordinator(leadless, { duplicateOfId: original.id })
    expect(await manageOf(admin, coordinating.id)).toMatchObject({
      chapterLead: null,
      coordinator: { isCoordinator: true },
    })
    const pooled = await createVolunteer()
    expect(await manageOf(admin, pooled.id)).toMatchObject({
      chapterDeputy: null,
      chapterLead: null,
      moveChapter: { chapterId: null },
    })
  })
})

describe('volunteers.getById endorsements', () => {
  it("names who verified a skill only to the person's chapter staff and those who see full profiles", async () => {
    const chapter = await createChapter()
    const verifier = await createChapterLead(chapter, { name: 'Vera Verifier' })
    const vol = await createMember(chapter, { consentMakeProfileVisibleInDirectory: true })
    const skill = await createSkill()
    await prisma.skillEndorsement.create({
      data: { volunteerId: vol.id, skillId: skill.id, endorsedById: verifier.id },
    })
    const verifiedBy = async (viewer: Parameters<typeof clientAs>[0]) =>
      (await clientAs(viewer).volunteers.getById({ id: vol.id })).endorsements?.map(
        (e) => e.endorsedByName,
      )

    expect(await verifiedBy(await createChapterDeputy(chapter))).toEqual(['Vera Verifier'])
    expect(await verifiedBy(verifier)).toEqual(['Vera Verifier'])
    expect(await verifiedBy(await createAdmin())).toEqual(['Vera Verifier'])
    expect(await verifiedBy(await createCoordinator())).toEqual(['Vera Verifier'])
    // A fellow member, the person themselves, and another chapter's staff see only how and when.
    expect(await verifiedBy(await createMember(chapter))).toEqual([null])
    expect(await verifiedBy(vol)).toEqual([null])
    const elsewhere = await createChapterDeputy(await createChapter())
    // Working on a project together lets them open the profile at all.
    await prisma.workItemInterest.create({
      data: {
        workItemId: (await createProject({ assigneeId: vol.id })).id,
        volunteerId: elsewhere.id,
        interestType: 'want_to_contribute',
        status: 'accepted',
      },
    })
    expect(await verifiedBy(elsewhere)).toEqual([null])
  })
})

describe('volunteers.getById move', () => {
  const moveOf = async (viewer: Parameters<typeof clientAs>[0], id: number) =>
    (await clientAs(viewer).volunteers.getById({ id })).move

  it("offers a chapter's staff to send their member on, and another chapter's to bring them in", async () => {
    const [home, other] = [await createChapter(), await createChapter()]
    const member = await createMember(home, { consentMakeProfileVisibleInDirectory: true })
    const deputy = await createChapterDeputy(home)
    expect(await moveOf(deputy, member.id)).toEqual({
      send: true,
      toPool: true,
      bringInto: null,
      pending: null,
    })
    // A global admin moves people directly, so is offered no request.
    expect(await moveOf(await createAdmin(), member.id)).toBeNull()
    expect(await moveOf(await createMember(home), member.id)).toBeNull()
    expect(await moveOf(deputy, deputy.id)).toBeNull()

    // Another chapter's lead who can see the member (they share a project) may ask for them.
    const otherLead = await createChapterLead(other, { name: 'Other Lead' })
    const project = await createProject({ nationalChapterId: null, assigneeId: otherLead.id })
    await prisma.workItemInterest.create({
      data: {
        workItemId: project.id,
        volunteerId: member.id,
        status: 'accepted',
        interestType: 'want_to_contribute',
      },
    })
    expect(await moveOf(otherLead, member.id)).toEqual({
      send: false,
      toPool: false,
      bringInto: { id: other.id, name: other.name },
      pending: null,
    })

    // Once asked, both sides see it waiting: one may answer, the other withdraw.
    await clientAs(otherLead).chapterTransfers.requestFor({
      volunteerId: member.id,
      toChapterId: other.id,
    })
    const waiting = {
      kind: 'BRING',
      fromChapterName: home.name,
      toChapterName: other.name,
      requestedByName: 'Other Lead',
    }
    expect((await moveOf(deputy, member.id))?.pending).toMatchObject({
      ...waiting,
      canAnswer: true,
      canWithdraw: false,
    })
    expect((await moveOf(otherLead, member.id))?.pending).toMatchObject({
      ...waiting,
      canAnswer: false,
      canWithdraw: true,
    })
    // A third chapter's staff who can see the member see nothing of it, nor may ask meanwhile.
    const third = await createChapterLead(await createChapter())
    await prisma.workItemInterest.create({
      data: {
        workItemId: (await createProject({ nationalChapterId: null, assigneeId: third.id })).id,
        volunteerId: member.id,
        status: 'accepted',
        interestType: 'want_to_contribute',
      },
    })
    expect(await moveOf(third, member.id)).toBeNull()
  })

  it('offers no move of a lead or deputy to staff who did not appoint them', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const [deputy, other] = [await createChapterDeputy(chapter), await createChapterDeputy(chapter)]
    expect(await moveOf(deputy, lead.id)).toBeNull()
    expect(await moveOf(deputy, other.id)).toBeNull()
    expect(await moveOf(lead, deputy.id)).toMatchObject({ send: true, toPool: true })
  })

  it('offers no request for an applicant or a duplicate, only the move to the pool', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const applicant = await createMember(chapter, { approvalStatus: 'pending' })
    expect(await moveOf(lead, applicant.id)).toMatchObject({ send: false, toPool: true })
    const pooled = await createVolunteer()
    expect(await moveOf(await createAdmin(), pooled.id)).toBeNull()
  })
})
