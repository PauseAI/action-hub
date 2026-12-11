import { describe, it, expect } from 'vitest'
import { chapterFor, createAdmin, createChapterLead, createVolunteer } from '@/test/factories'
import { clientAs } from '@/test/rpc'

describe('admin.unconfirmedEmails.list', () => {
  it('is for global admins alone', async () => {
    const uk = await chapterFor('UK')
    await expect(
      clientAs(await createChapterLead(uk)).admin.unconfirmedEmails.list(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    await expect(
      clientAs(await createVolunteer()).admin.unconfirmedEmails.list(),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' })
    const unconfirmed = await createVolunteer({ emailConfirmed: false })
    const report = await clientAs(await createAdmin()).admin.unconfirmedEmails.list()
    expect(report.people.map((p) => p.id)).toContain(unconfirmed.id)
  })

  it('returns the slice asked for, and refuses a page size or offset out of bounds', async () => {
    const client = clientAs(await createAdmin())
    for (let n = 0; n < 3; n++) await createVolunteer({ emailConfirmed: false })
    const all = await client.admin.unconfirmedEmails.list({ limit: 100, offset: 0 })
    const slice = await client.admin.unconfirmedEmails.list({ limit: 2, offset: 1 })
    expect(slice.total).toBe(all.total)
    expect(slice.people.map((p) => p.id)).toEqual(all.people.slice(1, 3).map((p) => p.id))
    for (const input of [
      { limit: 0 },
      { limit: 101 },
      { offset: -1 },
      { offset: 1_000_001 },
      { limit: 1.5 },
    ]) {
      await expect(client.admin.unconfirmedEmails.list(input)).rejects.toMatchObject({
        code: 'BAD_REQUEST',
      })
    }
  })
})
