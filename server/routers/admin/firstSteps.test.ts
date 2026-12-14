import { describe, it, expect } from 'vitest'
import { prisma } from '@/lib/prisma'
import {
  createAdmin,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createMember,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'
import type { FirstStepScope } from '@/lib/first-steps'

const notFound = { code: 'NOT_FOUND' }
const forbidden = { code: 'FORBIDDEN' }
const task = (title: string) => ({
  title,
  body: '',
  url: `https://example.org/${encodeURIComponent(title)}`,
})
const titles = async (client: ReturnType<typeof clientAs>, scope: FirstStepScope) =>
  (await client.admin.firstSteps.list({ scope })).map((t) => t.title)

describe('admin.firstSteps', () => {
  it('lets a global admin keep tasks for everyone, a country and a chapter apart', async () => {
    const admin = clientAs(await createAdmin())
    const chapter = await createChapter()
    const everyone = { kind: 'everyone' } as const
    const ghana = { kind: 'country', country: 'Ghana' } as const
    const mine = { kind: 'chapter', chapterId: chapter.id } as const

    await admin.admin.firstSteps.create({ scope: everyone, ...task('a') })
    await admin.admin.firstSteps.create({ scope: everyone, ...task('b') })
    await admin.admin.firstSteps.create({ scope: ghana, ...task('c') })
    await admin.admin.firstSteps.create({
      scope: mine,
      title: '  Meet us  ',
      body: '  Monthly  ',
      url: 'https://example.org/meet',
    })

    expect(await titles(admin, everyone)).toEqual(['a', 'b'])
    expect(await titles(admin, ghana)).toEqual(['c'])
    expect(await admin.admin.firstSteps.list({ scope: mine })).toMatchObject([
      {
        title: 'Meet us',
        body: 'Monthly',
        url: 'https://example.org/meet',
        enabled: true,
        onlyNewVolunteers: false,
      },
    ])
    expect(await admin.admin.firstSteps.scopes()).toEqual(
      expect.arrayContaining([
        { scope: everyone, count: 2 },
        { scope: ghana, count: 1 },
        { scope: mine, count: 1 },
      ]),
    )
  })

  it('edits, switches off, reorders and removes a task', async () => {
    const admin = clientAs(await createAdmin())
    const scope = { kind: 'country', country: 'Kenya' } as const
    const ids: number[] = []
    for (const t of ['one', 'two', 'three']) {
      ids.push((await admin.admin.firstSteps.create({ scope, ...task(t) })).id)
    }

    await admin.admin.firstSteps.update({
      id: ids[0],
      title: 'first',
      body: 'Some text',
      url: 'https://example.org/first',
      onlyNewVolunteers: true,
      enabled: false,
    })
    expect((await admin.admin.firstSteps.list({ scope }))[0]).toMatchObject({
      title: 'first',
      body: 'Some text',
      enabled: false,
      onlyNewVolunteers: true,
    })

    // An edit that leaves the setting out keeps it.
    await admin.admin.firstSteps.update({ id: ids[0], ...task('first'), enabled: false })
    expect((await admin.admin.firstSteps.list({ scope }))[0]).toMatchObject({
      onlyNewVolunteers: true,
    })

    await admin.admin.firstSteps.move({ id: ids[2], direction: 'up' })
    expect(await titles(admin, scope)).toEqual(['first', 'three', 'two'])
    await admin.admin.firstSteps.move({ id: ids[0], direction: 'down' })
    expect(await titles(admin, scope)).toEqual(['three', 'first', 'two'])
    // Already at an end, so nothing moves.
    await admin.admin.firstSteps.move({ id: ids[2], direction: 'up' })
    await admin.admin.firstSteps.move({ id: ids[1], direction: 'down' })
    expect(await titles(admin, scope)).toEqual(['three', 'first', 'two'])

    await admin.admin.firstSteps.remove({ id: ids[0] })
    expect(await titles(admin, scope)).toEqual(['three', 'two'])
    // A new task goes to the end.
    await admin.admin.firstSteps.create({ scope, ...task('four') })
    expect(await titles(admin, scope)).toEqual(['three', 'two', 'four'])
  })

  it("lets a chapter's lead and deputies edit their own chapter's tasks only", async () => {
    const chapter = await createChapter()
    const other = await createChapter()
    const lead = clientAs(await createChapterLead(chapter))
    const deputy = clientAs(await createChapterDeputy(chapter))
    const mine = { kind: 'chapter', chapterId: chapter.id } as const
    const theirs = { kind: 'chapter', chapterId: other.id } as const

    const { id } = await lead.admin.firstSteps.create({ scope: mine, ...task('ours') })
    await deputy.admin.firstSteps.update({ id, ...task('ours, edited'), enabled: true })
    expect(await titles(deputy, mine)).toEqual(['ours, edited'])

    const admin = clientAs(await createAdmin())
    const elsewhere = await admin.admin.firstSteps.create({ scope: theirs, ...task('theirs') })
    const global = await admin.admin.firstSteps.create({
      scope: { kind: 'everyone' },
      ...task('global'),
    })

    for (const scope of [
      theirs,
      { kind: 'everyone' } as const,
      { kind: 'country', country: chapter.country } as const,
    ]) {
      await expect(lead.admin.firstSteps.list({ scope })).rejects.toMatchObject(notFound)
      await expect(lead.admin.firstSteps.create({ scope, ...task('x') })).rejects.toMatchObject(
        notFound,
      )
    }
    for (const t of [elsewhere, global]) {
      await expect(
        lead.admin.firstSteps.update({ id: t.id, ...task('x'), enabled: true }),
      ).rejects.toMatchObject(notFound)
      await expect(lead.admin.firstSteps.move({ id: t.id, direction: 'up' })).rejects.toMatchObject(
        notFound,
      )
      await expect(lead.admin.firstSteps.remove({ id: t.id })).rejects.toMatchObject(notFound)
    }
    await expect(lead.admin.firstSteps.scopes()).rejects.toMatchObject(forbidden)
  })

  it('refuses members, missing scopes, missing tasks and bad fields', async () => {
    const chapter = await createChapter()
    const member = clientAs(await createMember(chapter))
    await expect(
      member.admin.firstSteps.list({ scope: { kind: 'chapter', chapterId: chapter.id } }),
    ).rejects.toMatchObject(forbidden)

    const admin = clientAs(await createAdmin())
    for (const scope of [
      { kind: 'country', country: 'Atlantis' } as const,
      { kind: 'chapter', chapterId: 999_999 } as const,
    ]) {
      await expect(admin.admin.firstSteps.create({ scope, ...task('x') })).rejects.toMatchObject(
        notFound,
      )
    }
    await expect(admin.admin.firstSteps.remove({ id: 999_999 })).rejects.toMatchObject(notFound)

    const everyone = { kind: 'everyone' } as const
    for (const fields of [
      { title: ' ', body: '', url: 'https://example.org' },
      { title: 'x', body: '', url: '' },
      { title: 'x', body: '', url: 'javascript:alert(1)' },
      { title: 'x'.repeat(121), body: '', url: 'https://example.org' },
    ]) {
      await expect(
        admin.admin.firstSteps.create({ scope: everyone, ...fields }),
      ).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    }
    expect(await prisma.firstStep.count({ where: { title: 'x' } })).toBe(0)
  })
})
