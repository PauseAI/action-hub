import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import { ApprovalStatus, FirstStepOutcome, ProfileStep } from '@/generated/prisma/enums'
import { PROFILE_STEPS, type HomeFirstStep } from '@/lib/first-steps'
import { authedProcedure } from '../procedures'

/** The enabled steps for everyone, for `volunteer`'s country and for their chapter. */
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
  /** Their card on Home: empty once every step is done or dismissed. */
  mine: authedProcedure.handler(async ({ context }): Promise<HomeFirstStep[]> => {
    const me = context.volunteer
    if (me.approvalStatus === ApprovalStatus.rejected) return []
    const [profile, linkSteps] = await Promise.all([
      prisma.volunteer.findUniqueOrThrow({
        where: { id: me.id },
        select: {
          bio: true,
          dismissedProfileSteps: true,
          profilePicture: { select: { volunteerId: true } },
          _count: { select: { skills: true } },
        },
      }),
      stepsFor(me),
    ])
    const profileDone: Record<ProfileStep, boolean> = {
      SKILLS: profile._count.skills > 0,
      BIO: !!profile.bio?.trim(),
      PHOTO: profile.profilePicture !== null,
    }
    const profileSteps: HomeFirstStep[] = PROFILE_STEPS.filter(
      (p) => !profile.dismissedProfileSteps.includes(p.step),
    ).map((p) => ({ kind: 'profile', ...p, url: '/settings', done: profileDone[p.step] }))

    const steps = linkSteps.sort((a, b) => rank(a) - rank(b))
    const settled = new Map(
      (
        await prisma.firstStepSettled.findMany({
          where: { volunteerId: me.id, firstStepId: { in: steps.map((s) => s.id) } },
        })
      ).map((s) => [s.firstStepId, s.outcome]),
    )
    const shown: HomeFirstStep[] = [
      ...profileSteps,
      ...steps
        .filter((s) => settled.get(s.id) !== FirstStepOutcome.DISMISSED)
        .map((s) => ({
          kind: 'link' as const,
          id: s.id,
          title: s.title,
          body: s.body,
          url: s.url,
          done: settled.has(s.id),
        })),
    ]
    return shown.every((s) => s.done) ? [] : shown
  }),

  /** Takes a built-in profile step off their card for good. */
  dismissProfileStep: authedProcedure
    .input(z.object({ step: z.enum(ProfileStep) }))
    .handler(async ({ input, context }) => {
      const me = context.volunteer
      const { dismissedProfileSteps } = await prisma.volunteer.findUniqueOrThrow({
        where: { id: me.id },
        select: { dismissedProfileSteps: true },
      })
      if (!dismissedProfileSteps.includes(input.step)) {
        await prisma.volunteer.update({
          where: { id: me.id },
          data: { dismissedProfileSteps: { push: input.step } },
        })
      }
      return { ok: true }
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
        ON CONFLICT (first_step_id, volunteer_id) DO UPDATE SET outcome = EXCLUDED.outcome`
      if (saved === 0) {
        throw new ORPCError('NOT_FOUND', { message: 'That step is no longer on your list' })
      }
      return { ok: true }
    }),
}
