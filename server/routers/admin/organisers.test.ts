import { isProcedure, type AnyRouter } from '@orpc/server'
import { beforeAll, describe, expect, it } from 'vitest'
import type { Volunteer } from '@/generated/prisma/client'
import { loadAccess } from '@/lib/chapter-access-server'
import { prisma } from '@/lib/prisma'
import { withoutAdminRights } from '@/lib/view-as'
import { appRouter } from '@/server/router'
import { outcome } from '@/test/access-matrix'
import {
  chapterFor,
  createAdmin,
  createChapterLead,
  createMember,
  createOpportunity,
  createOrganiser,
  createVolunteer,
  TEST_PASSWORD,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'

const forbidden = { code: 'FORBIDDEN' }
const notFound = { code: 'NOT_FOUND' }

let ireland: Awaited<ReturnType<typeof chapterFor>>
let admin: Volunteer
let organiser: Volunteer
let member: Volunteer

beforeAll(async () => {
  ireland = await chapterFor('Ireland')
  admin = await createAdmin()
  organiser = await createOrganiser(ireland)
  member = await createMember(ireland)
})

const newOpportunity = {
  title: 'Made-up consultation',
  summary: 'A made-up consultation.',
  type: 'CONSULTATION',
  importance: 'HIGH',
  level: 'COUNTRY',
} as const

/** The path of every procedure in the router. */
function paths(router: AnyRouter, at: string[] = []): string[][] {
  return Object.entries(router as Record<string, AnyRouter>).flatMap(([key, value]) =>
    isProcedure(value) ? [[...at, key]] : paths(value, [...at, key]),
  )
}

/** What each admin procedure answers `volunteer` given nothing: a gate speaks before its input. */
async function adminOutcomes(volunteer: Volunteer) {
  const client = clientAs(volunteer)
  const answers: Record<string, string> = {}
  for (const path of paths(appRouter.admin)) {
    const call = path.reduce<unknown>(
      (at, key) => (at as Record<string, unknown>)[key],
      client.admin,
    ) as (input: unknown) => Promise<unknown>
    answers[path.join('.')] = await outcome(() => call({}))
  }
  return answers
}

describe('what an organiser may do', () => {
  it('runs Opportunities before chapters have them, and answers for PauseAI Global', async () => {
    const c = clientAs(organiser)
    const { id } = await c.admin.opportunities.create({ ...newOpportunity, countries: ['France'] })
    await c.admin.opportunities.update({ id, title: 'Renamed' })
    const moment = await createOpportunity({ type: 'MEDIA', level: 'GLOBAL', allChapters: false })
    const suggestion = await createOpportunity({ confirmedAt: null })
    const listed = (await c.opportunities.list({})).map((o) => o.id)
    expect(listed).toEqual(expect.arrayContaining([id, moment.id, suggestion.id]))
    await c.opportunities.answer({
      opportunityId: id,
      chapterId: null,
      basedOn: null,
      status: 'DOING',
    })
    expect((await c.opportunities.getById({ id })).responses).toMatchObject([
      { chapterName: 'PauseAI Global', status: 'DOING' },
    ])
  })

  it('does not answer for a chapter, their own included, unless they run it', async () => {
    const { id } = await createOpportunity()
    const answer = { opportunityId: id, basedOn: null, status: 'DOING' } as const
    await expect(
      clientAs(organiser).opportunities.answer({ ...answer, chapterId: ireland.id }),
    ).rejects.toMatchObject(forbidden)
    const lead = await createChapterLead(ireland)
    await prisma.globalRole.create({ data: { volunteerId: lead.id, role: 'COMMUNITY_ORGANISER' } })
    await clientAs(lead).opportunities.answer({ ...answer, chapterId: ireland.id })
    await clientAs(lead).opportunities.answer({ ...answer, chapterId: null })
  })
})

describe('what an organiser may not do', () => {
  it('is refused every admin procedure a member is, but for Opportunities and tokens for them', async () => {
    const [asOrganiser, asMember] = [await adminOutcomes(organiser), await adminOutcomes(member)]
    expect(Object.keys(asMember).length).toBeGreaterThan(80)
    const differs = Object.keys(asMember).filter((path) => asOrganiser[path] !== asMember[path])
    expect(differs.sort()).toEqual([
      'apiTokens.create',
      'apiTokens.list',
      'apiTokens.revoke',
      'opportunities.confirm',
      'opportunities.create',
      'opportunities.deleteSuggestion',
      'opportunities.previewImport',
      'opportunities.recordAnswer',
      'opportunities.runImport',
      'opportunities.save',
      'opportunities.update',
    ])
    for (const path of differs) expect(asMember[path]).toBe('FORBIDDEN')
  })

  it('sees no more of other people than a member does', async () => {
    const hidden = await createVolunteer({ consentMakeProfileVisibleInDirectory: false })
    const applicant = await createVolunteer({ approvalStatus: 'pending' })
    const see = (as: Volunteer) =>
      Promise.all(
        [hidden, applicant].map(({ id }) => outcome(() => clientAs(as).volunteers.getById({ id }))),
      )
    expect(await see(organiser)).toEqual(await see(member))
    const directory = async (as: Volunteer) =>
      (await clientAs(as).volunteers.list({})).volunteers.map((v) => v.id)
    const [organisersView, membersView] = [await directory(organiser), await directory(member)]
    expect(organisersView).not.toContain(hidden.id)
    expect(organisersView.length).toBe(membersView.length)
  })

  it('has nothing extra while their email is unconfirmed or their approval is gone', async () => {
    const person = await createOrganiser(ireland)
    const uses = () => outcome(() => clientAs(person).opportunities.list({}))
    const adds = () =>
      outcome(() =>
        clientAs(person).admin.opportunities.create({ ...newOpportunity, countries: ['France'] }),
      )
    expect([await uses(), await adds()]).toEqual(['ok', 'ok'])
    await clientAs(person).auth.changeEmail({
      newEmail: 'mistyped@example.com',
      password: TEST_PASSWORD,
    })
    expect([await uses(), await adds()]).toEqual(['FORBIDDEN', 'FORBIDDEN'])
    const set = (data: object) => prisma.volunteer.update({ where: { id: person.id }, data })
    await set({ emailConfirmed: true })
    expect([await uses(), await adds()]).toEqual(['ok', 'ok'])
    await set({ approvalStatus: 'pending' })
    expect([await uses(), await adds()]).toEqual(['FORBIDDEN', 'FORBIDDEN'])
  })

  it('has nothing extra while viewing the site as a volunteer', async () => {
    const as = clientAs(withoutAdminRights(organiser), { viewingAsVolunteer: true })
    await expect(as.opportunities.list({})).rejects.toMatchObject(forbidden)
  })
})

describe('appointing organisers', () => {
  it('is a global admin’s alone, recorded, and undone at once by removing', async () => {
    const person = await createMember(ireland, { name: 'Olive Organiser' })
    const c = clientAs(admin)
    const appoint = () => c.admin.organisers.appoint({ volunteerId: person.id })
    expect(await appoint()).toEqual({ message: 'Olive Organiser is a Global community organiser' })
    await appoint()
    expect((await c.admin.organisers.list()).filter((o) => o.volunteerId === person.id)).toEqual([
      expect.objectContaining({ name: 'Olive Organiser', appointedByName: admin.name }),
    ])
    await clientAs(person).opportunities.list({})

    await c.admin.organisers.remove({ volunteerId: person.id })
    await expect(clientAs(person).opportunities.list({})).rejects.toMatchObject(forbidden)
    await expect(c.admin.organisers.remove({ volunteerId: person.id })).rejects.toMatchObject(
      notFound,
    )
    const events = await prisma.chapterAuditEvent.findMany({
      where: { targetVolunteerId: person.id },
      orderBy: { id: 'asc' },
    })
    expect(events.map((e) => [e.action, e.actorId])).toEqual([
      ['GLOBAL_ROLE_APPOINTED', admin.id],
      ['GLOBAL_ROLE_REMOVED', admin.id],
    ])
  })

  it('takes their API tokens with it, so none works again if they are reappointed', async () => {
    const person = await createOrganiser(ireland)
    const make = (as: Volunteer) =>
      clientAs(as).admin.apiTokens.create({
        name: 'Scan',
        scopes: ['opportunities:read'],
        expiresInDays: null,
      })
    await make(person)
    await clientAs(admin).admin.organisers.remove({ volunteerId: person.id })
    expect(await prisma.apiToken.count({ where: { volunteerId: person.id } })).toBe(0)

    // A global admin's own tokens rest on more than this role.
    const both = await createAdmin()
    await clientAs(admin).admin.organisers.appoint({ volunteerId: both.id })
    await make(both)
    await clientAs(admin).admin.organisers.remove({ volunteerId: both.id })
    expect(await prisma.apiToken.count({ where: { volunteerId: both.id } })).toBe(1)
  })

  it('takes only an approved, confirmed volunteer', async () => {
    for (const overrides of [
      { approvalStatus: 'pending' as const },
      { emailConfirmed: false },
      { suspendedAt: new Date() },
      { deletedAt: new Date() },
    ]) {
      const { id: volunteerId } = await createVolunteer(overrides)
      await expect(clientAs(admin).admin.organisers.appoint({ volunteerId })).rejects.toMatchObject(
        notFound,
      )
    }
  })

  it('must be ended before the person is suspended, and ends with their account', async () => {
    const person = await createOrganiser(ireland, { name: 'Sam Going' })
    await expect(
      clientAs(admin).admin.volunteers.setSuspended({
        volunteerId: person.id,
        suspended: true,
        reason: 'A made-up reason',
      }),
    ).rejects.toMatchObject({
      message:
        'Sam Going is a Global community organiser. Take the role away before suspending them.',
    })
    await clientAs(person).auth.deleteAccount({ password: TEST_PASSWORD })
    expect(await prisma.globalRole.count({ where: { volunteerId: person.id } })).toBe(0)
    expect((await loadAccess(person)).organiser).toBe(false)
  })
})
