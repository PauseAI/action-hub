/**
 * Sets up a local database without a production backup: migrates it, seeds the dev accounts,
 * and adds a few made-up projects, tasks and opportunities so their pages have something to show.
 * Safe to run again: a database that already holds a project gets no more. Refuses any
 * database that is not on this machine, and any holding tables but not marked disposable.
 *
 * Usage:
 *   npm run seed-sample-data
 */

import { fileURLToPath } from 'node:url'
import type { Prisma } from '@/generated/prisma/client'
import {
  InterestStatus,
  OpportunityImportance,
  OpportunityLevel,
  OpportunitySource,
  OpportunityStatus,
  OpportunityType,
  ProjectReach,
  ProjectStatus,
  TaskStatus,
  WorkItemType,
} from '@/generated/prisma/enums'
import { resolveDbUrl } from '@/lib/db-url'
import { logger } from '@/lib/logger'
import { prisma } from '@/lib/prisma'
import { NOT_STANDING, requestsProjectFor } from '@/lib/requests'
import {
  devSessionsAllowed,
  migrateAndSeedDevAccounts,
  type DevAccountCounts,
} from './seed-dev-accounts'

/** The accounts the sample projects name: three volunteers, and a lead for a second chapter. */
export const SAMPLE_ACCOUNTS: DevAccountCounts = {
  volunteer: 3,
  lead: 2,
  deputy: 1,
  admin: 1,
  superadmin: 1,
}

export function assertLocalDatabase(dbUrl: string): void {
  if (devSessionsAllowed(dbUrl)) return
  throw new Error('Refusing to seed sample data: DATABASE_URL is not a database on this machine')
}

const DAY_MS = 24 * 60 * 60 * 1000

type SampleTask = Omit<
  Prisma.WorkItemUncheckedCreateInput,
  'type' | 'parentId' | 'sortOrder' | 'status'
> & { status?: TaskStatus }

type SampleProject = {
  data: Omit<Prisma.WorkItemUncheckedCreateInput, 'type'>
  skills?: string[]
  helperIds?: number[]
  deputyId?: number
  applicant?: { volunteerId: number; message: string }
  tasks: SampleTask[]
}

