import { describe, it, expect } from 'vitest'
import { readFileSync, readdirSync } from 'fs'
import { join } from 'path'
import { prisma } from '@/lib/prisma'
import { createVolunteer } from '@/test/factories'

const dir = join(process.cwd(), 'prisma', 'migrations')
const migration = readFileSync(
  join(dir, readdirSync(dir).find((d) => d.endsWith('_self_deletion_leftovers'))!, 'migration.sql'),
  'utf8',
)
const scrub = migration.slice(
  migration.indexOf('-- BEGIN scrub'),
  migration.indexOf('-- END scrub'),
)
const runScrub = async () => {
  for (const statement of scrub.split(';').filter((s) => s.replace(/--.*$/gm, '').trim())) {
    await prisma.$executeRawUnsafe(statement)
  }
}

const notes = {
  applicationMessage: 'Hello, I am Ada Byron',
  applicationAdminNotes: 'Ada seemed keen',
  applicationApplicantNotes: 'Write to me',
  suspensionReason: 'Ada was rude',
  contactPreference: 'signal',
  timeZone: 'Europe/London',
}

describe('scrubbing what self-service deletion left behind', () => {
  it('clears the notes on tombstones, and on no other account', async () => {
    const tombstone = { name: '[Deleted User]', email: null, deletedAt: new Date() }
    const deleted = await createVolunteer({ ...notes, ...tombstone })
    const rejected = await createVolunteer({ ...notes, ...tombstone, approvalStatus: 'rejected' })
    const into = await createVolunteer()
    const merged = await createVolunteer({ ...notes, ...tombstone, mergedIntoId: into.id })
    const active = await createVolunteer(notes)
    const deletedWithAddress = await createVolunteer({ ...notes, deletedAt: new Date() })
    const request = await prisma.deletionRequest.create({
      data: { volunteerId: deleted.id, volunteerEmail: 'ada@example.com', status: 'completed' },
    })

    await runScrub()

    const read = (id: number) =>
      prisma.volunteer.findUniqueOrThrow({
        where: { id },
        select: {
          applicationMessage: true,
          applicationAdminNotes: true,
          applicationApplicantNotes: true,
          suspensionReason: true,
          contactPreference: true,
          timeZone: true,
        },
      })
    for (const scrubbed of [deleted, rejected]) {
      expect(Object.values(await read(scrubbed.id))).toEqual([null, null, null, null, null, null])
    }
    for (const kept of [merged, active, deletedWithAddress]) {
      expect(await read(kept.id)).toEqual(notes)
    }
    expect(
      (await prisma.deletionRequest.findUniqueOrThrow({ where: { id: request.id } }))
        .volunteerEmail,
    ).toBeNull()
  })

  it('takes the name out of every shape of deletion notification, and leaves others alone', async () => {
    const owner = await createVolunteer()
    const shapes: Array<[type: string, title: string, body: string]> = [
      [
        'account_deleted_impact',
        'Ada Byron has deleted their account',
        "2 tasks in 'Leaflets assigned to me' assigned to Ada Byron need a new assignee.",
      ],
      [
        'account_deleted_impact',
        'Ada Byron has deleted their account',
        "'Banner' needs a new owner.",
      ],
      [
        'task_assignee_deleted',
        'Task assignee deleted their account',
        "1 task in 'Banner' assigned to Ada Byron need a new assignee.",
      ],
      [
        'project_owner_deleted',
        'Project owner deleted their account',
        "'Banner' needs a new owner — Ada Byron has deleted their account.",
      ],
      ['task_assigned', 'Ada Byron assigned you a task', "1 task in 'Banner' assigned to you."],
    ]
    const rows = []
    for (const [type, title, body] of shapes) {
      rows.push(
        await prisma.notification.create({ data: { volunteerId: owner.id, type, title, body } }),
      )
    }

    await runScrub()

    const after = await prisma.notification.findMany({
      where: { id: { in: rows.map((r) => r.id) } },
      orderBy: { id: 'asc' },
      select: { title: true, body: true },
    })
    expect(after).toEqual([
      {
        title: 'A member has deleted their account',
        body: "2 tasks in 'Leaflets assigned to me' need a new assignee.",
      },
      { title: 'A member has deleted their account', body: "'Banner' needs a new owner." },
      {
        title: 'Task assignee deleted their account',
        body: "1 task in 'Banner' need a new assignee.",
      },
      { title: 'Project owner deleted their account', body: "'Banner' needs a new owner." },
      { title: 'Ada Byron assigned you a task', body: "1 task in 'Banner' assigned to you." },
    ])
  })
})
