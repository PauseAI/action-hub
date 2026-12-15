import type { Locator, Page } from '@playwright/test'
import {
  test,
  expect,
  createApprovedVolunteer,
  createPendingVolunteer,
  readAdminToken,
  signedInPage,
} from '../fixtures'
import { ensureChapter, makeChapterStaff } from '../actions/chapters'
import { createApiClient } from '../client'
import { fake } from '../fake'

// Ireland is this spec's alone: its lead runs the chapter and a team.
const COUNTRY = 'Ireland'
const PHONE = { width: 390, height: 844 }

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Main' })
const tabBar = (page: Page) => page.getByRole('navigation', { name: 'Tabs' })
const isPhone = (page: Page) => page.viewportSize()!.width < 1024

/**
 * Where the rest of the navigation is: the sidebar on a desktop, the More sheet on a phone,
 * which this opens. Snapshot lanes run each test at both sizes.
 */
async function openNav(page: Page): Promise<Locator> {
  if (!isPhone(page)) return sidebar(page)
  await tabBar(page).getByRole('button', { name: 'More' }).click()
  return page.getByRole('dialog', { name: 'More' })
}

async function home(page: Page, baseUrl: string) {
  await page.goto(`${baseUrl}/dashboard`)
  await expect(page.getByRole('heading', { level: 1, name: 'Home', exact: true })).toBeVisible({
    timeout: 10_000,
  })
}

/** A lead of Ireland who leads a team someone has asked to join. */
async function irishLead(baseUrl: string) {
  const chapterId = await ensureChapter(baseUrl, COUNTRY)
  const lead = await createApprovedVolunteer(baseUrl, { country: COUNTRY })
  await makeChapterStaff(baseUrl, lead.id, chapterId, 'LEAD')
  const leadApi = createApiClient(baseUrl, lead.token)
  const teamName = fake.teamName()
  const created = await leadApi.admin.teams.create({
    body: { name: teamName, description: null, lumaUrl: null, docUrl: null },
  })
  expect(created.status).toBe(200)
  const teamId = (created.body as { id: number }).id
  // Only a global admin names a team's leader.
  const adminApi = createApiClient(baseUrl, readAdminToken(baseUrl))
  expect(
    (await adminApi.admin.teams.setLeader({ body: { teamId, volunteerId: lead.id } })).status,
  ).toBe(200)
  const joiner = await createApprovedVolunteer(baseUrl, { country: COUNTRY })
  expect(
    (await createApiClient(baseUrl, joiner.token).teams.apply({ body: { id: teamId } })).status,
  ).toBe(200)
  return { lead, teamId, teamName }
}

