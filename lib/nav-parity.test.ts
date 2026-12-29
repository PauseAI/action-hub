import { describe, it, expect, beforeAll } from 'vitest'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { Volunteer } from '@/generated/prisma/client'
import { prisma } from '@/lib/prisma'
import { withoutAdminRights } from '@/lib/view-as'
import {
  isApprovedMember,
  isConfirmedMember,
  isGlobalAdminUser,
  isStaffUser,
} from '@/lib/hooks/auth'
import { canSendCalls } from '@/lib/permissions'
import { allLinks, navFor, type NavUser } from '@/lib/nav'
import {
  chapterFor,
  createAdmin,
  createChapter,
  createChapterDeputy,
  createChapterLead,
  createCoordinator,
  createLocalGroup,
  createMember,
  createOnboardingMember,
  createTeam,
  createVolunteer,
} from '@/test/factories'
import { clientAs } from '@/test/rpc'

/**
 * Every link navFor gives someone opens a page whose gate lets them in: the nav shows a link
 * exactly when the page would admit the person, so it never offers a page that turns them away.
 * Each person is a real account, read through `auth.me` as the browser reads it.
 */

const APP = path.join(process.cwd(), 'app')

/** The page or route file that serves `href`, matched through dynamic segments. */
function pageFile(href: string): string | null {
  const segments = href.split('?')[0].split('/').filter(Boolean)
  const walk = (dir: string, rest: string[]): string | null => {
    if (rest.length === 0) {
      for (const name of ['page.tsx', 'route.ts']) {
        if (existsSync(path.join(dir, name))) return path.join(dir, name)
      }
    }
    const entries = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory())
    const optionalCatchAll = entries.find((e) => e.name.startsWith('[[...'))
    if (optionalCatchAll) return walk(path.join(dir, optionalCatchAll.name), [])
    if (rest.length === 0) return null
    const [head, ...tail] = rest
    const exact = entries.find((e) => e.name === head)
    if (exact) return walk(path.join(dir, exact.name), tail)
    const dynamic = entries.find((e) => /^\[[^.].*\]$/.test(e.name))
    return dynamic ? walk(path.join(dir, dynamic.name), tail) : null
  }
  return walk(APP, segments)
}

type Me = NavUser & { onboardingRole: NavUser['onboardingRole'] }

/** The gate a page's source declares, as the predicate it applies. */
const GATES: [RegExp, string, (me: Me) => boolean][] = [
  [/useRequireAuth\(\)/, 'signed in', () => true],
  [/useRequireApproved\(\)/, 'approved', isApprovedMember],
  [/useRequireConfirmed\(\)/, 'confirmed', isConfirmedMember],
  [/useRequireStaff\(\)/, 'staff', isStaffUser],
  [/useRequireAdmin\(\)/, 'global admin', isGlobalAdminUser],
  [/Boolean\(user && canSendCalls\(user\)\)/, 'sends calls', canSendCalls],
  [
    /Boolean\(user && \(user\.onboardingRole \|\| user\.access\.globalAdmin\)\)/,
    'onboarding team',
    (me) => Boolean(me.onboardingRole || me.access.globalAdmin),
  ],
]

function gateOf(file: string): [string, (me: Me) => boolean] {
  const source = readFileSync(file, 'utf8')
  // The Storybook catalogue is served to anyone (see its route).
  if (file.endsWith('route.ts') && !/useRequire|ORPCError/.test(source)) {
    return ['none', () => true]
  }
  const found = GATES.find(([pattern]) => pattern.test(source))
  if (!found) throw new Error(`${file}: a gate this test does not know; add it to GATES`)
  return [found[1], found[2]]
}

type Persona = { name: string; volunteer: Volunteer; viewingAsVolunteer?: boolean }

let personas: Persona[]
let ledTeam: number

beforeAll(async () => {
  const uk = await chapterFor('UK')
  const other = await createChapter()
  const team = await createTeam({ nationalChapterId: uk.id })
  ledTeam = team.id
  const group = await createLocalGroup({ nationalChapterId: uk.id, country: uk.country })
  const teamMember = await createMember(uk, { localGroupId: group.id })
  const teamLeader = await createMember(uk)
  await prisma.teamMembership.createMany({
    data: [
      { teamId: team.id, volunteerId: teamMember.id, role: 'member' },
      { teamId: team.id, volunteerId: teamLeader.id, role: 'leader' },
    ],
  })
  const globalAdmin = await createAdmin()
  await prisma.teamMembership.create({
    data: { teamId: team.id, volunteerId: globalAdmin.id, role: 'leader' },
  })
  personas = [
    { name: 'member', volunteer: teamMember },
    { name: 'applicant', volunteer: await createMember(uk, { approvalStatus: 'pending' }) },
    { name: 'unconfirmed member', volunteer: await createMember(uk, { emailConfirmed: false }) },
    { name: 'pool member', volunteer: await createVolunteer() },
    { name: 'deputy', volunteer: await createChapterDeputy(uk) },
    { name: 'lead', volunteer: await createChapterLead(uk) },
    { name: 'other chapter lead', volunteer: await createChapterLead(other) },
    { name: 'team leader', volunteer: teamLeader },
    { name: 'onboarding member', volunteer: await createOnboardingMember('MEMBER') },
    { name: 'onboarding lead', volunteer: await createOnboardingMember('LEAD') },
    { name: 'coordinator', volunteer: await createCoordinator(uk) },
    { name: 'global admin', volunteer: globalAdmin },
    {
      name: 'admin viewing as volunteer',
      volunteer: withoutAdminRights(await createAdmin()),
      viewingAsVolunteer: true,
    },
  ]
})

