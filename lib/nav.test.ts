import { afterEach, beforeEach, describe, it, expect } from 'vitest'
import { NO_ACCESS } from '@/lib/chapter-access'
import {
  allLinks,
  currentHref,
  navFor,
  type Nav,
  type NavCounts,
  type NavMemberships,
  type NavUser,
} from '@/lib/nav'
import {
  OPPORTUNITIES_OPEN_TO_CHAPTERS,
  setOpportunitiesOpenToChapters,
} from '@/lib/opportunities-launch'

const UK = { id: 7, name: 'United Kingdom' }

const person = (overrides: Partial<NavUser> = {}): NavUser => ({
  id: 1,
  name: 'Sam Rivera',
  isAdmin: false,
  approvalStatus: 'approved',
  emailConfirmed: true,
  viewingAsVolunteer: false,
  chapter: UK,
  access: { ...NO_ACCESS, chapterId: UK.id },
  onboardingRole: null,
  localGroup: null,
  localGroupId: null,
  ...overrides,
})

const ROLES = {
  member: person(),
  applicant: person({ approvalStatus: 'pending' }),
  deputy: person({ access: { ...NO_ACCESS, chapterId: UK.id, role: 'DEPUTY' } }),
  lead: person({ access: { ...NO_ACCESS, chapterId: UK.id, role: 'LEAD' } }),
  onboarding: person({ onboardingRole: 'MEMBER' }),
  coordinator: person({ access: { ...NO_ACCESS, chapterId: UK.id, coordinator: true } }),
  organiser: person({ access: { ...NO_ACCESS, chapterId: UK.id, organiser: true } }),
  globalAdmin: person({
    isAdmin: true,
    access: { ...NO_ACCESS, chapterId: UK.id, globalAdmin: true },
  }),
  // The server strips an admin viewing as a volunteer of every right (lib/view-as.ts).
  adminAsVolunteer: person({ viewingAsVolunteer: true }),
}

const none: NavMemberships = { teams: [] }

const titles = (nav: Nav) => nav.sections.map((s) => s.title)
const labels = (nav: Nav, id: string) =>
  nav.sections.find((s) => s.id === id)?.links.map((l) => l.label) ?? []

const YOUR_WORK = ['Home', 'Inbox', 'My tasks', 'Projects', 'Calls for volunteers', 'People']
const CHAPTER_LINKS = [
  'Overview',
  'Opportunities',
  'Applications',
  'Proposals to triage',
  'Chapter projects',
  'Members and deputies',
  'Chapter moves',
  'Teams',
  'Local groups',
  'Roles and permissions',
]

describe('Opportunities', () => {
  afterEach(() => setOpportunitiesOpenToChapters(OPPORTUNITIES_OPEN_TO_CHAPTERS))

  it('is in the menu of global admins, and of leads and deputies once chapters have it', () => {
    const shown = () =>
      (['member', 'lead', 'deputy', 'globalAdmin'] as const).filter((role) =>
        labels(navFor(ROLES[role], none, {}), 'chapter').includes('Opportunities'),
      )
    setOpportunitiesOpenToChapters(false)
    expect(shown()).toEqual(['globalAdmin'])
    setOpportunitiesOpenToChapters(true)
    expect(shown()).toEqual(['lead', 'deputy', 'globalAdmin'])
  })

  it('is among the teams of an organiser, once, whether or not they run a chapter', () => {
    const links = (user: NavUser) =>
      allLinks(navFor(user, none, {})).filter((l) => l.href === '/opportunities')
    const nav = navFor(ROLES.organiser, none, {})
    expect(labels(nav, 'teams')).toEqual(['Opportunities', 'API tokens'])
    expect(nav.account.roles).toBe('Global community organiser')
    const both = person({ access: { ...ROLES.lead.access, organiser: true } })
    expect(links(both)).toHaveLength(1)
  })
})

