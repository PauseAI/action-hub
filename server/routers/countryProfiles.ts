import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { AccessPoint } from '@/generated/prisma/enums'
import type { ChapterAccess } from '@/lib/chapter-access'
import { countryCodes } from '@/lib/opportunities-server'
import { canManageOpportunities } from '@/lib/permissions'
import { prisma } from '@/lib/prisma'
import { opportunityManagerProcedure, opportunityProcedure } from '../procedures'

const text = z
  .string()
  .trim()
  .max(2000)
  .nullable()
  .transform((v) => v || null)

const ProfileSchema = z.object({
  /** A code or name from the Country table. */
  country: z.string(),
  /** The `updatedAt` of the version being changed; null to add one. */
  basedOn: z.date().nullable(),
  searchLanguages: text,
  skip: text,
  accessPoints: z.array(z.enum(AccessPoint)).transform((points) => [...new Set(points)].sort()),
  targets: text,
  priorities: text,
})

const codeOf = async (country: string) => (await countryCodes(prisma, [country]))[0]

/** The profiles the caller may see and change: all of them, or the one of the country they run. */
function within({
  volunteer,
  access,
}: {
  volunteer: { id: number }
  access: ChapterAccess
}): Prisma.CountryProfileWhereInput {
  if (canManageOpportunities({ id: volunteer.id, access })) return {}
  // No chapter has this id, so someone who runs none matches nothing.
  return { country: { chapter: { id: access.chapterId ?? -1 } } }
}

/** What to look for in each tracked country, for people and scans. */
export const countryProfilesRouter = {
  /** Those the caller may see, by name. */
  list: opportunityProcedure.handler(async ({ context }) => {
    const profiles = await prisma.countryProfile.findMany({
      where: within(context),
      include: { country: { select: { name: true, region: true } } },
      orderBy: { country: { name: 'asc' } },
    })
    return profiles.map(({ country, countryCode, createdAt: _, ...p }) => ({
      code: countryCode,
      ...country,
      ...p,
    }))
  }),

  /** Changes a profile, or adds one, which only whoever runs Opportunities may do. */
  save: opportunityProcedure.input(ProfileSchema).handler(async ({ input, context }) => {
    const { country, basedOn, ...fields } = input
    const countryCode = await codeOf(country)
    const clash = new ORPCError('CONFLICT', {
      message: 'Someone else has just changed this. Copy what you wrote, then reload the page.',
    })
    if (basedOn === null) {
      if (!canManageOpportunities({ id: context.volunteer.id, access: context.access })) {
        throw new ORPCError('FORBIDDEN')
      }
      const { count } = await prisma.countryProfile.createMany({
        data: { countryCode, ...fields },
        skipDuplicates: true,
      })
      if (!count) throw clash
    } else {
      if (!(await prisma.countryProfile.count({ where: { countryCode } }))) {
        throw new ORPCError('NOT_FOUND', {
          message: 'This country has been removed. Copy what you wrote, then reload the page.',
        })
      }
      const mine = { AND: [{ countryCode }, within(context)] }
      if (!(await prisma.countryProfile.count({ where: mine }))) throw new ORPCError('FORBIDDEN')
      const { count } = await prisma.countryProfile.updateMany({
        where: { ...mine, updatedAt: basedOn },
        data: fields,
      })
      if (!count) throw clash
    }
    return { message: 'Saved' }
  }),

  /** Stops tracking a country. */
  remove: opportunityManagerProcedure
    .input(z.object({ country: z.string() }))
    .handler(async ({ input }) => {
      const { count } = await prisma.countryProfile.deleteMany({
        where: { countryCode: await codeOf(input.country) },
      })
      if (!count) throw new ORPCError('NOT_FOUND', { message: 'Country not found' })
      return { message: 'Removed' }
    }),
}