test.describe('Navigation', () => {
  test('A member finds their own work, and their account at the foot of the sidebar', async ({
    volunteer,
    baseUrl,
    snap,
  }) => {
    const { page } = volunteer
    await home(page, baseUrl)
    const nav = await openNav(page)
    for (const label of ['Calls for volunteers', 'People']) {
      await expect(nav.getByRole('link', { name: label })).toBeVisible()
    }
    await expect(nav.getByText(/Lead & Deputies/)).toHaveCount(0)
    await expect(nav.getByRole('button', { name: 'See what volunteers see' })).toHaveCount(0)
    await expect(nav.getByText('Platform')).toHaveCount(0)
    if (isPhone(page)) {
      await snap(page, 'more sheet')
      await nav.getByRole('link', { name: 'My profile' }).click()
    } else {
      await expect(nav.getByRole('link', { name: 'My tasks' })).toBeVisible()
      await page.getByRole('button', { name: new RegExp(volunteer.name) }).click()
      const menu = page.getByRole('menu', { name: 'Account' })
      await expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeVisible()
      await snap(page, 'account menu')
      await menu.getByRole('menuitem', { name: 'My profile' }).click()
    }
    await expect(page.getByRole('heading', { level: 1, name: volunteer.name })).toBeVisible({
      timeout: 10_000,
    })
  })

  test('On a phone, the tab bar holds the daily four and More the rest', async ({
    volunteer,
    baseUrl,
    snap,
  }) => {
    const { page } = volunteer
    await page.setViewportSize(PHONE)
    await home(page, baseUrl)
    await expect(sidebar(page)).toBeHidden()
    const tabs = tabBar(page)
    await expect(tabs.getByRole('link')).toHaveText(['Home', 'Projects', 'Tasks', 'Inbox'])
    await expect(tabs.getByRole('link', { name: 'Home' })).toHaveAttribute('aria-current', 'page')
    await tabs.getByRole('link', { name: 'Projects' }).click()
    await expect(page.getByRole('heading', { level: 1, name: 'Projects' })).toBeVisible({
      timeout: 10_000,
    })
    await expect(page.getByRole('banner')).toContainText('Projects')
    await tabs.getByRole('button', { name: 'More' }).click()
    const sheet = page.getByRole('dialog', { name: 'More' })
    await expect(sheet.getByRole('button', { name: 'Sign out' })).toBeVisible()
    await snap(page, 'more sheet')
    await sheet.getByRole('link', { name: 'People' }).click()
    await expect(sheet).toBeHidden()
    await expect(page).toHaveURL(`${baseUrl}/volunteers`)
  })

  test('An applicant sees only Home, Inbox and their settings', async ({ browser, baseUrl }) => {
    const applicant = await createPendingVolunteer(baseUrl)
    const page = await signedInPage(browser, applicant.token)
    await home(page, baseUrl)
    if (isPhone(page)) {
      await expect(tabBar(page).getByRole('link')).toHaveText(['Home', 'Inbox'])
    } else {
      await expect(sidebar(page).getByRole('link')).toHaveText(['Home', 'Inbox'])
    }
    await page.context().close()
  })

  test("A chapter lead finds their chapter's work and their team's requests", async ({
    browser,
    baseUrl,
    snap,
  }) => {
    const { lead, teamId, teamName } = await irishLead(baseUrl)
    const page = await signedInPage(browser, lead.token)
    await home(page, baseUrl)
    if (isPhone(page)) {
      await expect(tabBar(page).getByRole('img', { name: 'Something is waiting' })).toBeVisible()
    }
    const nav = await openNav(page)
    await expect(nav.getByRole('button', { name: `${COUNTRY} Lead & Deputies` })).toBeVisible()
    await expect(nav.getByRole('link', { name: new RegExp(`^${teamName}`) })).toContainText(
      'Leader',
    )
    const requests = nav.getByRole('link', { name: /^Members and requests/ })
    await expect(requests).toContainText('1')
    await expect(nav.getByRole('link', { name: /^Applications/ })).toBeVisible()
    await snap(page, isPhone(page) ? 'lead more sheet' : 'lead sidebar')
    await requests.click()
    await expect(page).toHaveURL(`${baseUrl}/admin/teams/${teamId}`)
    await expect(page.getByRole('heading', { level: 1, name: teamName })).toBeVisible({
      timeout: 10_000,
    })

    // A deputy of the same chapter sees the chapter, under the same name.
    const deputy = await createApprovedVolunteer(baseUrl, { country: COUNTRY })
    await makeChapterStaff(baseUrl, deputy.id, await ensureChapter(baseUrl, COUNTRY), 'DEPUTY')
    const deputyPage = await signedInPage(browser, deputy.token)
    await home(deputyPage, baseUrl)
    const deputyNav = await openNav(deputyPage)
    await deputyNav.getByRole('link', { name: 'Members and deputies' }).click()
    await expect(deputyPage.getByRole('heading', { level: 1 })).toContainText(COUNTRY, {
      timeout: 10_000,
    })

    // The boxed staff section offers the volunteer's view, which takes the box away.
    const staffNav = await openNav(deputyPage)
    await staffNav.getByRole('button', { name: 'See what volunteers see' }).click()
    await expect(deputyPage).toHaveURL(`${baseUrl}/dashboard`, { timeout: 10_000 })
    const volunteerNav = await openNav(deputyPage)
    await expect(
      (isPhone(deputyPage) ? volunteerNav : deputyPage.locator('aside')).getByText(
        'Viewing as a volunteer',
      ),
    ).toBeVisible({ timeout: 10_000 })
    await expect(
      volunteerNav.getByRole('button', { name: `${COUNTRY} Lead & Deputies` }),
    ).toHaveCount(0)
    await page.context().close()
    await deputyPage.context().close()
  })

  test('A coordinator on the onboarding team finds both under their teams', async ({
    browser,
    baseUrl,
  }) => {
    const adminApi = createApiClient(baseUrl, readAdminToken(baseUrl))
    const person = await createApprovedVolunteer(baseUrl)
    expect(
      (
        await adminApi.admin.coordinators.appoint({
          body: { volunteerId: person.id, remit: 'Media' },
        })
      ).status,
    ).toBe(200)
    expect((await adminApi.onboarding.addMember({ body: { volunteerId: person.id } })).status).toBe(
      200,
    )
    const page = await signedInPage(browser, person.token)
    await home(page, baseUrl)
    const nav = await openNav(page)
    await expect(nav.getByRole('link', { name: /^Global Onboarding/ })).toContainText('Member')
    await nav.getByRole('link', { name: 'Calls you sent' }).click()
    await expect(page).toHaveURL(`${baseUrl}/coordinate`)
    await page.context().close()
  })

  test("A member reaches their local group's members, and only them", async ({
    browser,
    baseUrl,
  }) => {
    const adminApi = createApiClient(baseUrl, readAdminToken(baseUrl))
    const name = `${fake.teamName()} Circle`
    const created = await adminApi.admin.localGroups.create({ body: { name, country: 'UK' } })
    expect(created.status).toBe(200)
    const groupId = (created.body as { id: number }).id
    const member = await createApprovedVolunteer(baseUrl)
    const placed = await createApiClient(baseUrl, member.token).volunteers.updateMe({
      body: { localGroup: name, country: 'UK' },
    })
    expect(placed.status).toBe(200)
    // Someone with no group whose location names it is near the group, not in it.
    const nearby = await createApprovedVolunteer(baseUrl)
    const located = await createApiClient(baseUrl, nearby.token).volunteers.updateMe({
      body: { localGroup: null, location: name, country: 'UK' },
    })
    expect(located.status).toBe(200)

    const page = await signedInPage(browser, member.token)
    await home(page, baseUrl)
    const nav = await openNav(page)
    await nav.getByRole('link', { name: `${name} local group` }).click()
    await expect(page).toHaveURL(`${baseUrl}/volunteers?groupId=${groupId}`)
    await expect(page.getByText(`Members of ${name}`)).toBeVisible({ timeout: 10_000 })
    await expect(page.getByRole('link', { name: member.name })).toBeVisible()
    await expect(page.getByRole('link', { name: nearby.name })).toHaveCount(0)
    await page.context().close()
  })

  test('A global admin finds the email previews under Platform', async ({ adminPage, baseUrl }) => {
    await home(adminPage, baseUrl)
    const nav = await openNav(adminPage)
    const platform = nav.getByRole('button', { name: 'Platform' })
    if ((await platform.getAttribute('aria-expanded')) === 'false') await platform.click()
    await nav.getByRole('link', { name: 'Email previews' }).click()
    await expect(adminPage.getByRole('heading', { name: 'Email previews' })).toBeVisible({
      timeout: 10_000,
    })
  })

  test('A global admin opens Platform, which stays open, and views the site as a volunteer', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    await home(adminPage, baseUrl)
    let nav = await openNav(adminPage)
    await expect(nav.getByRole('button', { name: 'Global Admins' })).toBeVisible()
    const platform = nav.getByRole('button', { name: 'Platform' })
    await expect(platform).toHaveAttribute('aria-expanded', 'false')
    await platform.click()
    await expect(nav.getByRole('link', { name: 'API tokens' })).toBeVisible()
    await snap(adminPage, 'platform open')

    await adminPage.reload()
    await expect(adminPage.getByRole('heading', { level: 1, name: 'Home' })).toBeVisible({
      timeout: 10_000,
    })
    nav = await openNav(adminPage)
    await expect(nav.getByRole('link', { name: 'API tokens' })).toBeVisible()

    if (isPhone(adminPage)) {
      await nav.getByRole('button', { name: 'View as a volunteer' }).click()
    } else {
      await adminPage.getByRole('button', { name: /Global admin/ }).click()
      await adminPage.getByRole('menuitem', { name: 'View as a volunteer' }).click()
      // The menu stays open until the switch has finished; opening it before then closes it.
      await expect(adminPage.getByRole('menu', { name: 'Account' })).toHaveCount(0, {
        timeout: 10_000,
      })
    }
    nav = await openNav(adminPage)
    // The account's role line, atop the sheet or at the foot of the sidebar.
    await expect(
      (isPhone(adminPage) ? nav : adminPage.locator('aside')).getByText('Viewing as a volunteer'),
    ).toBeVisible({ timeout: 10_000 })
    await expect(nav.getByRole('button', { name: 'Platform' })).toHaveCount(0)
    if (isPhone(adminPage)) {
      await nav.getByRole('button', { name: 'Back to the admin view' }).click()
    } else {
      await adminPage.getByRole('button', { name: /Viewing as a volunteer/ }).click()
      await adminPage.getByRole('menuitem', { name: 'Back to the admin view' }).click()
    }
    nav = await openNav(adminPage)
    await expect(nav.getByRole('button', { name: 'Platform' })).toBeVisible({ timeout: 10_000 })
  })
})
