import { writeWeek } from '@/lib/opportunity-emails-server'

/**
 * Writes this week's emails about opportunities where there are none, so one missed on Monday is
 * written the next day. Sends nothing.
 */
export async function runOpportunityEmailsJob(now = new Date()) {
  return { written: await writeWeek(now) }
}
