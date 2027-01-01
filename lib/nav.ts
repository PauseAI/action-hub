/**
 * The app's navigation, built from what the signed-in person holds: their own work first, then
 * their teams, then the chapter they run, then (global admins only) the platform. Pure, so a
 * test can check every link against the gate of the page it opens (lib/nav-parity.test.ts).
 */
import type { ChapterAccess } from '@/lib/chapter-access'
import {
  isApprovedMember,
  isConfirmedMember,
  isGlobalAdminUser,
  isStaffUser,
} from '@/lib/hooks/auth'
import { mayUseOpportunities } from '@/lib/opportunities-launch'
import { canSendCalls } from '@/lib/permissions'
import { runsTeam, TEAM_ROLE_NAMES, type TeamRole } from '@/lib/team-access'

export type NavIcon =
  | 'home'
  | 'inbox'
  | 'tasks'
  | 'projects'
  | 'calls'
  | 'people'
  | 'team'
  | 'onboarding'
  | 'sent'
  | 'overview'
  | 'opportunities'
  | 'applications'
  | 'triage'
  | 'chapter'
  | 'moves'
  | 'group'
  | 'roles'
  | 'shield'
  | 'duplicates'
  | 'actions'
  | 'skills'
  | 'bug'
  | 'outreach'
  | 'settings'
  | 'clock'
  | 'key'
  | 'book'
  | 'unconfirmed'

export type NavLink = {
  href: string
  label: string
  icon?: NavIcon
  /** What waits there, shown as a number; zero shows nothing. */
  count?: number
  /** Something new there that needs nothing doing: a dot rather than a number. */
  dot?: boolean
  /** A role beside the label, such as "Leader". */
  note?: string
  /** Served outside the app's own pages, so a plain link. */
  external?: boolean
  /** Other paths this link stands for when working out which link is current. */
  covers?: string[]
  children?: NavLink[]
}

export type NavSectionId = 'work' | 'teams' | 'chapter' | 'platform'

export type NavSection = {
  id: NavSectionId
  /** Null for the person's own work, which leads without a heading. */
  title: string | null
  /** Collapsed until the person opens it. */
  startsCollapsed: boolean
  /** Only staff see it, so it is set apart and says so. */
  staffOnly: boolean
  links: NavLink[]
}

export type NavUser = {
  id: number
  name: string
  isAdmin: boolean
  approvalStatus: string
  emailConfirmed: boolean
  viewingAsVolunteer: boolean
  chapter: { id: number; name: string } | null
  access: ChapterAccess
  onboardingRole?: 'LEAD' | 'DEPUTY' | 'MEMBER' | null
  /** Their local group, if they have one. */
  localGroup: string | null
  localGroupId: number | null
}

export type NavTeam = { id: number; name: string; role: TeamRole }

export type NavMemberships = {
  teams: NavTeam[]
  /** Pending join requests, by the id of a team the person leads. */
  joinRequests?: Record<number, number>
}

export type NavCounts = {
  /** Things to act on and messages to read; `updates` when only news is unread. */
  inbox?: { waiting: number; updates: boolean }
  admin?: {
    pendingApplications: number
    pendingTriage: number
    possibleDuplicates: number
    openBugReports: number
  }
}

export type Nav = {
  sections: NavSection[]
  /** The phone's tab bar, before More. */
  tabs: NavLink[]
  /** What More opens on a phone: the sections without the tabs' links. */
  more: NavSection[]
  /** Whether something behind More is waiting, for the dot on its tab. */
  moreWaiting: boolean
  account: {
    name: string
    /** What they hold, such as "United Kingdom lead". */
    roles: string
    links: NavLink[]
    /** Staff may switch to seeing the site as a volunteer does, and back. */
    canViewAs: boolean
  }
}

const ONBOARDING_ROLE_NAMES = { LEAD: 'Lead', DEPUTY: 'Deputy', MEMBER: 'Member' } as const

function rolesLine(user: NavUser, member: boolean, coordinates: boolean): string {
  if (user.viewingAsVolunteer) return 'Viewing as a volunteer'
  if (user.access.globalAdmin) return 'Global admin'
  const chapter = user.chapter?.name
  if (chapter && user.access.role === 'LEAD') return `${chapter} lead`
  if (chapter && user.access.role === 'DEPUTY') return `${chapter} deputy`
  if (user.access.organiser) return 'Global community organiser'
  if (coordinates) return 'Coordinator'
  if (!member) return 'Applicant'
  return chapter ? `${chapter} member` : 'Member'
}

