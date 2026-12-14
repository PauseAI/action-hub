import { Client } from 'pg'
import { test, expect } from '../fixtures'
import { parallelIndexFromBaseUrl, workerDbUrl } from '../config'
import { fake } from '../fake'
import { selectFilterDropdown } from '../actions/ui'
import { adminCreateProjectViaApi, openNewProjectForm } from '../actions/projects'

test.describe('Project form: where a project happens', () => {
  test('Admin marks a project in person in a town and it persists', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    const title = fake.projectTitle()

    await adminPage.goto(`${baseUrl}/admin/projects/new`)
    await openNewProjectForm(adminPage)

    await adminPage.getByLabel('Project title').fill(title)
    await adminPage.getByLabel('Description').fill('e2e test project description')
    await selectFilterDropdown(
      adminPage,
      'Select whether the project happens online or in person',
      'In person',
    )
    await selectFilterDropdown(adminPage, 'Select where in person', 'In a town or city')
    await adminPage.getByLabel('Town or city').fill('Leeds')
    await snap(adminPage, 'in person in a town')
    await adminPage.locator('#new-task-title').fill('Initial task')
    await adminPage.getByRole('button', { name: 'Add task' }).click()
    await adminPage.waitForURL(/\/projects\/\d+\/edit/, { timeout: 15_000 })
    const id = Number(new URL(adminPage.url()).pathname.split('/')[2])
    await expect(adminPage.getByRole('button', { name: 'Edit Initial task' })).toBeVisible({
      timeout: 10_000,
    })
    await adminPage.getByRole('button', { name: 'Publish', exact: true }).click()
    await adminPage
      .getByRole('dialog')
      .getByRole('button', { name: 'Publish', exact: true })
      .click()

    await adminPage.waitForURL(`${baseUrl}/projects/${id}`, { timeout: 15_000 })
    await expect(adminPage.locator('#projectContent')).toBeVisible({ timeout: 10_000 })
    await expect(adminPage.getByText(/In person · Leeds/).first()).toBeVisible()

    await adminPage.goto(`${baseUrl}/projects/${id}/edit`)
    await expect(adminPage.getByRole('heading', { name: 'Edit Project' })).toBeVisible({
      timeout: 10_000,
    })
    await expect(adminPage.getByLabel('Select where in person')).toContainText('In a town or city')
    await expect(adminPage.getByLabel('Town or city')).toHaveValue('Leeds')
  })
})

test.describe('Online only', () => {
  test('Volunteer asks for online projects only, then sees everything once', async ({
    volunteer,
    baseUrl,
    snap,
  }) => {
    const tag = fake.projectTitle()
    const online = `${tag} online`
    const inTown = `${tag} in town`
    const nationwide = `${tag} nationwide`
    await adminCreateProjectViaApi(baseUrl, online, 'Work from anywhere', { reach: 'REMOTE' })
    await adminCreateProjectViaApi(baseUrl, inTown, 'Meet in Leeds', {
      reach: 'CITY',
      city: 'Leeds',
    })
    await adminCreateProjectViaApi(baseUrl, nationwide, 'A day of action', {
      reach: 'NATIONWIDE',
    })
    const page = volunteer.page

    await page.goto(`${baseUrl}/settings`)
    const onlineOnly = page.getByLabel('Online only')
    await expect(onlineOnly).not.toBeChecked({ timeout: 10_000 })
    await page.locator('label:has(#online_only)').click()
    await expect(onlineOnly).toBeChecked()
    await snap(page, 'online only ticked')
    await page.getByRole('button', { name: 'Save location' }).click()
    await expect(page.getByText('Profile updated!')).toBeVisible({ timeout: 10_000 })

    await page.goto(`${baseUrl}/projects?q=${encodeURIComponent(tag)}`)
    await expect(page.getByRole('link', { name: online })).toBeVisible({ timeout: 10_000 })
    await expect(
      page.getByText('Showing online projects only, as your settings ask.'),
    ).toBeVisible()
    await expect(page.getByRole('link', { name: inTown })).toHaveCount(0)
    await snap(page, 'online projects only')

    await page.getByRole('button', { name: 'Show everything' }).click()
    await expect(page.getByRole('link', { name: inTown })).toBeVisible({ timeout: 10_000 })
    await expect(page.getByText(/In person · Leeds/)).toBeVisible()
    await expect(page.getByText(/In person · Nationwide/)).toBeVisible()
  })
})

/** Puts a project back to "across the country", as every project from before this choice was. */
async function makeUnset(baseUrl: string, id: number) {
  const dbUrl = new URL(workerDbUrl(parallelIndexFromBaseUrl(baseUrl)))
  const db = new Client({ connectionString: dbUrl.toString() })
  await db.connect()
  try {
    await db.query(`SET search_path TO "${dbUrl.searchParams.get('schema')}"`)
    await db.query(`UPDATE work_items SET reach = 'COUNTRY_WIDE' WHERE id = $1`, [id])
  } finally {
    await db.end()
  }
}

test.describe('Projects saying only "across the country"', () => {
  test('Admin marks one online from the list, and its page stops asking', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    const title = fake.projectTitle()
    const id = await adminCreateProjectViaApi(baseUrl, title, 'From before the choice')
    await makeUnset(baseUrl, id)

    await adminPage.goto(`${baseUrl}/projects/${id}`)
    await expect(adminPage.getByText('Does it happen online or in person?')).toBeVisible({
      timeout: 10_000,
    })
    await expect(adminPage.getByText(/Location not set/).first()).toBeVisible()
    await snap(adminPage, 'project asks where')

    await adminPage.goto(`${baseUrl}/admin/project-locations`)
    await expect(adminPage.getByRole('link', { name: title })).toBeVisible({ timeout: 10_000 })
    await snap(adminPage, 'list of projects to mark')
    await selectFilterDropdown(adminPage, `Where ${title} happens`, 'Online')
    await expect(adminPage.getByRole('link', { name: title })).toHaveCount(0, { timeout: 10_000 })

    await adminPage.goto(`${baseUrl}/projects/${id}`)
    await expect(adminPage.locator('#projectContent')).toBeVisible({ timeout: 10_000 })
    await expect(adminPage.getByText('Does it happen online or in person?')).toHaveCount(0)
    await expect(adminPage.getByText(/📍.*Online/).first()).toBeVisible()
  })
})
