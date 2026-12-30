import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Client } from 'pg'
import { libpqUrl, resolveDbUrl } from '@/lib/db-url'
import {
  OPPORTUNITIES_OPEN_TO_CHAPTERS,
  setOpportunitiesOpenToChapters,
} from '@/lib/opportunities-launch'
import { prisma } from '@/lib/prisma'
import { SCRATCH_TEST_TIMEOUT_MS, withScratchDb } from '@/test/pg'
import { clientAs } from '@/test/rpc'
import { isDisposable } from './disposable-db'
import { seedDevAccounts } from './seed-dev-accounts'
import { SAMPLE_ACCOUNTS, assertLocalDatabase, seedSampleProjects } from './seed-sample-data'

const run = promisify(execFile)

/** Runs the script as `npm run seed-sample-data` does, against the database at `url`. */
const runScript = (url: string, env: Record<string, string> = {}) =>
  run('npx', ['tsx', 'scripts/seed-sample-data.ts'], {
    env: {
      ...process.env,
      NODE_ENV: 'development',
      RAILWAY_ENVIRONMENT_NAME: '',
      DATABASE_URL: url,
      ...env,
    },
  })

const countTables = async (db: Client) =>
  (await db.query(`SELECT 1 FROM pg_tables WHERE schemaname = 'public'`)).rows.length

afterEach(() => {
  vi.unstubAllEnvs()
  setOpportunitiesOpenToChapters(OPPORTUNITIES_OPEN_TO_CHAPTERS)
})

describe('npm run seed-sample-data', () => {
  it(
    'fills an empty database once, and leaves it alone when run again',
    async () => {
      await withScratchDb(async (db, url) => {
        const projects = async () =>
          (await db.query(`SELECT title FROM work_items WHERE type = 'PROJECT' ORDER BY id`)).rows

        await runScript(url)
        expect(await isDisposable(db)).toBe(true)
        const seeded = await projects()
        expect(seeded).toContainEqual({ title: 'Leaflet stall in Exampleton' })

        await runScript(url)
        expect(await projects()).toEqual(seeded)
      })
    },
    SCRATCH_TEST_TIMEOUT_MS,
  )

  it(
    'refuses a database that holds tables and is not marked disposable',
    async () => {
      await withScratchDb(async (db, url) => {
        await db.query('CREATE TABLE precious (id int)')
        await expect(runScript(url)).rejects.toMatchObject({
          stdout: expect.stringContaining('not marked disposable'),
        })
        expect(await countTables(db)).toBe(1)
      })
    },
    SCRATCH_TEST_TIMEOUT_MS,
  )

  it(
    'refuses to run in a Railway environment, leaving the database empty',
    async () => {
      await withScratchDb(async (db, url) => {
        await expect(
          runScript(url, { RAILWAY_ENVIRONMENT_NAME: 'production' }),
        ).rejects.toMatchObject({
          stdout: expect.stringContaining('not a database on this machine'),
        })
        expect(await countTables(db)).toBe(0)
        expect(await isDisposable(db)).toBe(false)
      })
    },
    SCRATCH_TEST_TIMEOUT_MS,
  )

  it(
    'says to start Postgres when nothing is listening',
    async () => {
      await expect(runScript('postgresql://u:p@localhost:1/db')).rejects.toMatchObject({
        stdout: expect.stringContaining('Cannot connect to Postgres at localhost:1'),
      })
    },
    SCRATCH_TEST_TIMEOUT_MS,
  )
})

describe('assertLocalDatabase', () => {
  it('accepts only a database on this machine', () => {
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', '')
    expect(() => assertLocalDatabase('postgresql://u:p@localhost:5432/db')).not.toThrow()
    expect(() => assertLocalDatabase('postgresql://u:p@db.example.com:5432/db')).toThrow(
      'not a database on this machine',
    )
  })
})

describe('seedSampleProjects', () => {
  beforeAll(async () => {
    const url = resolveDbUrl()
    const db = new Client({ connectionString: libpqUrl(url) })
    await db.connect()
    try {
      await db.query(`SET search_path TO "${new URL(url).searchParams.get('schema')}"`)
      await seedDevAccounts(db, SAMPLE_ACCOUNTS, false)
    } finally {
      await db.end()
    }
    await seedSampleProjects()
  })

  const signIn = async (name: string) =>
    clientAs(await prisma.volunteer.findUniqueOrThrow({ where: { email: `${name}@example.com` } }))

  it('gives the volunteer work in hand and something to find in every row of Home', async () => {
    const home = await (await signIn('volunteer')).dashboard.get()
    expect(home.work.map((w) => [w.role, w.title])).toEqual(
      expect.arrayContaining([
        ['Task', 'Design the leaflet'],
        ['Helper', 'Leaflet stall in Exampleton'],
        ['Lead', 'Placeholder poster series'],
      ]),
    )
    expect(home.attention.map((a) => a.kind)).toEqual(['applicants'])
    expect(home.find?.requests.count).toBeGreaterThan(0)
    expect(home.find?.helpersWanted.count).toBeGreaterThan(0)
    expect(home.find?.matches.count).toBeGreaterThan(0)
    expect(home.find?.nearYou.count).toBeGreaterThan(0)
  })

  it('gives the lead an applicant and a submission to answer', async () => {
    const home = await (await signIn('lead')).dashboard.get()
    expect(home.attention.map((a) => a.kind).sort()).toEqual(['applicants', 'submission'])
  })

  it('gives the UK opportunities, soonest first, one of them taken on by PauseAI Global', async () => {
    setOpportunitiesOpenToChapters(true)
    const listed = await (await signIn('lead')).opportunities.list({})
    expect(listed.map((o) => [o.title, o.relevance, o.responses.length])).toEqual([
      ['Example AI strategy consultation', 'own', 1],
      ['Imaginary hearing on AI and jobs', 'own', 0],
      ['Pretend Day of Action', 'allChapters', 0],
    ])
  })

  it('shows the second chapter’s project to the global admin and not to the volunteer', async () => {
    const titles = async (name: string) =>
      (await (await signIn(name)).projects.list({})).projects.map((p) => p.title)
    expect(await titles('admin')).toContain('Info evening in Musterstadt')
    const seen = await titles('volunteer')
    expect(seen).toContain('Example newsletter')
    expect(seen).not.toContain('Info evening in Musterstadt')
  })
})
