import { z } from 'zod'
import { ORPCError } from '@orpc/server'
import { prisma } from '@/lib/prisma'
import { ApprovalStatus, FirstStepOutcome, ProfileStep } from '@/generated/prisma/enums'
import { PROFILE_STEPS, type HomeFirstStep } from '@/lib/first-steps'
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
  /** Their card on Home: empty once every step is done or dismissed. */
  mine: authedProcedure.handler(async ({ context }): Promise<HomeFirstStep[]> => {
    const me = context.volunteer
    if (me.approvalStatus === ApprovalStatus.rejected) return []
    const [profile, linkSteps] = await Promise.all([
      prisma.volunteer.findUniqueOrThrow({
        where: { id: me.id },
        select: {
          bio: true,
          applicationMessage: true,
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
    // Ticked ones show while any is left to do, and leave together once the profile is complete.
    const profileComplete = PROFILE_STEPS.every((p) => profileDone[p.step])
    const profileSteps: HomeFirstStep[] = PROFILE_STEPS.filter(
      (p) => !profileComplete && !profile.dismissedProfileSteps.includes(p.step),
    ).map((p) => ({
      kind: 'profile',
      ...p,
      // Settings offers to start a bio from the application message, where there is one.
      body:
        p.step === 'BIO' && profile.applicationMessage?.trim()
          ? `${p.body} You can start from your application.`
          : p.body,
      url: '/settings',
      done: profileDone[p.step],
    }))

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
      // One guarded write, so two dismissals at once store the step once.
      await prisma.volunteer.updateMany({
        where: { id: context.volunteer.id, NOT: { dismissedProfileSteps: { has: input.step } } },
        data: { dismissedProfileSteps: { push: input.step } },
      })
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
          AND (NOT only_new_volunteers
            OR created_at < (SELECT created_at FROM volunteers WHERE id = ${me.id}))
        ON CONFLICT (first_step_id, volunteer_id) DO UPDATE SET outcome = EXCLUDED.outcome`
      if (saved === 0) {
        throw new ORPCError('NOT_FOUND', { message: 'That step is no longer on your list' })
      }
      return { ok: true }
    }),
}
