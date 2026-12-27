import { afterEach, describe, it, expect, vi } from 'vitest'
import { Client } from 'pg'
import { prisma } from '@/lib/prisma'
import { libpqUrl, resolveDbUrl } from '@/lib/db-url'
import { getCurrentVolunteer } from '@/lib/auth'
import { REDACTED } from './anonymise-columns'
import { MADE_UP_CHAPTERS } from './made-up-chapters'
import { devSessionToken, devSessionsAllowed, seedDevAccounts } from './seed-dev-accounts'

/** A pg client on this test file's own schema, which is what the seeder is handed. */
async function withSchemaClient<T>(fn: (db: Client) => Promise<T>): Promise<T> {
  const url = new URL(resolveDbUrl())
  const db = new Client({ connectionString: libpqUrl(url.toString()) })
  await db.connect()
  try {
    await db.query(`SET search_path TO "${url.searchParams.get('schema')}"`)
    return await fn(db)
  } finally {
    await db.end()
  }
}

const counts = { volunteer: 2, lead: 2, deputy: 1, admin: 1, superadmin: 0 }

afterEach(async () => {
  vi.unstubAllEnvs()
  await prisma.session.deleteMany()
})

describe('seedDevAccounts', () => {
  it('signs each seeded account in with the token named after its email, across reseeds', async () => {
    await withSchemaClient((db) => seedDevAccounts(db, counts, true))
    await withSchemaClient((db) => seedDevAccounts(db, counts, true))

    expect(devSessionToken('volunteer1@example.com')).toBe('dev-volunteer1')
    const volunteer = await getCurrentVolunteer('Bearer dev-volunteer1')
    expect(volunteer?.email).toBe('volunteer1@example.com')
    const admin = await getCurrentVolunteer('Bearer dev-admin')
    expect(admin).toMatchObject({ email: 'admin@example.com', isAdmin: true })
    expect(await prisma.session.count()).toBe(6 + MADE_UP_CHAPTERS.length)
  })

  it('puts everyone in the UK chapter, with its lead and deputy, and the next lead abroad', async () => {
    await withSchemaClient((db) => seedDevAccounts(db, counts, false))
    const uk = await prisma.nationalChapter.findUniqueOrThrow({
      where: { country: 'UK' },
      include: { lead: true, deputies: { include: { volunteer: true } } },
    })
    expect(uk.lead?.email).toBe('lead@example.com')
    expect(uk.deputies.map((d) => d.volunteer.email)).toEqual(['deputy@example.com'])
    const germany = await prisma.nationalChapter.findUniqueOrThrow({
      where: { country: 'Germany' },
      include: { lead: true },
    })
    expect(germany.lead).toMatchObject({
      email: 'lead1@example.com',
      nationalChapterId: germany.id,
    })
    expect(
      await prisma.volunteer.findUniqueOrThrow({ where: { email: 'volunteer@example.com' } }),
    ).toMatchObject({ nationalChapterId: uk.id, country: 'UK' })
    await expect(
      withSchemaClient((db) => seedDevAccounts(db, { ...counts, lead: 9 }, false)),
    ).rejects.toThrow('SEED_LEADS can be at most 5')
  })

  it('seeds made-up chapters with plans and reports, keeping what was changed since', async () => {
    await withSchemaClient((db) => seedDevAccounts(db, counts, false))
    const ruritania = await prisma.nationalChapter.findUniqueOrThrow({
      where: { country: 'Ruritania' },
      include: { lead: true, plan: true, reports: { orderBy: { quarter: 'asc' } } },
    })
    expect(ruritania.lead).toMatchObject({
      email: 'ruritania@example.com',
      nationalChapterId: ruritania.id,
    })
    expect(ruritania.reports.map((r) => [r.quarter, r.submittedAt !== null])).toEqual([
      [3, true],
      [4, false],
    ])
    expect(await prisma.country.findUnique({ where: { code: 'Ruritania' } })).toMatchObject({
      enabled: false,
    })
    await prisma.chapterPlan.update({
      where: { id: ruritania.plan!.id },
      data: { missionFit: 'Changed by a reviewer' },
    })
    await withSchemaClient((db) => seedDevAccounts(db, counts, false))
    expect(
      await prisma.chapterPlan.findUnique({ where: { id: ruritania.plan!.id } }),
    ).toMatchObject({ missionFit: 'Changed by a reviewer' })

    // As `anonymise-db` leaves them before it seeds.
    await prisma.chapterPlan.updateMany({ data: { missionFit: REDACTED } })
    await prisma.chapterReport.updateMany({ data: { wentWell: REDACTED } })
    await prisma.chapterTool.updateMany({ data: { note: REDACTED } })
    await withSchemaClient((db) => seedDevAccounts(db, counts, false))
    expect(await prisma.chapterPlan.count({ where: { missionFit: REDACTED } })).toBe(0)
    expect(await prisma.chapterReport.count({ where: { wentWell: REDACTED } })).toBe(0)
    expect(await prisma.chapterTool.count({ where: { note: REDACTED } })).toBe(0)
    expect(await prisma.chapterReport.count({ where: { nationalChapterId: ruritania.id } })).toBe(2)
  })

  it('seeds no sessions into a database that is not on this machine', async () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'pr-123')
    await withSchemaClient((db) => seedDevAccounts(db, counts))

    expect(await prisma.volunteer.count({ where: { email: 'admin@example.com' } })).toBe(1)
    expect(await prisma.session.count()).toBe(0)
  })
})

describe('devSessionsAllowed', () => {
  it('allows only a loopback database outside Railway', () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', '')
    expect(devSessionsAllowed('postgresql://u:p@localhost:5432/db')).toBe(true)
    expect(devSessionsAllowed('postgresql://u:p@127.0.0.1/db')).toBe(true)
    expect(devSessionsAllowed('postgresql://u:p@[::1]:5432/db')).toBe(true)
    expect(devSessionsAllowed('postgresql://u:p@pg.localhost/db')).toBe(true)
    expect(devSessionsAllowed('postgresql://u:p@postgres.railway.internal:5432/db')).toBe(false)
    expect(devSessionsAllowed('postgresql://u:p@localhost.example.com/db')).toBe(false)

    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    expect(devSessionsAllowed('postgresql://u:p@localhost:5432/db')).toBe(false)
  })
})
