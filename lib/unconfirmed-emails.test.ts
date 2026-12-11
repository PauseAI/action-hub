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
  createAdmin,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'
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
    await prisma.session.create({
      data: {
        volunteerId: busy.id,
        tokenHash: `unconfirmed-${busy.id}`,
        createdAt: new Date('2026-11-30'),
        expiresAt: new Date('2099-01-01'),
      },
    })

    const owned = await createProject({ title: 'Owned Project', assigneeId: busy.id })
    await createProject({ title: 'Done Project', assigneeId: busy.id, status: 'completed' })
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

    const people = await unconfirmedAccounts()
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
      lastSignInAt: new Date('2026-11-30'),
      tasksLeading: 1,
      tasksHelping: 1,
      projects: [
        { id: owned.id, title: 'Owned Project', role: 'Owner' },
        { id: deputised.id, title: 'Deputy Project', role: 'Deputy' },
        { id: joined.id, title: 'Joined Project', role: 'Member' },
      ],
      teams: [{ id: team.id, name: 'Unconfirmed Team', leader: true }],
      roles: ['Onboarding member'],
    })
    const roles = Object.fromEntries(people.map((p) => [p.id, p.roles]))
    expect(people[1]).toMatchObject({ chapter: null, lastSignInAt: null, projects: [], teams: [] })
    expect(roles[lead.id]).toEqual([`${chapter.name} lead`])
    expect(roles[deputy.id]).toEqual([`${chapter.name} deputy`])
    expect(roles[coordinator.id]).toEqual(['Coordinator'])
    expect(people[5].roles).toEqual(['Onboarding lead'])
    expect(people[6].roles).toEqual(['Onboarding deputy'])
  })

  it('is for global admins alone', async () => {
    const uk = await chapterFor('UK')
    await expect(
      clientAs(await createChapterLead(uk)).admin.unconfirmedEmails.list(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      clientAs(await createVolunteer()).admin.unconfirmedEmails.list(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(Array.isArray(await clientAs(await createAdmin()).admin.unconfirmedEmails.list())).toBe(
      true,
    )
  })
})