async function navOf(persona: Persona) {
  const client = clientAs(persona.volunteer, { viewingAsVolunteer: persona.viewingAsVolunteer })
  const me = (await client.auth.me()) as Me
  const { teams } = await client.teams.list()
  const memberships = {
    teams: teams.flatMap((t) => (t.viewerRole ? [{ ...t, role: t.viewerRole }] : [])),
  }
  return { me, client, nav: navFor(me, memberships, {}) }
}

describe('every link in the nav opens a page that admits the person given it', () => {
  it('holds for each kind of person', async () => {
    for (const persona of personas) {
      const { me, client, nav } = await navOf(persona)
      for (const link of allLinks(nav)) {
        const file = pageFile(link.href)
        expect(file, `${persona.name}: ${link.href} has a page`).not.toBeNull()
        const [gate, admits] = gateOf(file!)
        expect(admits(me), `${persona.name} is let into ${link.href} (${gate})`).toBe(true)

        // Pages about one thing check it on the server too, against the person asking.
        const id = Number(link.href.split('/').at(-1))
        if (link.href.startsWith('/admin/teams/')) {
          await expect(client.teams.getManageable({ id })).resolves.toBeTruthy()
        } else if (/^\/admin\/chapters\/\d+\/reports$/.test(link.href)) {
          const chapterId = Number(link.href.split('/').at(-2))
          await expect(
            client.admin.chapterReports.forChapter({ chapterId }),
          ).resolves.toMatchObject({ chapter: { canEdit: true } })
        } else if (link.href.startsWith('/admin/chapters/')) {
          await expect(client.admin.chapters.get({ chapterId: id })).resolves.toBeTruthy()
        } else if (link.href.startsWith('/teams/')) {
          await expect(client.teams.getById({ id })).resolves.toBeTruthy()
        } else if (link.href.startsWith('/volunteers/')) {
          await expect(client.volunteers.getById({ id })).resolves.toBeTruthy()
        }
      }
    }
  })

  it('gives the gated pages to exactly those their gates admit', async () => {
    // A page the nav could link to, and who it is for, so a missing link fails as surely as
    // a link too many.
    const gated = [
      '/tasks',
      '/projects',
      '/calls',
      '/volunteers',
      '/admin',
      '/admin/applications',
      '/admin/triage',
      '/admin/projects',
      '/templates',
      '/projects/gantt',
      '/admin/transfers',
      '/admin/teams',
      '/admin/local-groups',
      '/admin/roles',
      '/admin/chapters',
      '/admin/chapter-reports',
      '/admin/team',
      '/admin/duplicates',
      '/admin/required-actions',
      '/admin/skills',
      '/admin/bugs',
      '/admin/people-for-a-pause-protest-journalist-outreach',
      '/admin/platform-settings',
      '/admin/cron-runs',
      '/admin/api-tokens',
      '/admin/email-preview',
      '/admin/unconfirmed-emails',
      '/coordinate',
      '/onboarding',
    ]
    for (const persona of personas) {
      const { me, nav } = await navOf(persona)
      const hrefs = new Set(allLinks(nav).map((l) => l.href))
      for (const href of gated) {
        const [gate, admits] = gateOf(pageFile(href)!)
        // People stays with members, as the rest of their own work does.
        const expected = href === '/volunteers' ? isApprovedMember(me) : admits(me)
        expect(hrefs.has(href), `${persona.name} and ${href} (${gate})`).toBe(expected)
      }
    }
  })

  it('links a member of a local group to its people', async () => {
    const member = personas.find((p) => p.name === 'member')!
    const { nav } = await navOf(member)
    expect(allLinks(nav).map((l) => l.label)).toContainEqual(
      expect.stringMatching(/^Group \d+ local group$/),
    )
  })

  it("links a team's leader to the page that manages it", async () => {
    const leader = personas.find((p) => p.name === 'team leader')!
    const { nav } = await navOf(leader)
    expect(allLinks(nav).map((l) => l.href)).toContain(`/admin/teams/${ledTeam}`)
  })

  it('finds no page for a path the app does not serve', () => {
    expect(pageFile('/no-such-page')).toBeNull()
    expect(pageFile('/admin/storybook/view/')).toMatch(/route\.ts$/)
    expect(() => gateOf(path.join(APP, 'page.tsx'))).toThrow(/a gate this test does not know/)
  })
})
