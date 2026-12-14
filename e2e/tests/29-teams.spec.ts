import { test, expect, readAdminToken, createApprovedVolunteer, signedInPage } from '../fixtures'
import { fake } from '../fake'
import { createApiClient } from '../client'
import {
  suggestTeam,
  navigateToAdminTeams,
  navigateToAdminTeamDetail,
  adminReviewTeamSuggestion,
  applyToJoinTeam,
  leaveTeam,
  adminAssignMemberDirectly,
  changeMemberRole,
  adminRemoveMember,
  adminReviewJoinRequest,
} from '../actions/teams'
import { adminCreateProjectViaApi } from '../actions/projects'

interface TeamMemberBody {
  id: number
  name: string
  role: 'member' | 'leader' | 'deputy'
}
interface TeamBody {
  id: number
  name: string
  members: TeamMemberBody[]
}

function adminApi(baseUrl: string) {
  return createApiClient(baseUrl, readAdminToken(baseUrl))
}

async function getTeamByName(baseUrl: string, name: string): Promise<TeamBody> {
  const result = await adminApi(baseUrl).admin.teams.list()
  if (result.status !== 200) throw new Error(`Failed to list teams: ${JSON.stringify(result.body)}`)
  const team = (result.body as { teams: TeamBody[] }).teams.find((t) => t.name === name)
  if (!team) throw new Error(`Team not found: ${name}`)
  return team
}

async function createTeamViaApi(baseUrl: string, name: string): Promise<TeamBody> {
  const created = await adminApi(baseUrl).admin.teams.create({
    body: { name, description: null, lumaUrl: null, docUrl: null },
  })
  if (created.status !== 200)
    throw new Error(`Team creation failed: ${JSON.stringify(created.body)}`)
  return getTeamByName(baseUrl, name)
}

async function volunteerToken(
  baseUrl: string,
  page: import('@playwright/test').Page,
): Promise<string> {
  // Reading localStorage throws on about:blank (no navigation yet) — make sure the page
  // has actually loaded the app's origin first.
  if (!page.url().startsWith(baseUrl)) {
    await page.goto(baseUrl)
  }
  const token = await page.evaluate(() => localStorage.getItem('authToken'))
  if (!token) throw new Error('Volunteer has no auth token in localStorage')
  return token
}

async function getMyId(baseUrl: string, token: string): Promise<number> {
  const result = await createApiClient(baseUrl, token).auth.me()
  if (result.status !== 200) throw new Error(`auth.me failed: ${JSON.stringify(result.body)}`)
  return (result.body as { id: number }).id
}

