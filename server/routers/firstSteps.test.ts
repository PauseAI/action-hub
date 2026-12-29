import { beforeEach, describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapter,
  createMember,
  createSkill,
  createVolunteer,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'
import { PROFILE_STEPS } from '@/lib/first-steps'

/** A member with the built-in profile steps dismissed, so only the admins' steps show. */
const memberOf = (
  chapter: Parameters<typeof createMember>[0],
  data: Parameters<typeof createMember>[1] = {},
) => createMember(chapter, { dismissedProfileSteps: PROFILE_STEPS.map((p) => p.step), ...data })

let position = 0
const step = (title: string, scope: { country?: string; nationalChapterId?: number } = {}) =>
  prisma.firstStep.create({
    data: { title, url: `https://example.org/${position}`, position: position++, ...scope },
  })

beforeEach(() => prisma.firstStep.deleteMany())

describe('firstSteps', () => {
  it("lists everyone's steps, then their country's, then their chapter's, and no one else's", async () => {
    const chapter = await createChapter()
    const other = await createChapter()
    const me = await memberOf(chapter, { country: 'Kenya' })
    // Made in reverse, so the order shown is by scope before position.
    await step('Chapter', { nationalChapterId: chapter.id })
    await step('Country', { country: 'Kenya' })
    await step('Everyone')
    await step('Other chapter', { nationalChapterId: other.id })
    await step('Other country', { country: 'Ghana' })
    await prisma.firstStep.update({
      where: { id: (await step('Switched off')).id },
      data: { enabled: false },
    })

    expect((await clientAs(me).firstSteps.mine()).map((s) => s.title)).toEqual([
      'Everyone',
      'Country',
      'Chapter',
    ])
    // A rejected applicant sees none.
    const rejected = await createMember(chapter, { approvalStatus: 'rejected' })
    expect(await clientAs(rejected).firstSteps.mine()).toEqual([])
    // Someone in the holding pool with no country sees only everyone's.
    const pool = await createVolunteer({
      country: null,
      nationalChapterId: null,
      dismissedProfileSteps: PROFILE_STEPS.map((p) => p.step),
    })
    expect((await clientAs(pool).firstSteps.mine()).map((s) => s.title)).toEqual(['Everyone'])
  })

  it('ticks off and dismisses steps, and empties the card once all are settled', async () => {
    const chapter = await createChapter()
    const me = clientAs(await memberOf(chapter))
    const a = await step('Read this', { nationalChapterId: chapter.id })
    const b = await step('Watch that', { nationalChapterId: chapter.id })
    const c = await step('Join us', { nationalChapterId: chapter.id })

    await me.firstSteps.settle({ id: a.id, outcome: 'DONE' })
    await me.firstSteps.settle({ id: b.id, outcome: 'DISMISSED' })
    // A done step stays on the card, ticked; a dismissed one leaves it.
    expect(await me.firstSteps.mine()).toEqual([
      { kind: 'link', id: a.id, title: 'Read this', body: null, url: a.url, done: true },
      { kind: 'link', id: c.id, title: 'Join us', body: null, url: c.url, done: false },
    ])
    await me.firstSteps.settle({ id: c.id, outcome: 'DONE' })
    expect(await me.firstSteps.mine()).toEqual([])

    // A step added later brings the card back.
    await step('Something new', { nationalChapterId: chapter.id })
    expect((await me.firstSteps.mine()).map((s) => [s.title, s.done])).toEqual([
      ['Read this', true],
      ['Join us', true],
      ['Something new', false],
    ])
    // Settling again changes the outcome.
    await me.firstSteps.settle({ id: a.id, outcome: 'DISMISSED' })
    expect((await me.firstSteps.mine()).map((s) => s.title)).toEqual(['Join us', 'Something new'])
  })

  it('shows a step for new volunteers only to people who signed up after it was made', async () => {
    const chapter = await createChapter()
    const veteran = await createMember(chapter, { createdAt: new Date('2026-01-01') })
    const noDate = await createMember(chapter, { createdAt: null })
    const forNew = await prisma.firstStep.create({
      data: {
        title: 'For newcomers',
        url: 'https://example.org/new',
        position: 0,
        nationalChapterId: chapter.id,
        onlyNewVolunteers: true,
        createdAt: new Date('2026-06-01'),
      },
    })
    await step('For all', { nationalChapterId: chapter.id })
    const newcomer = await createMember(chapter)

    const links = async (v: typeof veteran) =>
      (await clientAs(v).firstSteps.mine()).filter((s) => s.kind === 'link')
    const titles = async (v: typeof veteran) => (await links(v)).map((s) => s.title)
    expect(await titles(newcomer)).toEqual(['For newcomers', 'For all'])
    expect(await titles(veteran)).toEqual(['For all'])
    expect(await titles(noDate)).toEqual(['For all'])
    await expect(
      clientAs(veteran).firstSteps.settle({ id: forNew.id, outcome: 'DONE' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await clientAs(newcomer).firstSteps.settle({ id: forNew.id, outcome: 'DONE' })

    // Editing a step keeps who it is for.
    await clientAs(await createAdmin()).admin.firstSteps.update({
      id: forNew.id,
      title: 'For newcomers, edited',
      body: '',
      url: 'https://example.org/new',
      onlyNewVolunteers: true,
      enabled: true,
    })
    expect(await titles(veteran)).toEqual(['For all'])
    expect(await links(newcomer)).toMatchObject([
      { title: 'For newcomers, edited', done: true },
      { title: 'For all', done: false },
    ])
  })

  it('puts the profile steps first, ticks each once the profile holds it, and dismisses them', async () => {
    const chapter = await createChapter()
    const vol = await createMember(chapter, { bio: null, applicationMessage: null })
    const me = clientAs(vol)
    const link = await step('Join us', { nationalChapterId: chapter.id })
    expect((await me.firstSteps.mine()).map((s) => [s.kind, s.title, s.done])).toEqual([
      ['profile', 'Add your skills', false],
      ['profile', 'Write a few lines about yourself', false],
      ['profile', 'Add a profile picture', false],
      ['link', 'Join us', false],
    ])

    const skill = await createSkill()
    await prisma.volunteerSkill.create({ data: { volunteerId: vol.id, skillId: skill.id } })
    // A bio of nothing but spaces is not one.
    await prisma.volunteer.update({ where: { id: vol.id }, data: { bio: '   ' } })
    expect((await me.firstSteps.mine()).map((s) => s.done)).toEqual([true, false, false, false])

    // The bio step offers the application as a start only to someone who wrote one.
    const bioBody = async () => (await me.firstSteps.mine())[1].body
    expect(await bioBody()).toBe('Other volunteers read it in the directory.')
    await prisma.volunteer.update({
      where: { id: vol.id },
      data: { applicationMessage: 'I would like to help organise events.' },
    })
    expect(await bioBody()).toBe(
      'Other volunteers read it in the directory. You can start from your application.',
    )

    await prisma.volunteer.update({ where: { id: vol.id }, data: { bio: 'Long enough to count.' } })
    await prisma.profilePicture.create({
      data: { volunteerId: vol.id, publicId: `pic-${vol.id}`, data: Buffer.from('x') },
    })
    // A complete profile takes its ticked steps off the card, leaving the admins' steps.
    expect((await me.firstSteps.mine()).map((s) => s.title)).toEqual(['Join us'])
    await me.firstSteps.settle({ id: link.id, outcome: 'DONE' })
    expect(await me.firstSteps.mine()).toEqual([])

    // A dismissed profile step stays off the card, however often it is dismissed.
    await prisma.volunteerSkill.deleteMany({ where: { volunteerId: vol.id } })
    expect((await me.firstSteps.mine())[0]).toEqual({
      kind: 'profile',
      step: 'SKILLS',
      title: 'Add your skills',
      body: 'Projects that need them are suggested to you first.',
      url: '/settings',
      done: false,
    })
    await Promise.all([
      me.firstSteps.dismissProfileStep({ step: 'SKILLS' }),
      me.firstSteps.dismissProfileStep({ step: 'SKILLS' }),
    ])
    expect(await me.firstSteps.mine()).toEqual([])
    expect(
      (await prisma.volunteer.findUniqueOrThrow({ where: { id: vol.id } })).dismissedProfileSteps,
    ).toEqual(['SKILLS'])
  })

  it("refuses a step that is not on the person's list", async () => {
    const chapter = await createChapter()
    const me = clientAs(await memberOf(chapter))
    const theirs = await step('Elsewhere', { country: 'Ghana' })
    const off = await step('Off', { nationalChapterId: chapter.id })
    await prisma.firstStep.update({ where: { id: off.id }, data: { enabled: false } })
    for (const id of [theirs.id, off.id, 999_999]) {
      await expect(me.firstSteps.settle({ id, outcome: 'DONE' })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      })
    }
    expect(await prisma.firstStepSettled.count()).toBe(0)
  })
})

describe('the PauseAI UK first steps migration', () => {
  const dir = join(process.cwd(), 'prisma', 'migrations')
  const sql = readFileSync(
    join(
      dir,
      readdirSync(dir).find((d) => d.endsWith('_first_steps_pauseai_uk'))!,
      'migration.sql',
    ),
    'utf8',
  )

  it("gives the UK chapter's members the Luma calendar and the letter to the Prime Minister", async () => {
    const uk = await chapterFor('UK')
    await prisma.$executeRawUnsafe(sql)
    const me = clientAs(await memberOf(uk))
    expect(await me.firstSteps.mine()).toMatchObject([
      {
        title: 'Find your local group in the PauseAI UK Luma calendar and attend an event',
        url: 'https://luma.com/pauseai.uk',
        done: false,
      },
      {
        title: 'Use the campaign tool to write to the Prime Minister',
        url: 'https://pauseai.uk/campaigns/regulate-letter-pm',
        done: false,
      },
    ])
    expect(await prisma.firstStep.count()).toBe(2)
    // Run again, it adds nothing the chapter already has.
    await prisma.$executeRawUnsafe(sql)
    expect(await prisma.firstStep.count()).toBe(2)
  })

  it('adds nothing where there is no such chapter', async () => {
    await prisma.$executeRawUnsafe(sql.replace("country = 'UK'", "country = 'Atlantis'"))
    expect(await prisma.firstStep.count()).toBe(0)
  })
})
