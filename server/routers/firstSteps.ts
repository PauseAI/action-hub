import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import { FirstStepOutcome } from '@/generated/prisma/enums'
import type { HomeFirstStep } from '@/lib/first-steps'
import { authedProcedure } from '../procedures'

/** The enabled steps for everyone, for `volunteer`'s country and for their chapter, in that order. */
function stepsFor(volunteer: { country: string | null; nationalChapterId: number | null }) {
  return prisma.firstStep.findMany({
    where: {
      enabled: true,
      OR: [
        { country: null, nationalChapterId: null },
        ...(volunteer.country ? [{ country: volunteer.country }] : []),
        ...(volunteer.nationalChapterId
          ? [{ nationalChapterId: volunteer.nationalChapterId }]
          : []),
      ],
    },
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
  })
}

const rank = (step: { country: string | null; nationalChapterId: number | null }) =>
  step.nationalChapterId !== null ? 2 : step.country !== null ? 1 : 0

export const firstStepsRouter = {
  /** Their card on Home: empty once every step is ticked off or dismissed. */
  mine: authedProcedure.handler(async ({ context }): Promise<HomeFirstStep[]> => {
    const me = context.volunteer
    const steps = (await stepsFor(me)).sort((a, b) => rank(a) - rank(b))
    const settled = new Map(
      (
        await prisma.firstStepSettled.findMany({
          where: { volunteerId: me.id, firstStepId: { in: steps.map((s) => s.id) } },
        })
      ).map((s) => [s.firstStepId, s.outcome]),
    )
    const shown = steps.filter((s) => settled.get(s.id) !== FirstStepOutcome.DISMISSED)
    if (shown.every((s) => settled.has(s.id))) return []
    return shown.map((s) => ({
      kind: 'link',
      id: s.id,
      title: s.title,
      body: s.body,
      url: s.url,
      done: settled.has(s.id),
    }))
  }),

  settle: authedProcedure
    .input(z.object({ id: z.number().int(), outcome: z.enum(['DONE', 'DISMISSED']) }))
    .handler(async ({ input, context }) => {
      const me = context.volunteer
      if (!(await stepsFor(me)).some((s) => s.id === input.id)) {
        throw new ORPCError('NOT_FOUND', { message: 'That step is no longer on your list' })
      }
      await prisma.firstStepSettled.upsert({
        where: { firstStepId_volunteerId: { firstStepId: input.id, volunteerId: me.id } },
        create: { firstStepId: input.id, volunteerId: me.id, outcome: input.outcome },
        update: { outcome: input.outcome },
      })
      return { ok: true }
    }),
}