test.describe('Teams', () => {
  test('Volunteer suggests a team and sees it pending', async ({ volunteer, baseUrl }) => {
    const teamName = fake.teamName()
    await suggestTeam(baseUrl, volunteer.page, teamName, 'We do the things')

    const item = volunteer.page.getByRole('article').filter({ hasText: teamName })
    await expect(item).toBeVisible({ timeout: 10_000 })
    await expect(item).toContainText('Applied')
  })

  test('Admin accepts a suggestion; suggester becomes leader by default', async ({
    volunteer,
    adminPage,
    baseUrl,
  }) => {
    const teamName = fake.teamName()
    await suggestTeam(baseUrl, volunteer.page, teamName)

    const token = await volunteerToken(baseUrl, volunteer.page)
    const suggesterId = await getMyId(baseUrl, token)

    await navigateToAdminTeams(baseUrl, adminPage)
    await adminReviewTeamSuggestion(adminPage, teamName, 'accept')

    const team = await getTeamByName(baseUrl, teamName)
    expect(team.members).toHaveLength(1)
    expect(team.members[0]).toMatchObject({ id: suggesterId, role: 'leader' })
  })

  test('Admin accepts a suggestion but assigns a different volunteer as leader', async ({
    volunteer,
    adminPage,
    baseUrl,
  }) => {
    const teamName = fake.teamName()
    await suggestTeam(baseUrl, volunteer.page, teamName)
    const chosenLeader = await createApprovedVolunteer(baseUrl)

    await navigateToAdminTeams(baseUrl, adminPage)
    await adminReviewTeamSuggestion(adminPage, teamName, 'accept', {
      leaderName: chosenLeader.name,
    })

    const team = await getTeamByName(baseUrl, teamName)
    expect(team.members).toHaveLength(1)
    expect(team.members[0]).toMatchObject({ id: chosenLeader.id, role: 'leader' })
  })

  test('Admin merges a team suggestion into an existing team', async ({
    volunteer,
    adminPage,
    baseUrl,
  }) => {
    const existingTeamName = fake.teamName()
    await createTeamViaApi(baseUrl, existingTeamName)

    const suggestedName = fake.teamName()
    await suggestTeam(baseUrl, volunteer.page, suggestedName)
    const token = await volunteerToken(baseUrl, volunteer.page)
    const suggesterId = await getMyId(baseUrl, token)

    await navigateToAdminTeams(baseUrl, adminPage)
    await adminReviewTeamSuggestion(adminPage, suggestedName, 'merge', {
      mergeTarget: existingTeamName,
    })

    // Merging doesn't create a second team under the suggested name, and the suggester
    // ends up a (regular, non-leader) member of the team they were merged into.
    await expect(async () => {
      const result = await adminApi(baseUrl).admin.teams.list()
      const teams = (result.body as { teams: TeamBody[] }).teams
      const names = teams.map((t) => t.name)
      expect(names).not.toContain(suggestedName)
      const existing = teams.find((t) => t.name === existingTeamName)
      expect(existing?.members.find((m) => m.id === suggesterId)?.role).toBe('member')
    }).toPass({ timeout: 10_000 })
  })

  test('Admin declines a team suggestion', async ({ volunteer, adminPage, baseUrl }) => {
    const teamName = fake.teamName()
    await suggestTeam(baseUrl, volunteer.page, teamName)

    await navigateToAdminTeams(baseUrl, adminPage)
    await adminReviewTeamSuggestion(adminPage, teamName, 'decline', {
      adminNotes: 'Not right now',
    })

    const item = volunteer.page.getByRole('article').filter({ hasText: teamName })
    await volunteer.page.goto(`${baseUrl}/suggest-team`)
    await expect(item).toContainText('Declined', { timeout: 10_000 })
  })

  test('Volunteer applies to join a team; admin accepts and they become a member', async ({
    volunteer,
    adminPage,
    baseUrl,
  }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)

    await applyToJoinTeam(baseUrl, volunteer.page, teamName)
    const pendingCard = volunteer.page.getByRole('article').filter({ hasText: teamName })
    await expect(pendingCard.getByRole('button', { name: 'Application pending' })).toBeVisible({
      timeout: 10_000,
    })

    await navigateToAdminTeamDetail(baseUrl, adminPage, team.id)
    await adminReviewJoinRequest(adminPage, volunteer.name, 'accept')

    await volunteer.page.goto(`${baseUrl}/teams`)
    const memberCard = volunteer.page.getByRole('article').filter({ hasText: teamName })
    await expect(memberCard.getByRole('link', { name: 'View team' })).toBeVisible({
      timeout: 10_000,
    })
  })

  test('Volunteer applies to join a team; admin declines and they can re-apply', async ({
    volunteer,
    adminPage,
    baseUrl,
  }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)

    await applyToJoinTeam(baseUrl, volunteer.page, teamName)

    await navigateToAdminTeamDetail(baseUrl, adminPage, team.id)
    await adminReviewJoinRequest(adminPage, volunteer.name, 'decline')

    await volunteer.page.goto(`${baseUrl}/teams`)
    const card = volunteer.page.getByRole('article').filter({ hasText: teamName })
    await expect(card.getByRole('button', { name: 'Apply to join' })).toBeVisible({
      timeout: 10_000,
    })
  })

  test('Volunteer leaves a team', async ({ volunteer, baseUrl }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)

    const token = await volunteerToken(baseUrl, volunteer.page)
    const myId = await getMyId(baseUrl, token)
    const assignResult = await adminApi(baseUrl).teams.assignMember({
      body: { teamId: team.id, volunteerId: myId },
    })
    if (assignResult.status !== 200)
      throw new Error(`assignMember failed: ${JSON.stringify(assignResult.body)}`)

    await leaveTeam(baseUrl, volunteer.page, teamName)

    await volunteer.page.goto(`${baseUrl}/teams`)
    const card = volunteer.page.getByRole('article').filter({ hasText: teamName })
    await expect(card.getByRole('button', { name: 'Apply to join' })).toBeVisible({
      timeout: 10_000,
    })
  })

  test('Admin assigns a volunteer directly to a team, bypassing the application flow', async ({
    adminPage,
    baseUrl,
  }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)
    const recruit = await createApprovedVolunteer(baseUrl)

    await navigateToAdminTeamDetail(baseUrl, adminPage, team.id)
    await adminAssignMemberDirectly(adminPage, recruit.name)

    await expect(adminPage.getByText(recruit.name)).toBeVisible({ timeout: 10_000 })
    const updated = await getTeamByName(baseUrl, teamName)
    expect(updated.members.map((m) => m.id)).toContain(recruit.id)
  })

  test('Admin makes a member leader, and the leader makes another member a deputy', async ({
    adminPage,
    volunteer,
    baseUrl,
    snap,
  }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)
    const leaderId = await getMyId(baseUrl, await volunteerToken(baseUrl, volunteer.page))
    const member = await createApprovedVolunteer(baseUrl)
    for (const volunteerId of [leaderId, member.id]) {
      await adminApi(baseUrl).teams.assignMember({ body: { teamId: team.id, volunteerId } })
    }

    await navigateToAdminTeamDetail(baseUrl, adminPage, team.id)
    await expect(adminPage.getByText('This team has no leader.', { exact: false })).toBeVisible()
    await changeMemberRole(adminPage, volunteer.name, 'Make leader')
    await expect(adminPage.getByText('Leader set')).toBeVisible()

    await navigateToAdminTeamDetail(baseUrl, volunteer.page, team.id)
    await expect(volunteer.page.getByRole('button', { name: 'Make leader' })).toHaveCount(0)
    await changeMemberRole(volunteer.page, member.name, 'Make deputy')
    await expect(volunteer.page.getByText('Made a deputy')).toBeVisible()
    await snap(volunteer.page, 'leader has appointed a deputy')
    const updated = await getTeamByName(baseUrl, teamName)
    expect(updated.members.find((m) => m.id === member.id)?.role).toBe('deputy')
    expect(updated.members.find((m) => m.id === leaderId)?.role).toBe('leader')
  })

  test('A team leader invites someone by email, who joins the team and project on confirming', async ({
    volunteer,
    adminPage,
    browser,
    baseUrl,
    snap,
  }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)
    const leaderId = await getMyId(baseUrl, await volunteerToken(baseUrl, volunteer.page))
    await adminApi(baseUrl).admin.teams.setLeader({
      body: { teamId: team.id, volunteerId: leaderId },
    })
    const projectTitle = fake.projectTitle()
    const projectId = await adminCreateProjectViaApi(baseUrl, projectTitle, fake.note(), {
      teamId: team.id,
    })
    const invitee = fake.person()

    const { page } = volunteer
    await navigateToAdminTeamDetail(baseUrl, page, team.id)
    const invites = page.getByRole('region', { name: 'Invite by email' })
    await invites.getByLabel('Email addresses').fill(`${invitee.name} <${invitee.email}>`)
    await invites.getByRole('button', { name: 'Project to add them to' }).click()
    await page.getByRole('option', { name: projectTitle }).click()
    await snap(page, 'invite form filled')
    await invites.getByRole('button', { name: 'Invite', exact: true }).click()
    await expect(page.getByText('Invited 1 address')).toBeVisible({ timeout: 10_000 })
    await expect(invites.getByText(invitee.email)).toBeVisible()

    // They sign up with the invited address, then follow the confirmation link.
    const signup = await createApiClient(baseUrl).auth.signup({
      body: {
        name: invitee.name,
        email: invitee.email,
        password: 'testpassword1',
        bio: 'e2e test bio, at least twenty characters long',
        country: 'UK',
        availabilityHoursPerWeek: 5,
        applicationMessage: 'e2e test application message',
      },
    })
    expect(signup.status).toBe(200)
    const { token, emailVerificationToken } = signup.body as {
      token: string
      emailVerificationToken: string
    }
    const inviteePage = await signedInPage(browser, token)
    try {
      await inviteePage.goto(`${baseUrl}/verify-email?token=${emailVerificationToken}`)
      const go = inviteePage.getByRole('link', { name: 'Go to the project' })
      await expect(go).toBeVisible({ timeout: 10_000 })
      await snap(inviteePage, 'invitee confirmed and let in')
      await go.click()
      await inviteePage.waitForURL(`${baseUrl}/projects/${projectId}`)
      await expect(inviteePage.getByRole('heading', { level: 1, name: projectTitle })).toBeVisible({
        timeout: 10_000,
      })
    } finally {
      await inviteePage.context().close()
    }
    const updated = await getTeamByName(baseUrl, teamName)
    expect(updated.members.map((m) => m.name)).toContain(invitee.name)

    // Staff see they came in by invite, not as an applicant.
    await adminPage.goto(`${baseUrl}/admin/applications`)
    await adminPage.getByRole('button', { name: /Approved by a team invite/ }).click()
    const card = adminPage.getByRole('article').filter({ hasText: invitee.name })
    await expect(card).toContainText(`Invited by ${volunteer.name} (${teamName})`)
    await snap(adminPage, 'applications list shows who an invite approved')
  })

  test('Someone already on Action Hub accepts a team invite; a leader withdraws another', async ({
    volunteer,
    browser,
    baseUrl,
    snap,
  }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)
    const leaderId = await getMyId(baseUrl, await volunteerToken(baseUrl, volunteer.page))
    await adminApi(baseUrl).admin.teams.setLeader({
      body: { teamId: team.id, volunteerId: leaderId },
    })
    const existing = await createApprovedVolunteer(baseUrl)
    const stranger = fake.person()

    const { page } = volunteer
    await navigateToAdminTeamDetail(baseUrl, page, team.id)
    const invites = page.getByRole('region', { name: 'Invite by email' })
    await invites.getByLabel('Email addresses').fill(`${existing.email}, ${stranger.email}`)
    await invites.getByRole('button', { name: 'Invite', exact: true }).click()
    await expect(page.getByText('Invited 2 addresses')).toBeVisible({ timeout: 10_000 })
    const strangerRow = invites.getByRole('listitem').filter({ hasText: stranger.email })
    await strangerRow.getByRole('button', { name: 'Withdraw' }).click()
    await expect(page.getByText(`Invite to ${stranger.email} withdrawn`)).toBeVisible()
    await expect(strangerRow).toHaveCount(0)

    const existingPage = await signedInPage(browser, existing.token)
    try {
      await existingPage.goto(`${baseUrl}/teams/${team.id}`)
      const banner = existingPage.getByRole('region', { name: 'Your invite' })
      await expect(banner).toBeVisible({ timeout: 10_000 })
      await snap(existingPage, 'invite waiting on the team page')
      await banner.getByRole('button', { name: 'Join team' }).click()
      await expect(existingPage.getByText("You've joined the team")).toBeVisible({
        timeout: 10_000,
      })
      await expect(banner).toHaveCount(0)
    } finally {
      await existingPage.context().close()
    }
    const updated = await getTeamByName(baseUrl, teamName)
    expect(updated.members.map((m) => m.id)).toContain(existing.id)
  })

  test('Admin removes a member from a team', async ({ adminPage, baseUrl }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)
    const member = await createApprovedVolunteer(baseUrl)
    await adminApi(baseUrl).teams.assignMember({
      body: { teamId: team.id, volunteerId: member.id },
    })

    await navigateToAdminTeamDetail(baseUrl, adminPage, team.id)
    await adminRemoveMember(adminPage, member.name)

    await expect(async () => {
      const updated = await getTeamByName(baseUrl, teamName)
      expect(updated.members.map((m) => m.id)).not.toContain(member.id)
    }).toPass({ timeout: 10_000 })
  })

  test('The team named on a project links to the team page', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    const teamName = fake.teamName()
    const team = await createTeamViaApi(baseUrl, teamName)
    const projectId = await adminCreateProjectViaApi(baseUrl, fake.projectTitle(), fake.note(), {
      teamId: team.id,
    })

    await adminPage.goto(`${baseUrl}/projects/${projectId}`)
    const teamLink = adminPage.getByRole('link', { name: teamName })
    await expect(teamLink).toBeVisible()
    await snap(adminPage, 'project names its team')
    await teamLink.click()

    await adminPage.waitForURL(`${baseUrl}/teams/${team.id}`)
    await expect(adminPage.getByRole('heading', { level: 1, name: teamName })).toBeVisible()
  })
})