function workSection(user: NavUser, counts: NavCounts, member: boolean): NavSection {
  const inbox: NavLink = {
    href: '/inbox',
    label: 'Inbox',
    icon: 'inbox',
    count: counts.inbox?.waiting ?? 0,
    dot: counts.inbox?.updates ?? false,
  }
  const links: NavLink[] = [{ href: '/dashboard', label: 'Home', icon: 'home' }, inbox]
  if (member) {
    links.push(
      { href: '/tasks', label: 'My tasks', icon: 'tasks', covers: ['/quick-tasks'] },
      { href: '/projects', label: 'Projects', icon: 'projects', covers: ['/suggest'] },
    )
  }
  if (isConfirmedMember(user))
    links.push({ href: '/calls', label: 'Calls for volunteers', icon: 'calls' })
  if (member) {
    links.push({
      href: '/volunteers',
      label: 'People',
      icon: 'people',
      covers: ['/teams', '/suggest-team', '/suggest-local-group'],
    })
  }
  return { id: 'work', title: null, startsCollapsed: false, staffOnly: false, links }
}

const OPPORTUNITIES: NavLink = {
  href: '/opportunities',
  label: 'Opportunities',
  icon: 'opportunities',
}

const API_TOKENS: NavLink = { href: '/admin/api-tokens', label: 'API tokens', icon: 'key' }

function teamsSection(
  user: NavUser,
  memberships: NavMemberships,
  member: boolean,
  coordinates: boolean,
): NavSection | null {
  const links: NavLink[] = []
  // Whoever has the staff section finds it there.
  if (user.access.organiser && !isStaffUser(user)) links.push(OPPORTUNITIES)
  if (user.access.organiser && !user.access.globalAdmin) links.push(API_TOKENS)
  if (user.onboardingRole || user.access.globalAdmin) {
    links.push({
      href: '/onboarding',
      label: 'Global Onboarding',
      icon: 'onboarding',
      note: user.onboardingRole ? ONBOARDING_ROLE_NAMES[user.onboardingRole] : undefined,
    })
  }
  for (const team of member ? memberships.teams : []) {
    const runs = runsTeam(team.role)
    links.push({
      href: `/teams/${team.id}`,
      label: team.name,
      icon: 'team',
      note: runs ? TEAM_ROLE_NAMES[team.role] : undefined,
      children: runs
        ? [
            {
              href: `/admin/teams/${team.id}`,
              label: 'Members and requests',
              count: memberships.joinRequests?.[team.id] ?? 0,
            },
          ]
        : undefined,
    })
  }
  if (member && user.localGroupId && user.localGroup) {
    // A group has no page of its own; the directory lists its members.
    links.push({
      href: `/volunteers?groupId=${user.localGroupId}`,
      label: /group$/i.test(user.localGroup) ? user.localGroup : `${user.localGroup} local group`,
      icon: 'group',
    })
  }
  if (coordinates) links.push({ href: '/coordinate', label: 'Calls you sent', icon: 'sent' })
  if (links.length === 0) return null
  return {
    id: 'teams',
    title: 'Your teams and groups',
    startsCollapsed: false,
    staffOnly: false,
    links,
  }
}

function chapterSection(user: NavUser, counts: NavCounts): NavSection | null {
  const { access, chapter } = user
  const global = access.globalAdmin
  // A lead or deputy runs their own chapter; a global admin runs them all.
  const own = access.role ? chapter : null
  if (!global && !own) return null
  const admin = counts.admin
  const people: NavLink =
    !own || global
      ? {
          href: '/admin/chapters',
          label: 'Chapters, leads and deputies',
          icon: 'chapter',
          covers: ['/admin/volunteers'],
        }
      : {
          href: `/admin/chapters/${own.id}`,
          label: 'Members and deputies',
          icon: 'chapter',
          covers: ['/admin/volunteers'],
        }
  return {
    id: 'chapter',
    title: !own || global ? 'Global Admins' : `${own.name} Lead & Deputies`,
    startsCollapsed: false,
    staffOnly: true,
    links: [
      { href: '/admin', label: 'Overview', icon: 'overview' },
      ...(mayUseOpportunities(user) ? [OPPORTUNITIES] : []),
      {
        href: '/admin/applications',
        label: 'Applications',
        icon: 'applications',
        count: admin?.pendingApplications ?? 0,
      },
      {
        href: '/admin/triage',
        label: 'Proposals to triage',
        icon: 'triage',
        count: admin?.pendingTriage ?? 0,
      },
      {
        href: '/admin/projects',
        label: 'Chapter projects',
        icon: 'projects',
        children: [
          { href: '/templates', label: 'Templates' },
          { href: '/projects/gantt', label: 'Timeline' },
          { href: '/admin/project-locations', label: 'Online or in person' },
        ],
      },
      people,
      { href: '/admin/transfers', label: 'Chapter moves', icon: 'moves' },
      { href: '/admin/teams', label: 'Teams', icon: 'team' },
      { href: '/admin/local-groups', label: 'Local groups', icon: 'group' },
      { href: '/admin/roles', label: 'Roles and permissions', icon: 'roles' },
    ],
  }
}

