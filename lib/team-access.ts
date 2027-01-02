/**
 * Who runs a team. It has at most one leader, whom only a global admin sets or removes, and the
 * leader appoints deputies. The leader and deputies run the team: its details, join requests and
 * members. Only the leader appoints deputies, and only a global admin changes the leader. The
 * team's chapter's staff and global admins hold every power the leader does.
 *
 * Pure, so the client can make the same decisions the server does.
 */
import type { ChapterAccess } from './chapter-access'
import { canAdminChapter } from './chapter-access'

export type TeamRole = 'member' | 'leader' | 'deputy'

export const TEAM_ROLE_NAMES: Record<TeamRole, string> = {
  leader: 'Leader',
  deputy: 'Deputy',
  member: 'Member',
}

/** The roles that run a team. */
export const TEAM_RUNNER_ROLES: TeamRole[] = ['leader', 'deputy']

export const runsTeam = (role: TeamRole | null | undefined) =>
  role === 'leader' || role === 'deputy'

type Team = { nationalChapterId: number | null }

/** Edit the team, review its join requests, add and remove its members. */
export function canManageTeam(access: ChapterAccess, team: Team, role: TeamRole | null) {
  return canAdminChapter(access, team.nationalChapterId) || runsTeam(role)
}

/**
 * Read and write the team's meetings: its members, and whoever manages it. Never its whole
 * chapter, whose members are everyone who signed up in the country.
 */
export const canSeeTeamMeetings = (access: ChapterAccess, team: Team, role: TeamRole | null) =>
  role !== null || canManageTeam(access, team, role)

export function canAppointTeamDeputies(access: ChapterAccess, team: Team, role: TeamRole | null) {
  return canAdminChapter(access, team.nationalChapterId) || role === 'leader'
}

export const canSetTeamLeader = (access: ChapterAccess) => access.globalAdmin

/** How long a team invite waits for someone to confirm the address it was sent to. */
export const TEAM_INVITE_DAYS = 30
/** The most addresses one invite takes. */
export const TEAM_INVITE_MAX = 50

type InviteRef = { team: { name: string }; invitedBy: { name: string } }

/**
 * How staff see that someone came in through a team invite rather than applying: the invite that
 * approved them, or one waiting for them. Null for anyone else.
 */
export function inviteOriginLabel(person: {
  approvedViaInvite: InviteRef | null
  waitingInvite?: InviteRef | null
}): string | null {
  const { approvedViaInvite: approved, waitingInvite: waiting } = person
  if (approved) return `Invited by ${approved.invitedBy.name} (${approved.team.name})`
  if (waiting) return `Invited to ${waiting.team.name} by ${waiting.invitedBy.name}`
  return null
}