describe('navFor', () => {
  beforeEach(() => setOpportunitiesOpenToChapters(true))
  afterEach(() => setOpportunitiesOpenToChapters(OPPORTUNITIES_OPEN_TO_CHAPTERS))

  it("gives a member their own work and nothing they don't hold", () => {
    const nav = navFor(ROLES.member, none, {})
    expect(titles(nav)).toEqual([null])
    expect(labels(nav, 'work')).toEqual(YOUR_WORK)
    expect(nav.tabs.map((l) => l.label)).toEqual(['Home', 'Projects', 'My tasks', 'Inbox'])
    expect(nav.more.map((s) => s.links.map((l) => l.label))).toEqual([
      ['Calls for volunteers', 'People'],
    ])
    expect(nav.account).toEqual({
      name: 'Sam Rivera',
      roles: 'United Kingdom member',
      links: [
        { href: '/volunteers/1', label: 'My profile', icon: 'people' },
        { href: '/settings', label: 'Settings', icon: 'settings' },
      ],
      canViewAs: false,
    })
  })

  it('gives an applicant Home, Inbox and their settings only', () => {
    const nav = navFor(ROLES.applicant, { teams: [{ id: 3, name: 'Comms', role: 'member' }] }, {})
    expect(titles(nav)).toEqual([null])
    expect(labels(nav, 'work')).toEqual(['Home', 'Inbox'])
    expect(nav.tabs.map((l) => l.label)).toEqual(['Home', 'Inbox'])
    expect(nav.more).toEqual([])
    expect(nav.account.links.map((l) => l.label)).toEqual(['Settings'])
    expect(nav.account.roles).toBe('Applicant')
  })

  it('keeps Calls from a member whose email is unconfirmed, as its page does', () => {
    const nav = navFor(person({ emailConfirmed: false }), none, {})
    expect(labels(nav, 'work')).not.toContain('Calls for volunteers')
  })

  it("lists a member's teams, and the manage page of those they lead or deputise", () => {
    const nav = navFor(
      ROLES.member,
      {
        teams: [
          { id: 3, name: 'Comms team', role: 'leader' },
          { id: 4, name: 'Design team', role: 'member' },
          { id: 5, name: 'Policy team', role: 'deputy' },
        ],
        joinRequests: { 3: 2, 5: 1 },
      },
      {},
    )
    expect(titles(nav)).toEqual([null, 'Your teams and groups'])
    const [comms, design, policy] = nav.sections[1].links
    expect(policy).toMatchObject({ note: 'Deputy' })
    expect(policy.children).toEqual([
      { href: '/admin/teams/5', label: 'Members and requests', count: 1 },
    ])
    expect(comms).toMatchObject({ href: '/teams/3', label: 'Comms team', note: 'Leader' })
    expect(comms.children).toEqual([
      { href: '/admin/teams/3', label: 'Members and requests', count: 2 },
    ])
    expect(design).toMatchObject({ href: '/teams/4', note: undefined, children: undefined })
    expect(nav.moreWaiting).toBe(true)
  })

  it('counts no join requests until they have loaded', () => {
    const nav = navFor(ROLES.member, { teams: [{ id: 3, name: 'Comms', role: 'leader' }] }, {})
    expect(nav.sections[1].links[0].children?.[0].count).toBe(0)
    expect(nav.moreWaiting).toBe(false)
  })

  it('offers Global Onboarding to its team, with their place on it', () => {
    const nav = navFor(ROLES.onboarding, none, {})
    expect(nav.sections[1].links).toEqual([
      { href: '/onboarding', label: 'Global Onboarding', icon: 'onboarding', note: 'Member' },
    ])
    expect(navFor(person({ onboardingRole: 'LEAD' }), none, {}).sections[1].links[0].note).toBe(
      'Lead',
    )
    expect(navFor(person({ onboardingRole: 'DEPUTY' }), none, {}).sections[1].links[0].note).toBe(
      'Deputy',
    )
  })

  it("links a member to their local group's people, and an applicant to none", () => {
    const nav = navFor(person({ localGroup: 'North & East London', localGroupId: 5 }), none, {})
    expect(nav.sections[1].links).toEqual([
      {
        href: '/volunteers?groupId=5',
        label: 'North & East London local group',
        icon: 'group',
      },
    ])
    const applicant = navFor(
      person({ approvalStatus: 'pending', localGroup: 'North & East London', localGroupId: 5 }),
      none,
      {},
    )
    expect(titles(applicant)).toEqual([null])
    // A name that says it is a group already is not told so twice.
    expect(
      navFor(person({ localGroup: 'Bristol Group', localGroupId: 6 }), none, {}).sections[1]
        .links[0].label,
    ).toBe('Bristol Group')
  })

  it('gives a coordinator the calls they sent', () => {
    const nav = navFor(ROLES.coordinator, none, {})
    expect(labels(nav, 'teams')).toEqual(['Calls you sent'])
    expect(nav.account.roles).toBe('Coordinator')
  })

  it.each([
    ['lead', 'United Kingdom lead'],
    ['deputy', 'United Kingdom deputy'],
  ] as const)("names a %s's section after their chapter", (role, roles) => {
    const counts: NavCounts = {
      admin: { pendingApplications: 4, pendingTriage: 2, possibleDuplicates: 9, openBugReports: 9 },
    }
    const nav = navFor(ROLES[role], none, counts)
    expect(titles(nav)).toEqual([null, 'United Kingdom Lead & Deputies'])
    expect(nav.sections.map((s) => s.staffOnly)).toEqual([false, true])
    expect(labels(nav, 'chapter')).toEqual(CHAPTER_LINKS)
    const links = nav.sections[1].links
    expect(links.find((l) => l.label === 'Members and deputies')?.href).toBe('/admin/chapters/7')
    expect(links.find((l) => l.label === 'Applications')?.count).toBe(4)
    expect(links.find((l) => l.label === 'Proposals to triage')?.count).toBe(2)
    expect(links.find((l) => l.label === 'Chapter projects')?.children?.map((l) => l.href)).toEqual(
      ['/templates', '/projects/gantt', '/admin/project-locations'],
    )
    expect(nav.account.roles).toBe(roles)
    expect(nav.account.canViewAs).toBe(true)
    expect(nav.moreWaiting).toBe(true)
  })

  it('gives a staff role without a chapter no chapter section', () => {
    const nav = navFor(person({ chapter: null, access: { ...NO_ACCESS, role: 'LEAD' } }), none, {})
    expect(titles(nav)).toEqual([null])
    expect(nav.account.roles).toBe('Member')
  })

  it('gives a global admin all chapters and the platform, which starts folded', () => {
    const counts: NavCounts = {
      inbox: { waiting: 3, updates: true },
      admin: { pendingApplications: 0, pendingTriage: 0, possibleDuplicates: 1, openBugReports: 5 },
    }
    const nav = navFor(ROLES.globalAdmin, none, counts)
    expect(titles(nav)).toEqual([null, 'Your teams and groups', 'Global Admins', 'Platform'])
    expect(nav.sections.map((s) => s.staffOnly)).toEqual([false, false, true, true])
    expect(labels(nav, 'teams')).toEqual(['Global Onboarding', 'Calls you sent'])
    expect(nav.sections[1].links[0].note).toBeUndefined()
    expect(labels(nav, 'chapter')).toEqual(
      CHAPTER_LINKS.map((l) => (l === 'Members and deputies' ? 'Chapters, leads and deputies' : l)),
    )
    const platform = nav.sections[3]
    expect(platform.startsCollapsed).toBe(true)
    expect(platform.links.find((l) => l.label === 'Possible duplicates')?.count).toBe(1)
    expect(platform.links.find((l) => l.label === 'Bug reports')?.count).toBe(5)
    expect(platform.links.find((l) => l.label === 'Storybook')?.external).toBe(true)
    expect(nav.tabs.find((l) => l.label === 'Inbox')).toMatchObject({ count: 3, dot: true })
    expect(nav.account.roles).toBe('Global admin')
    expect(nav.moreWaiting).toBe(true)
  })

  it('gives an admin viewing as a volunteer what a volunteer has, and the way back', () => {
    const nav = navFor(ROLES.adminAsVolunteer, none, {})
    expect(titles(nav)).toEqual([null])
    expect(nav.account.roles).toBe('Viewing as a volunteer')
    expect(nav.account.canViewAs).toBe(true)
  })

  it('gives a pool member a role line without a chapter', () => {
    expect(navFor(person({ chapter: null }), none, {}).account.roles).toBe('Member')
  })
})