function platformSection(user: NavUser, counts: NavCounts): NavSection | null {
  if (!isGlobalAdminUser(user)) return null
  const admin = counts.admin
  return {
    id: 'platform',
    title: 'Platform',
    startsCollapsed: true,
    staffOnly: true,
    links: [
      { href: '/admin/team', label: 'Admins and coordinators', icon: 'shield' },
      {
        href: '/admin/duplicates',
        label: 'Possible duplicates',
        icon: 'duplicates',
        count: admin?.possibleDuplicates ?? 0,
      },
      { href: '/admin/required-actions', label: 'Outstanding actions', icon: 'actions' },
      { href: '/admin/unconfirmed-emails', label: 'Unconfirmed emails', icon: 'unconfirmed' },
      { href: '/admin/skills', label: 'Skills', icon: 'skills' },
      { href: '/admin/first-steps', label: 'First steps', icon: 'tasks' },
      { href: '/admin/bugs', label: 'Bug reports', icon: 'bug', count: admin?.openBugReports ?? 0 },
      {
        href: '/admin/people-for-a-pause-protest-journalist-outreach',
        label: 'Journalist outreach',
        icon: 'outreach',
      },
      { href: '/admin/platform-settings', label: 'Platform settings', icon: 'settings' },
      { href: '/admin/email-preview', label: 'Email previews', icon: 'inbox' },
      { href: '/admin/cron-runs', label: 'Cron job runs', icon: 'clock' },
      API_TOKENS,
      { href: '/admin/storybook/view/', label: 'Storybook', icon: 'book', external: true },
    ],
  }
}

/** Whether a link, or one under it, has something waiting. */
export const waiting = (link: NavLink): boolean =>
  (link.count ?? 0) > 0 || (link.children ?? []).some(waiting)

const TAB_HREFS = ['/dashboard', '/projects', '/tasks', '/inbox']

export function navFor(user: NavUser, memberships: NavMemberships, counts: NavCounts): Nav {
  const member = isApprovedMember(user)
  const coordinates = canSendCalls(user)
  const sections = [
    workSection(user, counts, member),
    teamsSection(user, memberships, member, coordinates),
    chapterSection(user, counts),
    platformSection(user, counts),
  ].filter((s): s is NavSection => s !== null)

  const work = sections[0].links
  const tabs = TAB_HREFS.flatMap((href) => work.filter((l) => l.href === href))
  const more = sections
    .map((s) => ({ ...s, links: s.links.filter((l) => !tabs.includes(l)) }))
    .filter((s) => s.links.length > 0)

  const accountLinks: NavLink[] = member
    ? [{ href: `/volunteers/${user.id}`, label: 'My profile', icon: 'people' }]
    : []
  accountLinks.push({ href: '/settings', label: 'Settings', icon: 'settings' })

  return {
    sections,
    tabs,
    more,
    moreWaiting: more.some((s) => s.links.some(waiting)),
    account: {
      name: user.name,
      roles: rolesLine(user, member, coordinates),
      links: accountLinks,
      canViewAs: Boolean(user.isAdmin || user.access.role || user.viewingAsVolunteer),
    },
  }
}

/** Every link in `nav`, children included. */
export function allLinks(nav: Nav): NavLink[] {
  const flat = (links: NavLink[]): NavLink[] => links.flatMap((l) => [l, ...flat(l.children ?? [])])
  return [...flat(nav.sections.flatMap((s) => s.links)), ...nav.account.links]
}

const under = (path: string, base: string) => path === base || path.startsWith(`${base}/`)

/** The href of the link that stands for `pathname`: the one whose path matches most closely. */
export function currentHref(nav: Nav, pathname: string): string | null {
  let best: { href: string; length: number } | null = null
  for (const link of allLinks(nav)) {
    if (link.external) continue
    for (const base of [link.href, ...(link.covers ?? [])]) {
      // Home and Overview stand only for themselves, not for every page below them.
      const matches =
        base === '/dashboard' || base === '/admin' ? pathname === base : under(pathname, base)
      if (matches && (!best || base.length > best.length)) {
        best = { href: link.href, length: base.length }
      }
    }
  }
  return best?.href ?? null
}
