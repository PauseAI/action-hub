import { describe, it, expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createChapter,
  createChapterLead,
  createMember,
  createProject,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'

const template = (title: string, createdById: number, structure: object | string) =>
  prisma.template.create({
    data: {
      title,
      createdById,
      structure: typeof structure === 'string' ? structure : JSON.stringify(structure),
    },
  })

describe('admin.overview.unplaced', () => {
  it("lists the live projects and own templates that don't say online or in person", async () => {
    const [home, away] = [await createChapter(), await createChapter()]
    const lead = await createChapterLead(home)
    const admin = await createAdmin()
    const unset = { status: 'ready' as const, reach: 'COUNTRY_WIDE' as const }
    const mine = await createProject({ ...unset, title: 'Unset here', nationalChapterId: home.id })
    await createProject({ ...unset, title: 'Unset there', nationalChapterId: away.id })
    await createProject({
      ...unset,
      title: 'Done',
      status: 'completed',
      nationalChapterId: home.id,
    })
    await createProject({ ...unset, title: 'Draft', status: 'draft', nationalChapterId: home.id })
    // A chapter's requests board is no project anyone runs.
    await createProject({
      ...unset,
      status: 'in_progress',
      standingRequests: true,
      nationalChapterId: home.id,
    })
    await createProject({ status: 'ready', reach: 'REMOTE', nationalChapterId: home.id })
    const said = await template('Said nothing', lead.id, {
      sourceType: 'PROJECT',
      reach: 'COUNTRY_WIDE',
    })
    const older = await template('Older', lead.id, {
      sourceType: 'PROJECT',
      remoteEligibility: 'NONE',
    })
    await template('Online', lead.id, { sourceType: 'PROJECT', reach: 'REMOTE' })
    await template('Unreadable', lead.id, 'not json')
    await template("Someone else's", admin.id, { sourceType: 'PROJECT' })

    const c = clientAs(lead)
    const listed = await c.admin.overview.unplaced()
    expect(listed.projects).toEqual([
      { id: mine.id, title: 'Unset here', nationalChapterId: home.id, chapterName: home.name },
    ])
    expect(listed.templates.map((t) => t.title)).toEqual(['Older', 'Said nothing'])
    expect((await c.admin.overview.counts()).unplacedProjects).toBe(3)

    // A global admin sees every chapter's, and every template.
    const all = await clientAs(admin).admin.overview.unplaced()
    expect(all.projects.map((p) => p.title).sort()).toEqual(['Unset here', 'Unset there'])
    expect(all.templates.map((t) => t.title)).toContain("Someone else's")

    // Marking them takes them off the list.
    await c.projects.update({ id: mine.id, reach: 'REMOTE' })
    await c.templates.update({ id: said.id, reach: 'NATIONWIDE' })
    await c.templates.update({ id: older.id, reach: 'REMOTE' })
    expect(await c.admin.overview.unplaced()).toEqual({ projects: [], templates: [] })
    const kept = await prisma.template.findUniqueOrThrow({ where: { id: said.id } })
    expect(JSON.parse(kept.structure)).toEqual({ sourceType: 'PROJECT', reach: 'NATIONWIDE' })
  })

  it('makes a draft say online or in person before it is submitted', async () => {
    const chapter = await createChapter()
    const lead = await createChapterLead(chapter)
    const draft = await createProject({
      status: 'draft',
      reach: 'COUNTRY_WIDE',
      isOrgProposed: true,
      creatorId: lead.id,
      nationalChapterId: chapter.id,
    })
    await prisma.workItem.create({
      data: { type: 'TASK', title: 'Do it', parentId: draft.id, status: 'not_started' },
    })
    const c = clientAs(lead)
    await expect(c.projects.publishDraft({ id: draft.id })).rejects.toMatchObject({
      message: 'Say whether it happens online or in person before submitting it',
    })
    await c.projects.update({ id: draft.id, reach: 'REMOTE' })
    await c.projects.publishDraft({ id: draft.id })
    expect((await prisma.workItem.findUniqueOrThrow({ where: { id: draft.id } })).status).not.toBe(
      'draft',
    )
  })

  it('is for chapter staff and global admins', async () => {
    const member = await createMember(await createChapter())
    await expect(clientAs(member).admin.overview.unplaced()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    })
  })
})
