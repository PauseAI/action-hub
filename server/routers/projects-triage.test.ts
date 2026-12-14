import { describe, it, expect, vi } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createMember,
  createTeam,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'

const proposal = {
  title: 'Leaflet the high street',
  description: 'Hand out leaflets so shoppers hear about the pause',
  collaborationLink: null,
  projectType: null,
  estimatedDuration: null,
  timeCommitmentHoursPerWeek: null,
  urgency: 'medium',
  isSeekingHelp: true,
  tasks: [{ title: 'Print leaflets' }],
  saveAsDraft: true,
}

const row = (id: number) => prisma.workItem.findUniqueOrThrow({ where: { id } })

async function chapterWithTeams() {
  const chapter = await createChapter()
  const volunteer = await createMember(chapter)
  const leader = await createMember(chapter)
  const team = await createTeam({ nationalChapterId: chapter.id })
  const led = await createTeam({ nationalChapterId: chapter.id })
  await prisma.teamMembership.createMany({
    data: [
      { teamId: team.id, volunteerId: volunteer.id },
      { teamId: led.id, volunteerId: leader.id, role: 'leader' },
      { teamId: team.id, volunteerId: leader.id },
    ],
  })
  return { chapter, volunteer, leader, team, led }
}

describe('a proposal’s priority and team', () => {
  it('are left for its reviewers, unless its proposer leads the team', async () => {
    const { volunteer, leader, team, led } = await chapterWithTeams()

    // A team member is not its leader, and nobody else sets the priority.
    await expect(
      clientAs(volunteer).projects.create({ ...proposal, teamId: team.id }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: 'A proposal goes in a team its reviewers choose, unless you run the team',
    })
    await expect(
      clientAs(volunteer).projects.create({ ...proposal, urgency: 'high' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: "A project's priority is set by its reviewers",
    })
    await expect(
      clientAs(leader).projects.create({ ...proposal, teamId: team.id }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })

    const plain = await clientAs(volunteer).projects.create({
      ...proposal,
      urgency: 'medium',
      wantToOwn: true,
    })
    expect(await row(plain.id)).toMatchObject({ urgency: 'medium', teamId: null })
    const brought = await clientAs(leader).projects.create({ ...proposal, teamId: led.id })
    expect((await row(brought.id)).teamId).toBe(led.id)
    // A deputy runs the team too.
    await prisma.teamMembership.update({
      where: { teamId_volunteerId: { teamId: team.id, volunteerId: volunteer.id } },
      data: { role: 'deputy' },
    })
    const deputised = await clientAs(volunteer).projects.create({ ...proposal, teamId: team.id })
    expect((await row(deputised.id)).teamId).toBe(team.id)
    await prisma.teamMembership.update({
      where: { teamId_volunteerId: { teamId: team.id, volunteerId: volunteer.id } },
      data: { role: 'member' },
    })

    // Owning a draft is no way round it; submitting the values it has is fine.
    const mine = clientAs(volunteer)
    await expect(mine.projects.update({ id: plain.id, urgency: 'high' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await expect(mine.projects.update({ id: plain.id, teamId: team.id })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await mine.projects.update({ id: plain.id, urgency: 'medium', teamId: null, title: 'Kept' })
    expect(await row(plain.id)).toMatchObject({ title: 'Kept', urgency: 'medium', teamId: null })

    // A leader moves their proposal between no team and the one they lead.
    await clientAs(leader).projects.update({ id: brought.id, teamId: null })
    await clientAs(leader).projects.update({ id: brought.id, teamId: led.id })
    expect((await row(brought.id)).teamId).toBe(led.id)
  })

  it('are set by its chapter’s staff, at review or in the editor', async () => {
    const { chapter, volunteer, team, led } = await chapterWithTeams()
    const lead = await createChapterLead(chapter)
    const deputy = await createChapterDeputy(chapter)
    const elsewhere = await createTeam({ nationalChapterId: (await createChapter()).id })

    const made = await clientAs(lead).projects.create({
      ...proposal,
      urgency: 'high',
      teamId: team.id,
    })
    expect(await row(made.id)).toMatchObject({ urgency: 'high', teamId: team.id })

    const { id } = await clientAs(volunteer).projects.create({ ...proposal, wantToOwn: true })
    await clientAs(volunteer).projects.publishDraft({ id })
    await clientAs(deputy).projects.update({ id, urgency: 'low', teamId: led.id })
    expect(await row(id)).toMatchObject({ urgency: 'low', teamId: led.id })

    await expect(
      clientAs(lead).admin.projects.review({ id, status: 'approved', teamId: elsewhere.id }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    await clientAs(lead).admin.projects.review({
      id,
      status: 'needs_discussion',
      comment: 'Say where',
      urgency: 'high',
    })
    expect(await row(id)).toMatchObject({
      status: 'needs_discussion',
      urgency: 'high',
      teamId: led.id,
    })
    // Nor can its proposer take it out of the team a reviewer chose.
    await expect(clientAs(volunteer).projects.update({ id, teamId: null })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
    await clientAs(volunteer).projects.resubmit({ id })
    await clientAs(lead).admin.projects.review({ id, status: 'approved', teamId: team.id })
    expect(await row(id)).toMatchObject({ status: 'ready', urgency: 'high', teamId: team.id })

    // A review that leaves them alone keeps what the project has, whatever that is.
    const odd = await clientAs(volunteer).projects.create({ ...proposal, wantToOwn: true })
    await clientAs(volunteer).projects.publishDraft({ id: odd.id })
    await prisma.workItem.update({
      where: { id: odd.id },
      data: { urgency: 'urgent', teamId: elsewhere.id },
    })
    await clientAs(lead).admin.projects.review({
      id: odd.id,
      status: 'approved',
      teamId: elsewhere.id,
    })
    expect(await row(odd.id)).toMatchObject({
      status: 'ready',
      urgency: 'urgent',
      teamId: elsewhere.id,
    })

    // Once approved, its owner runs it and may move it to any of the chapter's teams, but the
    // priority stays its reviewers'.
    await clientAs(volunteer).projects.update({ id, teamId: led.id })
    expect((await row(id)).teamId).toBe(led.id)
    await expect(clientAs(volunteer).projects.update({ id, urgency: 'low' })).rejects.toMatchObject(
      { code: 'FORBIDDEN' },
    )
  })

  it('tells the team a reviewer chose when a planned project is approved', async () => {
    const { volunteer, team } = await chapterWithTeams()
    const admin = await createAdmin()
    const { id } = await clientAs(volunteer).projects.create({ ...proposal, wantToOwn: true })
    await clientAs(volunteer).projects.publishDraft({ id })
    await prisma.workItem.update({ where: { id }, data: { plannedAt: new Date() } })

    await clientAs(admin).admin.projects.review({ id, status: 'approved', teamId: team.id })
    await vi.waitFor(async () =>
      expect(
        await prisma.notification.findFirst({
          where: { type: 'team_project_assigned', entityId: id, volunteerId: volunteer.id },
        }),
      ).not.toBeNull(),
    )
  })
})
