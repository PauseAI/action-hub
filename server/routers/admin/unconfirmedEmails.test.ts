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
})
