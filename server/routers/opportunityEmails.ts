import { z } from 'zod'
import { LONGER_FIELDS } from '@/lib/input-limits'
import {
  globalRecipients,
  rewriteEmail,
  saveEmail,
  sendGlobalEmail,
  thisWeek,
  writeWeek,
} from '@/lib/opportunity-emails-server'
import { prisma } from '@/lib/prisma'
import { opportunityManagerProcedure } from '../procedures'

/** An email, and the version of it the caller is looking at. */
const Seen = z.object({ id: z.number().int(), basedOn: z.date() })

/** The week's emails about opportunities, for whoever runs them to check, edit and send. */
export const opportunityEmailsRouter = {
  /** This week's, written first if they are not there yet, and who Global's would go to. */
  current: opportunityManagerProcedure.handler(async () => {
    const now = new Date()
    await writeWeek(now)
    const [emails, recipients] = await Promise.all([
      prisma.opportunityEmail.findMany({
        where: { week: thisWeek(now) },
        include: { sentBy: { select: { name: true } } },
      }),
      globalRecipients(),
    ])
    return { emails, recipients }
  }),

  save: opportunityManagerProcedure
    .input(
      Seen.extend({
        subject: z.string().trim().min(1, 'Give it a subject').max(200),
        emailBody: z.string().trim().min(1, 'Write something').max(LONGER_FIELDS.emailBody),
        discordText: z.string().trim().max(LONGER_FIELDS.discordText).nullable(),
      }),
    )
    .handler(async ({ input: { subject, emailBody: body, discordText, ...seen } }) => {
      await saveEmail(seen, { subject, body, discordText })
      return { message: 'Saved' }
    }),

  rewrite: opportunityManagerProcedure.input(Seen).handler(async ({ input }) => {
    await rewriteEmail(input)
    return { message: 'Written again from the latest opportunities' }
  }),

  /** Sends PauseAI Global's to those the caller was shown. Who gets the leads' is not settled, so that one is copied by hand. */
  send: opportunityManagerProcedure
    .input(Seen.extend({ to: z.array(z.string()), replyTo: z.string() }))
    .handler(async ({ input, context }) => ({
      message: await sendGlobalEmail(input, context.volunteer.id),
    })),
}