describe('currentHref', () => {
  const lead = navFor(ROLES.lead, { teams: [{ id: 3, name: 'Comms', role: 'leader' }] }, {})
  const member = navFor(ROLES.member, none, {})

  it.each([
    [member, '/dashboard', '/dashboard'],
    [member, '/inbox/messages/4', '/inbox'],
    [member, '/projects/12/tasks/3', '/projects'],
    [member, '/suggest/new', '/projects'],
    [member, '/quick-tasks/2', '/tasks'],
    [member, '/teams/9', '/volunteers'],
    [member, '/suggest-team', '/volunteers'],
    [member, '/volunteers/1', '/volunteers/1'],
    [member, '/projects/gantt', '/projects'],
    [lead, '/projects/gantt', '/projects/gantt'],
    [lead, '/templates/new', '/templates'],
    [lead, '/teams/3', '/teams/3'],
    [lead, '/admin/teams/3', '/admin/teams/3'],
    [lead, '/admin/teams/5', '/admin/teams'],
    [lead, '/admin', '/admin'],
    [lead, '/admin/volunteers/8', '/admin/chapters/7'],
    [lead, '/admin/applications/2', '/admin/applications'],
    [member, '/admin', null],
    [member, '/dashboard/extra', null],
    [member, '/privacy', null],
  ])('finds the link standing for a path', (nav, path, href) => {
    expect(currentHref(nav, path)).toBe(href)
  })

  it('never takes an external link for the current page', () => {
    const admin = navFor(ROLES.globalAdmin, none, {})
    expect(currentHref(admin, '/admin/storybook/view/')).toBe(null)
  })

  it('lists children and account links among all links', () => {
    expect(allLinks(lead).map((l) => l.href)).toEqual(
      expect.arrayContaining(['/admin/teams/3', '/templates', '/settings']),
    )
  })
})
