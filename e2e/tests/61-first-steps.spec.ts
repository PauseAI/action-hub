import { test, expect, getAlert, createApprovedVolunteer, signedInPage } from '../fixtures'
import { ensureChapter, makeChapterStaff } from '../actions/chapters'
import { selectFilterDropdown } from '../actions/ui'
import { fake } from '../fake'
import type { Page } from '@playwright/test'

// Portugal's chapter and Iceland's first steps are this spec's alone. Tasks for everyone
// would reach every volunteer in the worker, so none are made here.
const CHAPTER_COUNTRY = 'Portugal'
const COUNTRY = 'Iceland'

async function addTask(page: Page, title: string, url: string) {
  await page.getByText('Add a first step').click()
  await page.getByLabel('Title').fill(title)
  await page.getByLabel('Link').fill(url)
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(getAlert(page)).toContainText('First step added', { timeout: 10_000 })
  await expect(page.getByText(title, { exact: true })).toBeVisible()
}

test.describe('First steps', () => {
  test("A global admin adds a country's first step; a chapter lead adds their chapter's", async ({
    adminPage,
    browser,
    baseUrl,
    snap,
  }) => {
    const countryTask = `Meet ${fake.projectTitle()}`
    await adminPage.goto(`${baseUrl}/admin/first-steps`)
    await expect(adminPage.getByRole('heading', { name: 'First steps' })).toBeVisible({
      timeout: 10_000,
    })
    await selectFilterDropdown(adminPage, 'Shown to', `People in ${COUNTRY}`)
    await addTask(adminPage, countryTask, 'https://example.org/iceland')
    await snap(adminPage, 'country first step added')
    await adminPage.getByRole('button', { name: `Edit ${countryTask}` }).click()
    await adminPage.getByText('Shown to volunteers').click()
    await adminPage.getByRole('button', { name: 'Save' }).click()
    await expect(getAlert(adminPage)).toContainText('First step saved', { timeout: 10_000 })
    await expect(adminPage.getByText('· Off')).toBeVisible()

    const chapterId = await ensureChapter(baseUrl, CHAPTER_COUNTRY)
    const lead = await createApprovedVolunteer(baseUrl, { country: CHAPTER_COUNTRY })
    await makeChapterStaff(baseUrl, lead.id, chapterId, 'LEAD')
    const leadPage = await signedInPage(browser, lead.token)
    try {
      await leadPage.goto(`${baseUrl}/admin/chapters/${chapterId}`)
      await expect(leadPage.getByRole('heading', { name: 'First steps' })).toBeVisible({
        timeout: 10_000,
      })
      const chapterTask = `Join ${fake.projectTitle()}`
      await addTask(leadPage, chapterTask, 'https://example.org/portugal')
      await snap(leadPage, 'chapter first step added')
      // A lead has no page for other scopes.
      await leadPage.goto(`${baseUrl}/admin/first-steps`)
      await expect(leadPage.getByRole('heading', { name: 'First steps' })).toHaveCount(0)
    } finally {
      await leadPage.context().close()
    }
  })
})
