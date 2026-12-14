import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import { ApprovalStatus, FirstStepOutcome } from '@/generated/prisma/enums'
import type { HomeFirstStep } from '@/lib/first-steps'
import { authedProcedure } from '../procedures'

/**
 * The enabled steps for everyone, for `volunteer`'s country and for their chapter, leaving out
 * those for new volunteers only that were made before they signed up.
 */
function stepsFor(volunteer: {
  country: string | null
  nationalChapterId: number | null
  createdAt: Date | null
}) {
  return prisma.firstStep.findMany({
    where: {
      enabled: true,
      AND: [
        {
          OR: [
            { country: null, nationalChapterId: null },
            ...(volunteer.country ? [{ country: volunteer.country }] : []),
            ...(volunteer.nationalChapterId
              ? [{ nationalChapterId: volunteer.nationalChapterId }]
              : []),
          ],
        },
        {
          OR: [
            { onlyNewVolunteers: false },
            ...(volunteer.createdAt ? [{ createdAt: { lt: volunteer.createdAt } }] : []),
          ],
        },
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
    if (me.approvalStatus === ApprovalStatus.rejected) return []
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
      // stepsFor's rule in one statement, so a step switched off or removed meanwhile is refused.
      const saved = await prisma.$executeRaw`
        INSERT INTO first_steps_settled (first_step_id, volunteer_id, outcome)
        SELECT id, ${me.id}, ${input.outcome}::"FirstStepOutcome" FROM first_steps
        WHERE id = ${input.id} AND enabled
          AND ((country IS NULL AND national_chapter_id IS NULL)
            OR country = ${me.country} OR national_chapter_id = ${me.nationalChapterId})
          AND (NOT only_new_volunteers
            OR created_at < (SELECT created_at FROM volunteers WHERE id = ${me.id}))
        ON CONFLICT (first_step_id, volunteer_id) DO UPDATE SET outcome = EXCLUDED.outcome`
      if (saved === 0) {
        throw new ORPCError('NOT_FOUND', { message: 'That step is no longer on your list' })
      }
      return { ok: true }
    }),
}
