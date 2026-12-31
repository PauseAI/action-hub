import { expect, it } from 'vitest'
import { prisma } from './prisma'

it('places every country in a region', async () => {
  expect(await prisma.country.findMany({ where: { region: null } })).toEqual([])
  const region = async (code: string) =>
    (await prisma.country.findUniqueOrThrow({ where: { code } })).region
  expect(await region('UK')).toBe('EUROPE')
  expect(await region("Côte d'Ivoire")).toBe('AFRICA')
  expect(await region('US')).toBe('AMERICAS')
  expect(await region('China')).toBe('ASIA')
  expect(await region('New Zealand')).toBe('PACIFIC')
  expect(await region('Israel')).toBe('MIDDLE_EAST')
})
