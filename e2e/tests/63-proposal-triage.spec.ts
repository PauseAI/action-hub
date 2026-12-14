import { test, expect, getAlert, readAdminToken } from '../fixtures'
import { fake } from '../fake'
import { createApiClient } from '../client'
import { proposeProject } from '../actions/projects'
import { selectFilterDropdown } from '../actions/ui'

/** A team in the given chapter, made by the admin. */
async function createTeamIn(baseUrl: string, chapterId: number | null) {
  const adminApi = createApiClient(baseUrl, readAdminToken(baseUrl))
  const name = fake.teamName()
  const made = await adminApi.admin.teams.create({
    body: { name, description: null, lumaUrl: null, docUrl: null },
  })
  const { id } = made.body as { id: number }
  await adminApi.admin.teams.setChapter({ body: { id, chapterId } })
  return { id, name, adminApi }
}

test.describe('Proposal triage', () => {
  test('a volunteer proposes without priority, type or team; the reviewer sets them on approval', async ({
    adminPage,
    volunteer,
    baseUrl,
    snap,
  }) => {
    await volunteer.page.goto(`${baseUrl}/suggest/new`)
    await expect(volunteer.page.getByLabel('Project title')).toBeVisible({ timeout: 10_000 })
    await expect(
      volunteer.page.getByRole('button', {
        name: 'Select whether the project happens online or in person',
      }),
    ).toBeVisible()
    for (const name of ['Select priority', 'Select project type', 'Select team']) {
      await expect(volunteer.page.getByRole('button', { name })).toHaveCount(0)
    }
    await snap(volunteer.page, 'proposal form')

    const title = fake.projectTitle()
    const projectId = await proposeProject(baseUrl, volunteer.page, title, 'Triage this idea')
    const adminApi = createApiClient(baseUrl, readAdminToken(baseUrl))
    const proposed = (await adminApi.projects.getById({ id: projectId })).body as {
      nationalChapterId: number | null
    }
    const team = await createTeamIn(baseUrl, proposed.nationalChapterId)

    await adminPage.goto(`${baseUrl}/projects/${projectId}`)
    await expect(adminPage.getByRole('heading', { level: 2, name: 'Review project' })).toBeVisible({
      timeout: 10_000,
    })
    await selectFilterDropdown(adminPage, 'Select priority', 'High - Urgent / time-sensitive')
    await selectFilterDropdown(adminPage, 'Select team', team.name)
    await snap(adminPage, 'review with priority and team')
    await adminPage.getByRole('button', { name: 'Submit review' }).click()
    await expect(getAlert(adminPage)).toContainText('Project approved!', { timeout: 10_000 })

    const approved = (await adminApi.projects.getById({ id: projectId })).body as {
      urgency: string
      teamId: number | null
    }
    expect(approved).toMatchObject({ urgency: 'high', teamId: team.id })
  })

  test('a team leader starts a project from their team page, in their team', async ({
    volunteer,
    baseUrl,
    snap,
  }) => {
    await volunteer.page.goto(baseUrl)
    const token = await volunteer.page.evaluate(() => localStorage.getItem('authToken'))
    const me = (await createApiClient(baseUrl, token as string).auth.me()).body as {
      id: number
      nationalChapterId: number | null
    }
    const team = await createTeamIn(baseUrl, me.nationalChapterId)
    const assigned = await team.adminApi.teams.assignMember({
      body: { teamId: team.id, volunteerId: me.id, role: 'leader' },
    })
    expect(assigned.status).toBe(200)

    await volunteer.page.goto(`${baseUrl}/teams/${team.id}`)
    await volunteer.page.getByRole('link', { name: 'New project for this team' }).click()
    await expect(volunteer.page.getByRole('button', { name: 'Select team' })).toContainText(
      team.name,
      { timeout: 10_000 },
    )
    await expect(volunteer.page.getByRole('button', { name: 'Select priority' })).toHaveCount(0)
    await snap(volunteer.page, 'team leader proposal form')
  })
})
