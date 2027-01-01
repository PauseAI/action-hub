import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  OPPORTUNITIES_OPEN_TO_CHAPTERS,
  setOpportunitiesOpenToChapters,
} from '@/lib/opportunities-launch'
import { prisma } from '@/lib/prisma'
import {
  chapterFor,
  createAdmin,
  createChapterDeputy,
  createChapterLead,
  createCoordinator,
  createMember,
  createOrganiser,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'

const forbidden = { code: 'FORBIDDEN' }
const blank = {
  searchLanguages: null,
  skip: null,
  accessPoints: [],
  targets: null,
  priorities: null,
}
const irish = {
  ...blank,
  country: 'Ireland',
  basedOn: null,
  searchLanguages: 'English, Irish',
  accessPoints: ['PARLIAMENT' as const, 'EU' as const],
  targets: 'The digital ministry',
}

beforeEach(async () => {
  setOpportunitiesOpenToChapters(true)
  await prisma.countryProfile.deleteMany()
})
afterEach(() => setOpportunitiesOpenToChapters(OPPORTUNITIES_OPEN_TO_CHAPTERS))

describe('country profiles', () => {
  it('are added, changed and removed by whoever runs Opportunities', async () => {
    await chapterFor('Ireland')
    for (const person of [await createAdmin(), await createOrganiser()]) {
      const profiles = clientAs(person).countryProfiles
      await profiles.save(irish)
      // A country with no chapter can have one.
      await profiles.save({ ...blank, country: 'Peru', basedOn: null })
      const [first, second] = await profiles.list()
      expect(first).toMatchObject({
        name: 'Ireland',
        searchLanguages: 'English, Irish',
        accessPoints: ['EU', 'PARLIAMENT'],
        targets: 'The digital ministry',
        priorities: null,
      })
      expect(second.name).toBe('Peru')
      await profiles.save({ ...irish, country: first.code, basedOn: first.updatedAt, targets: ' ' })
      expect((await profiles.list())[0].targets).toBeNull()
      await profiles.remove({ country: first.code })
      await profiles.remove({ country: second.code })
      await expect(profiles.remove({ country: first.code })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      })
      expect(await profiles.list()).toEqual([])
      await expect(profiles.save({ ...irish, basedOn: first.updatedAt })).rejects.toMatchObject({
        code: 'NOT_FOUND',
      })
    }
  })

  it("are refused when someone else's change came first", async () => {
    const profiles = clientAs(await createAdmin()).countryProfiles
    await profiles.save(irish)
    const [{ code: country, updatedAt }] = await profiles.list()
    await expect(profiles.save(irish)).rejects.toMatchObject({ code: 'CONFLICT' })
    await prisma.countryProfile.update({
      where: { countryCode: country },
      data: { skip: 'Council meetings', updatedAt: new Date(Date.now() + 1000) },
    })
    await expect(profiles.save({ ...irish, basedOn: updatedAt })).rejects.toMatchObject({
      code: 'CONFLICT',
    })
    expect((await profiles.list())[0].skip).toBe('Council meetings')
    await expect(profiles.save({ ...irish, country: 'Atlantis' })).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    })
  })

  it("let a chapter's lead and deputies change their own country's, and see no other", async () => {
    const ireland = await chapterFor('Ireland')
    const admin = clientAs(await createAdmin()).countryProfiles
    const staff = [await createChapterLead(ireland), await createChapterDeputy(ireland)]
    for (const person of staff) {
      // Which countries are tracked is not theirs to say.
      await expect(clientAs(person).countryProfiles.save(irish)).rejects.toMatchObject(forbidden)
    }
    await admin.save(irish)
    await admin.save({ ...blank, country: 'France', basedOn: null })
    for (const person of staff) {
      const mine = clientAs(person).countryProfiles
      const [profile, ...others] = await mine.list()
      expect([profile.name, others]).toEqual(['Ireland', []])
      await mine.save({ ...irish, basedOn: profile.updatedAt, priorities: 'The draft bill' })
      await expect(
        mine.save({ ...blank, country: 'France', basedOn: new Date() }),
      ).rejects.toMatchObject(forbidden)
      await expect(mine.remove({ country: 'Ireland' })).rejects.toMatchObject(forbidden)
    }
    expect((await admin.list()).find((p) => p.name === 'Ireland')?.priorities).toBe(
      'The draft bill',
    )
  })

  it('are for nobody else, and not for chapters before they have Opportunities', async () => {
    const ireland = await chapterFor('Ireland')
    for (const person of [await createMember(ireland), await createCoordinator()]) {
      await expect(clientAs(person).countryProfiles.list()).rejects.toMatchObject(forbidden)
      await expect(clientAs(person).countryProfiles.save(irish)).rejects.toMatchObject(forbidden)
    }
    setOpportunitiesOpenToChapters(false)
    const lead = await createChapterLead(await chapterFor('Spain'))
    await expect(clientAs(lead).countryProfiles.list()).rejects.toMatchObject(forbidden)
  })
})