/** Adds the sample projects, unless the database already has a project. Returns whether it did. */
export async function seedSampleProjects(now: Date = new Date()): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const existing = await tx.workItem.count({
      where: { type: WorkItemType.PROJECT, ...NOT_STANDING },
    })
    if (existing > 0) return false

    const account = (name: string) =>
      tx.volunteer.findUniqueOrThrow({
        where: { email: `${name}@example.com` },
        select: { id: true, nationalChapterId: true },
      })
    const volunteer = await account('volunteer')
    const helper = await account('volunteer1')
    const applicant = await account('volunteer2')
    const deputy = await account('deputy')
    const lead = await account('lead')
    const otherLead = await account('lead1')

    const skillId = async (name: string) =>
      (await tx.skill.findFirstOrThrow({ where: { name }, select: { id: true } })).id

    for (const name of ['Writing', 'Graphic Design', 'Event Planning']) {
      const key = { volunteerId: volunteer.id, skillId: await skillId(name) }
      await tx.volunteerSkill.upsert({
        where: { volunteerId_skillId: key },
        update: {},
        create: key,
      })
    }

    const inDays = (days: number) => new Date(now.getTime() + days * DAY_MS)
    const approved = {
      nationalChapterId: lead.nationalChapterId,
      reviewedAt: inDays(-30),
      plannedAt: inDays(-28),
    }

    const projects: SampleProject[] = [
      {
        data: {
          ...approved,
          title: 'Leaflet stall in Exampleton',
          description:
            'A made-up project. Run a Saturday stall in the imaginary town of Exampleton: design a leaflet, print it, and talk to passers-by.',
          status: ProjectStatus.in_progress,
          creatorId: lead.id,
          assigneeId: lead.id,
          isSeekingHelp: true,
          reach: ProjectReach.CITY,
          city: 'Exampleton',
          urgency: 'high',
          timeCommitmentHoursPerWeek: 3,
          deadline: inDays(30),
        },
        skills: ['Graphic Design', 'Grassroots Outreach'],
        helperIds: [volunteer.id, helper.id, deputy.id],
        deputyId: deputy.id,
        applicant: {
          volunteerId: applicant.id,
          message: 'I live near Exampleton and could help on the day.',
        },
        tasks: [
          {
            title: 'Choose a spot for the stall',
            description: 'Somewhere busy, with room for a table.',
            status: TaskStatus.completed,
            assigneeId: deputy.id,
            claimedAt: inDays(-10),
            startedAt: inDays(-9),
            submittedAt: inDays(-7),
            completedAt: inDays(-7),
            submissionNote: 'The corner of Sample Street and Placeholder Lane.',
            estimatedHours: 1,
          },
          {
            title: 'Write the leaflet text',
            description: 'About 120 words, in plain language.',
            status: TaskStatus.under_review,
            assigneeId: helper.id,
            claimedAt: inDays(-6),
            startedAt: inDays(-5),
            submittedAt: inDays(-1),
            submissionNote: 'First draft done, 118 words.',
            estimatedHours: 2,
          },
          {
            title: 'Design the leaflet',
            description: 'One side of A5, easy to read at a glance.',
            status: TaskStatus.in_progress,
            assigneeId: volunteer.id,
            claimedAt: inDays(-3),
            startedAt: inDays(-2),
            deadline: inDays(5),
            estimatedHours: 4,
          },
          {
            title: 'Get 200 leaflets printed',
            description: 'Compare two print shops and order from the cheaper.',
            deadline: inDays(12),
            estimatedHours: 1,
          },
          {
            title: 'Staff the stall on Saturday',
            description: 'Hand out leaflets and answer questions, 10am to 1pm.',
            deadline: inDays(20),
            estimatedHours: 3,
            helpersWanted: 3,
          },
        ],
      },
      {
        data: {
          ...approved,
          title: 'Example newsletter',
          description:
            'A made-up project with nobody leading it yet. Plan and send a short monthly newsletter to an imaginary local group.',
          status: ProjectStatus.ready,
          isOrgProposed: true,
          creatorId: lead.id,
          isSeekingHelp: true,
          timeCommitmentHoursPerWeek: 2,
        },
        skills: ['Writing'],
        tasks: [
          {
            title: 'Pick three stories for the first issue',
            description: 'One line on why each belongs.',
            estimatedHours: 1,
          },
          {
            title: 'Draft the welcome paragraph',
            description: 'Two or three friendly sentences.',
            estimatedHours: 1,
          },
        ],
      },
      {
        data: {
          ...approved,
          title: 'Letter-writing evening',
          description:
            'A made-up project. Host an online evening where people write to their representatives together.',
          status: ProjectStatus.in_progress,
          creatorId: deputy.id,
          assigneeId: deputy.id,
          isSeekingHelp: true,
          deadline: inDays(45),
        },
        skills: ['Event Planning', 'Writing'],
        tasks: [
          {
            title: 'Write a template letter',
            description: 'Short, polite, and easy to personalise.',
            deadline: inDays(21),
            estimatedHours: 2,
          },
          {
            title: 'Host the video call',
            description: 'Welcome people and keep time.',
            deadline: inDays(40),
            estimatedHours: 2,
            helpersWanted: 1,
          },
        ],
      },
      {
        data: {
          ...approved,
          plannedAt: null,
          title: 'Placeholder poster series',
          description:
            'A made-up project led by the volunteer account and still being planned: three posters for an imaginary campaign.',
          status: ProjectStatus.in_progress,
          creatorId: volunteer.id,
          assigneeId: volunteer.id,
        },
        skills: ['Graphic Design'],
        applicant: { volunteerId: helper.id, message: 'I would like to draw one of these.' },
        tasks: [
          { title: 'Agree a colour palette', isOutline: true },
          { title: 'Sketch three ideas', isOutline: true },
        ],
      },
      {
        data: {
          nationalChapterId: lead.nationalChapterId,
          title: 'Imaginary podcast pilot',
          description:
            'A made-up proposal waiting for review: record one 20-minute pilot episode and ask ten people what they think.',
          status: ProjectStatus.pending_review,
          creatorId: helper.id,
          assigneeId: helper.id,
        },
        skills: ['Audio/Podcast Production'],
        tasks: [{ title: 'Write an episode outline', isOutline: true }],
      },
      {
        data: {
          ...approved,
          title: 'Sample banner-making day',
          description: 'A made-up project that has finished: an afternoon painting banners.',
          status: ProjectStatus.completed,
          creatorId: lead.id,
          assigneeId: lead.id,
          completedAt: inDays(-14),
          outcome: 'successful',
          outcomeNotes: 'Six imaginary banners painted.',
        },
        helperIds: [volunteer.id],
        tasks: [
          {
            title: 'Buy paint and fabric',
            status: TaskStatus.completed,
            assigneeId: volunteer.id,
            claimedAt: inDays(-25),
            startedAt: inDays(-24),
            submittedAt: inDays(-20),
            completedAt: inDays(-20),
            submissionNote: 'Bought, and stored in a pretend cupboard.',
          },
        ],
      },
      {
        data: {
          ...approved,
          nationalChapterId: otherLead.nationalChapterId,
          title: 'Info evening in Musterstadt',
          description:
            'A made-up project in a second chapter, so only that chapter and global admins see it.',
          status: ProjectStatus.in_progress,
          creatorId: otherLead.id,
          assigneeId: otherLead.id,
          isSeekingHelp: true,
          reach: ProjectReach.CITY,
          city: 'Musterstadt',
        },
        skills: ['Public Speaking'],
        tasks: [{ title: 'Book a room', description: 'Seats for thirty.', estimatedHours: 1 }],
      },
    ]

    for (const { data, skills, helperIds, deputyId, applicant: asking, tasks } of projects) {
      const { id: workItemId } = await tx.workItem.create({
        data: { ...data, type: WorkItemType.PROJECT },
      })
      for (const name of skills ?? []) {
        await tx.workItemSkill.create({ data: { workItemId, skillId: await skillId(name) } })
      }
      const interest = { workItemId, interestType: 'want_to_contribute' }
      for (const volunteerId of helperIds ?? []) {
        await tx.workItemInterest.create({
          data: { ...interest, volunteerId, status: InterestStatus.accepted, respondedAt: now },
        })
      }
      if (asking) await tx.workItemInterest.create({ data: { ...interest, ...asking } })
      if (deputyId) {
        await tx.projectDeputy.create({
          data: { projectId: workItemId, volunteerId: deputyId, appointedById: data.assigneeId },
        })
      }
      await tx.workItem.createMany({
        data: tasks.map((task, sortOrder) => ({
          status: TaskStatus.not_started,
          creatorId: data.creatorId,
          ...task,
          type: WorkItemType.TASK,
          parentId: workItemId,
          sortOrder,
        })),
      })
    }

    const requests = await requestsProjectFor(tx, lead.nationalChapterId)
    await tx.workItem.create({
      data: {
        type: WorkItemType.TASK,
        status: TaskStatus.not_started,
        parentId: requests.id,
        creatorId: lead.id,
        title: 'Proofread a one-page example flyer',
        description: 'A made-up request for help. Check the spelling and tone.',
        estimatedHours: 0.5,
      },
    })

    const sample = { source: OpportunitySource.PERSON, level: OpportunityLevel.COUNTRY } as const
    const consultation = await tx.opportunity.create({
      data: {
        ...sample,
        title: 'Example AI strategy consultation',
        summary:
          'A made-up consultation. An imaginary ministry asks what the public thinks of its draft AI strategy.',
        suggestedAction: 'Send a two-page response before the deadline.',
        guide:
          '## Before you start\n\n- [ ] Read the draft strategy\n- [ ] Ask two members to help\n\n## What to cover\n\n| Question | Our point |\n| --- | --- |\n| Safety testing | Ask for tests before release |\n| Oversight | Ask for a named regulator |',
        sourceUrl: 'https://example.org/consultation',
        type: OpportunityType.CONSULTATION,
        importance: OpportunityImportance.HIGH,
        actionDeadline: inDays(12),
        countries: { create: { countryCode: 'UK' } },
      },
    })
    await tx.opportunity.create({
      data: {
        ...sample,
        title: 'Pretend Day of Action',
        summary: 'A made-up day when every chapter holds a small event.',
        type: OpportunityType.PROTEST,
        importance: OpportunityImportance.MEDIUM,
        allChapters: true,
        eventStart: inDays(40),
      },
    })
    await tx.opportunity.create({
      data: {
        ...sample,
        title: 'Imaginary hearing on AI and jobs',
        summary: 'A made-up parliamentary hearing whose date is not set yet.',
        type: OpportunityType.PARLIAMENTARY,
        importance: OpportunityImportance.LOW,
        countries: { create: { countryCode: 'UK' } },
      },
    })
    await tx.opportunityResponse.create({
      data: { opportunityId: consultation.id, status: OpportunityStatus.DOING },
    })
    return true
  })
}

/** A refused connection to a host with several addresses is an AggregateError with no message. */
function describeError(err: unknown): unknown {
  if (!(err instanceof Error)) return err
  if ((err as NodeJS.ErrnoException).code !== 'ECONNREFUSED') return err.message
  const { host } = new URL(resolveDbUrl())
  return `Cannot connect to Postgres at ${host}. Is it running? \`docker compose up -d\` starts one.`
}

async function main(): Promise<void> {
  assertLocalDatabase(resolveDbUrl())
  await migrateAndSeedDevAccounts(SAMPLE_ACCOUNTS)
  logger.info(
    (await seedSampleProjects())
      ? 'Added the sample projects and tasks.'
      : 'The database already has projects, so no sample ones were added.',
  )
  logger.info('Start the app with `npm run dev` and sign in with the password `password1`:')
  logger.info('  volunteer@example.com  a volunteer')
  logger.info('  lead@example.com       lead of the UK chapter')
  logger.info(
    '  admin@example.com      a global admin, once ADMIN_EMAILS lists it (see the README)',
  )
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main()
    .catch((err) => {
      logger.error(describeError(err))
      process.exitCode = 1
    })
    .finally(() => prisma.$disconnect())
}
