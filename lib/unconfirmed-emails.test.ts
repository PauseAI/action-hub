import { describe, it, expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createChapterDeputy,
  createChapterLead,
  createChapter,
  createCoordinator,
  createMember,
  createOnboardingMember,
  createProject,
  createTask,
  createTeam,
  createVolunteer,
} from '@/test/factories'
import { unconfirmedAccounts } from './unconfirmed-emails'

const unconfirmed = { emailConfirmed: false }

describe('unconfirmedAccounts', () => {
  it('lists approved, live, unconfirmed accounts and what they are part of', async () => {
    const uk = await chapterFor('UK')
    const busy = await createMember(uk, {
      ...unconfirmed,
      name: 'Busy Unconfirmed',
      lastActiveAt: new Date('2026-12-01'),
    })

    const owned = await createProject({ title: 'Owned Project', assigneeId: busy.id })
    await createProject({ title: 'Done Project', assigneeId: busy.id, status: 'completed' })
    await createProject({ title: 'Draft Project', assigneeId: busy.id, status: 'draft' })
    // A task left open on a project that was put away is not live work.
    const archived = await createProject({ title: 'Archived Project', status: 'archived' })
    const stranded = await createTask(archived.id)
    await prisma.workItem.update({ where: { id: stranded.id }, data: { assigneeId: busy.id } })
    await prisma.workItem.create({
      data: {
        type: 'QUICK_TASK',
        status: 'in_progress',
        title: 'Claimed Quick Task',
        assigneeId: busy.id,
      },
    })
    await prisma.workItem.create({
      data: {
        type: 'QUICK_TASK',
        status: 'completed',
        title: 'Done Quick Task',
        assigneeId: busy.id,
      },
    })
    const deputised = await createProject({ title: 'Deputy Project' })
    await prisma.projectDeputy.create({ data: { projectId: deputised.id, volunteerId: busy.id } })
    const joined = await createProject({ title: 'Joined Project' })
    await prisma.workItemInterest.create({
      data: {
        volunteerId: busy.id,
        workItemId: joined.id,
        interestType: 'want_to_contribute',
        status: 'accepted',
      },
    })
    // Owner and member both: listed once, as owner.
    await prisma.workItemInterest.create({
      data: {
        volunteerId: busy.id,
        workItemId: owned.id,
        interestType: 'want_to_contribute',
        status: 'accepted',
      },
    })
    const led = await createTask(owned.id)
    await prisma.workItem.update({ where: { id: led.id }, data: { assigneeId: busy.id } })
    const finished = await createTask(owned.id)
    await prisma.workItem.update({
      where: { id: finished.id },
      data: { assigneeId: busy.id, status: 'completed' },
    })
    const helped = await createTask(joined.id)
    await prisma.workItemInterest.create({
      data: {
        volunteerId: busy.id,
        workItemId: helped.id,
        interestType: 'want_to_help_task',
        status: 'accepted',
      },
    })
    const team = await createTeam({ name: 'Unconfirmed Team' })
    await prisma.teamMembership.create({
      data: { teamId: team.id, volunteerId: busy.id, role: 'leader' },
    })
    await prisma.onboardingMember.create({ data: { volunteerId: busy.id, role: 'MEMBER' } })

    const quiet = await createVolunteer({ ...unconfirmed, name: 'Quiet Unconfirmed' })
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter, { ...unconfirmed, name: 'Lead Unconfirmed' })
    const deputy = await createChapterDeputy(chapter, {
      ...unconfirmed,
      name: 'Deputy Unconfirmed',
    })
    const coordinator = await createCoordinator(undefined, {
      ...unconfirmed,
      name: 'Coordinator Unconfirmed',
    })
    await prisma.globalRole.create({
      data: { volunteerId: coordinator.id, role: 'COMMUNITY_ORGANISER' },
    })
    await createOnboardingMember('LEAD', { ...unconfirmed, name: 'Onboarding Lead Unconfirmed' })
    await createOnboardingMember('DEPUTY', {
      ...unconfirmed,
      name: 'Onboarding Deputy Unconfirmed',
    })

    // Not listed: confirmed, not approved, deleted, suspended or merged away.
    await createVolunteer({ name: 'Confirmed' })
    await createVolunteer({ ...unconfirmed, name: 'Applicant', approvalStatus: 'pending' })
    await createVolunteer({ ...unconfirmed, name: 'Deleted', deletedAt: new Date() })
    await createVolunteer({ ...unconfirmed, name: 'Suspended', suspendedAt: new Date() })
    await createVolunteer({ ...unconfirmed, name: 'Merged', mergedIntoId: quiet.id })

    const { total, people } = await unconfirmedAccounts()
    expect(total).toBe(7)
    expect(people.map((p) => p.name)).toEqual([
      'Busy Unconfirmed',
      'Quiet Unconfirmed',
      'Lead Unconfirmed',
      'Deputy Unconfirmed',
      'Coordinator Unconfirmed',
      'Onboarding Lead Unconfirmed',
      'Onboarding Deputy Unconfirmed',
    ])
    expect(people[0]).toEqual({
      id: busy.id,
      name: 'Busy Unconfirmed',
      email: busy.email,
      chapter: uk.name,
      joinedAt: busy.createdAt,
      lastActiveAt: new Date('2026-12-01'),
      tasksLeading: 2,
      tasksHelping: 1,
      projects: [
        { id: owned.id, title: 'Owned Project', role: 'Owner' },
        { id: deputised.id, title: 'Deputy Project', role: 'Deputy' },
        { id: joined.id, title: 'Joined Project', role: 'Member' },
      ],
      teams: [{ id: team.id, name: 'Unconfirmed Team', role: 'leader' }],
      roles: ['Onboarding member'],
    })
    const roles = Object.fromEntries(people.map((p) => [p.id, p.roles]))
    expect(people[1]).toMatchObject({ chapter: null, projects: [], teams: [] })
    expect(roles[lead.id]).toEqual([`${chapter.name} lead`])
    expect(roles[deputy.id]).toEqual([`${chapter.name} deputy`])
    expect(roles[coordinator.id]).toEqual(['Coordinator', 'Global community organiser'])
    expect(people[5].roles).toEqual(['Onboarding lead'])
    expect(people[6].roles).toEqual(['Onboarding deputy'])
  })

  it('pages through every account exactly once, most recently active first', async () => {
    // Three share a last-active time, so only the id keeps their order the same on every page.
    const tied = new Date('2099-01-01T12:00:00Z')
    for (const n of [1, 2, 3]) {
      await createVolunteer({ ...unconfirmed, name: `Tied ${n}`, lastActiveAt: tied })
    }
    await createVolunteer({
      ...unconfirmed,
      name: 'Latest',
      lastActiveAt: new Date('2099-02-01T12:00:00Z'),
    })
    const { total, people: all } = await unconfirmedAccounts({ limit: 100 })
    expect(total).toBe(all.length)
    expect(total).toBeGreaterThan(4)
    expect(all.slice(0, 4).map((p) => p.name)).toEqual(['Latest', 'Tied 1', 'Tied 2', 'Tied 3'])

    const paged: number[] = []
    for (let offset = 0; offset < total; offset += 2) {
      const page = await unconfirmedAccounts({ limit: 2, offset })
      expect(page.total).toBe(total)
      expect(page.people.length).toBeLessThanOrEqual(2)
      paged.push(...page.people.map((p) => p.id))
    }
    expect(paged).toEqual(all.map((p) => p.id))
    expect(new Set(paged).size).toBe(total)
    expect((await unconfirmedAccounts({ limit: 2, offset: total })).people).toEqual([])
  })
})
