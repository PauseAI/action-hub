import { describe, expect, it } from 'vitest'
import { createChapter, createLocalGroup } from '@/test/factories'
import { projectLocation } from './project-location'

const member = (chapterId: number | null) => ({
  globalAdmin: false,
  chapterId,
  role: null,
  coordinator: false,
  organiser: false,
})
const global = {
  globalAdmin: true,
  chapterId: null,
  role: null,
  coordinator: false,
  organiser: false,
}

describe('projectLocation', () => {
  it("puts a new project in its creator's chapter, online unless asked", async () => {
    const chapter = await createChapter()
    expect(await projectLocation(member(chapter.id), {})).toEqual({
      nationalChapterId: chapter.id,
      reach: 'REMOTE',
      localGroupId: null,
      city: null,
      chapterChanged: false,
    })
    expect(await projectLocation(member(null), { reach: 'NATIONWIDE' })).toMatchObject({
      nationalChapterId: null,
      reach: 'NATIONWIDE',
    })
  })

  it('never makes a project "across the country", which says neither, but keeps one that is', async () => {
    const chapter = await createChapter()
    const access = member(chapter.id)
    const refused = { message: 'Say whether it happens online or in person' }
    await expect(projectLocation(access, { reach: 'COUNTRY_WIDE' })).rejects.toMatchObject(refused)
    const online = {
      nationalChapterId: chapter.id,
      reach: 'REMOTE' as const,
      localGroupId: null,
      city: null,
    }
    await expect(projectLocation(access, { reach: 'COUNTRY_WIDE' }, online)).rejects.toMatchObject(
      refused,
    )
    const unset = { ...online, reach: 'COUNTRY_WIDE' as const }
    expect(await projectLocation(access, { reach: 'COUNTRY_WIDE' }, unset)).toMatchObject({
      reach: 'COUNTRY_WIDE',
    })
    expect(await projectLocation(access, {}, unset)).toMatchObject({ reach: 'COUNTRY_WIDE' })
  })

  it('makes an in-person project in a town name the town, and only that kind keep one', async () => {
    const chapter = await createChapter()
    const access = member(chapter.id)
    expect(await projectLocation(access, { reach: 'CITY', city: '  Leeds ' })).toMatchObject({
      reach: 'CITY',
      city: 'Leeds',
      localGroupId: null,
    })
    const refused = { message: 'Name the town or city it happens in' }
    await expect(projectLocation(access, { reach: 'CITY' })).rejects.toMatchObject(refused)
    await expect(projectLocation(access, { reach: 'CITY', city: ' ' })).rejects.toMatchObject(
      refused,
    )
    const current = {
      nationalChapterId: chapter.id,
      reach: 'CITY' as const,
      localGroupId: null,
      city: 'Leeds',
    }
    expect(await projectLocation(access, {}, current)).toMatchObject({ city: 'Leeds' })
    expect(await projectLocation(access, { reach: 'REMOTE' }, current)).toMatchObject({
      reach: 'REMOTE',
      city: null,
    })
  })

  it("makes a local project name one of its own chapter's groups", async () => {
    const chapter = await createChapter()
    const other = await createChapter()
    const group = await createLocalGroup({
      country: chapter.country,
      nationalChapterId: chapter.id,
    })
    const elsewhere = await createLocalGroup({
      country: other.country,
      nationalChapterId: other.id,
    })
    const access = member(chapter.id)
    expect(await projectLocation(access, { reach: 'LOCAL', localGroupId: group.id })).toMatchObject(
      { reach: 'LOCAL', localGroupId: group.id },
    )
    const refused = { message: "A local project needs one of its chapter's local groups" }
    await expect(projectLocation(access, { reach: 'LOCAL' })).rejects.toMatchObject(refused)
    await expect(
      projectLocation(access, { reach: 'LOCAL', localGroupId: elsewhere.id }),
    ).rejects.toMatchObject(refused)
    await expect(
      projectLocation(access, { reach: 'LOCAL', localGroupId: 999_999 }),
    ).rejects.toMatchObject(refused)
    // A group left on a project stays when only something else changes.
    const current = {
      nationalChapterId: chapter.id,
      reach: 'LOCAL' as const,
      localGroupId: group.id,
      city: null,
    }
    expect(await projectLocation(access, {}, current)).toMatchObject({ localGroupId: group.id })
  })

  it('lets only a global admin move a project, and a moved local one becomes nationwide', async () => {
    const [from, to] = [await createChapter(), await createChapter()]
    const group = await createLocalGroup({ country: from.country, nationalChapterId: from.id })
    const current = {
      nationalChapterId: from.id,
      reach: 'LOCAL' as const,
      localGroupId: group.id,
      city: null,
    }
    await expect(
      projectLocation(member(from.id), { chapterId: to.id }, current),
    ).rejects.toMatchObject({ message: 'Only a global admin moves a project to another chapter' })
    expect(await projectLocation(global, { chapterId: to.id }, current)).toEqual({
      nationalChapterId: to.id,
      reach: 'NATIONWIDE',
      localGroupId: null,
      city: null,
      chapterChanged: true,
    })
    const inTown = { ...current, reach: 'CITY' as const, localGroupId: null, city: 'Leeds' }
    expect(await projectLocation(global, { chapterId: to.id }, inTown)).toMatchObject({
      reach: 'NATIONWIDE',
      city: null,
    })
    expect(
      await projectLocation(global, { chapterId: null }, { ...current, reach: 'REMOTE' }),
    ).toMatchObject({ nationalChapterId: null, reach: 'REMOTE', chapterChanged: true })
    await expect(projectLocation(global, { chapterId: 999_999 }, current)).rejects.toMatchObject({
      code: 'NOT_FOUND',
    })
    // A global admin creates straight into any chapter.
    expect(await projectLocation(global, { chapterId: to.id })).toMatchObject({
      nationalChapterId: to.id,
      chapterChanged: false,
    })
  })
})
