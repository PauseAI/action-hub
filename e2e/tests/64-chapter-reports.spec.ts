import { readFile } from 'node:fs/promises'
import type { Page } from '@playwright/test'
import { test, expect, getAlert, createApprovedVolunteer, signedInPage } from '../fixtures'
import { ensureChapter, makeChapterStaff } from '../actions/chapters'
import { selectFilterDropdown } from '../actions/ui'

// These chapters are this spec's alone. Q3 2026 is over whenever the suite runs.
const COUNTRY = 'Norway'
const OTHER_COUNTRY = 'Denmark'
const TOOLS_COUNTRY = 'Belgium'
const QUARTER = '2026-Q3'
const QUARTER_LABEL = 'Q3 2026 (July to September)'

async function staffPage(
  browser: Parameters<typeof signedInPage>[0],
  baseUrl: string,
  country: string,
  role: 'LEAD' | 'DEPUTY',
): Promise<{ page: Page; chapterId: number }> {
  const chapterId = await ensureChapter(baseUrl, country)
  const person = await createApprovedVolunteer(baseUrl, { country })
  await makeChapterStaff(baseUrl, person.id, chapterId, role)
  return { page: await signedInPage(browser, person.token), chapterId }
}

test.describe('Chapter plans and reports', () => {
  test('A lead fills in the plan and submits a report, and a global admin sees both', async ({
    adminPage,
    browser,
    baseUrl,
    snap,
  }) => {
    const { page: lead, chapterId } = await staffPage(browser, baseUrl, COUNTRY, 'LEAD')
    try {
      await lead.goto(`${baseUrl}/admin/chapters/${chapterId}`)
      await lead.getByRole('link', { name: 'Open plan and reports' }).click()
      await lead.getByRole('link', { name: 'Start plan' }).click()
      await lead.getByLabel('Why this country').fill('It hosts the next summit.')
      await lead.getByLabel('Country context').fill('- Election in autumn')
      await snap(lead, 'plan being filled in')
      await lead.getByRole('button', { name: 'Save draft' }).click()
      await expect(lead.getByText(/^Draft last saved/)).toBeVisible({ timeout: 10_000 })
      await lead.getByRole('button', { name: 'Publish changes' }).click()
      const confirm = lead.getByRole('dialog', { name: 'Publish these changes?' })
      await expect(confirm.getByRole('listitem')).toHaveText([
        'Why this country: added',
        'Country context: added',
      ])
      await snap(lead, 'publish plan confirm')
      await confirm.getByRole('button', { name: 'Publish' }).click()
      await expect(lead.getByRole('list', { name: 'History' })).toContainText('Current', {
        timeout: 10_000,
      })
      await expect(lead.getByText('It hosts the next summit.')).toBeVisible()
      await snap(lead, 'plan published')

      await lead.getByRole('link', { name: 'Edit', exact: true }).click()
      await lead.getByLabel('Why this country').fill('Second thoughts.')
      await lead.getByRole('button', { name: 'Save draft' }).click()
      await lead.getByRole('button', { name: 'Discard draft' }).click()
      const discard = lead.getByRole('dialog', { name: 'Discard this draft?' })
      await snap(lead, 'discard draft confirm')
      await discard.getByRole('button', { name: 'Discard draft' }).click()
      await lead.getByRole('list', { name: 'History' }).getByRole('link').click()
      await expect(
        lead.getByRole('heading', { name: `${COUNTRY}: plan as published` }),
      ).toBeVisible({ timeout: 10_000 })
      await expect(lead.getByText('It hosts the next summit.')).toBeVisible()
      await snap(lead, 'past plan version')
      await lead.getByRole('main').getByRole('link', { name: 'Chapter plan' }).click()

      await lead.getByRole('main').getByRole('link', { name: 'Plan and reports' }).click()
      await expect(lead.getByRole('link', { name: 'Open plan' })).toBeVisible()
      await lead.getByRole('link', { name: QUARTER_LABEL }).click()
      await lead.getByText('How to report well').click()
      await expect(lead.getByText(/Do not round up to look better/)).toBeVisible()
      await snap(lead, 'reporting guidance open')
      await lead.getByRole('button', { name: 'Submit report' }).click()
      await expect(getAlert(lead)).toContainText('Answer at least one question', {
        timeout: 10_000,
      })
      await lead.getByLabel('Total attendees', { exact: true }).fill('4321')
      await lead.getByText('Estimate', { exact: true }).nth(1).click()
      await lead.getByLabel('What went well').fill('A march through the old town.')
      await lead.getByRole('button', { name: 'Save draft' }).click()
      await expect(lead.getByText(/^(Late: )?draft$/i)).toBeVisible({ timeout: 10_000 })
      await snap(lead, 'report draft saved')

      await adminPage.goto(`${baseUrl}/admin/chapter-reports`)
      await selectFilterDropdown(adminPage, 'Quarter', QUARTER_LABEL)
      const row = adminPage
        .getByRole('listitem')
        .filter({ has: adminPage.getByRole('link', { name: COUNTRY, exact: true }) })
        .filter({ hasText: 'Plan updated' })
      await expect(row).toContainText(/draft/i)

      await lead.getByRole('button', { name: 'Submit report' }).click()
      await expect(lead.getByRole('button', { name: 'Save changes' })).toBeVisible({
        timeout: 10_000,
      })
      await expect(lead.getByLabel('Total attendees', { exact: true })).toHaveValue('4321')

      await adminPage.reload()
      await selectFilterDropdown(adminPage, 'Quarter', QUARTER_LABEL)
      await expect(row).toContainText(/submitted/i)
      await expect(row).toContainText('Report sent')
      const download = adminPage.waitForEvent('download')
      await adminPage.getByRole('button', { name: 'Download CSV' }).click()
      const file = await download
      expect(file.suggestedFilename()).toBe(`chapter-reports-${QUARTER}.csv`)
      expect(await readFile(await file.path(), 'utf8')).toContain('A march through the old town.')

      await row.getByRole('link', { name: COUNTRY }).click()
      await adminPage.getByRole('link', { name: QUARTER_LABEL }).click()
      await expect(adminPage.getByText('4321 (estimate)')).toBeVisible({ timeout: 10_000 })
      await expect(adminPage.getByRole('button', { name: 'Save changes' })).toHaveCount(0)
    } finally {
      await lead.context().close()
    }
  })

  test("A member and another chapter's deputy are turned away", async ({
    volunteer,
    browser,
    baseUrl,
  }) => {
    const chapterId = await ensureChapter(baseUrl, COUNTRY)
    const base = `${baseUrl}/admin/chapters/${chapterId}`
    const pages = [
      `${base}/reports`,
      `${base}/plan`,
      `${base}/plan/edit`,
      `${base}/how-we-work`,
      `${base}/reports/${QUARTER}`,
    ]
    for (const url of [...pages, `${baseUrl}/admin/chapter-reports`]) {
      await volunteer.page.goto(url)
      await volunteer.page.waitForURL(/\/projects\?notice=/, { timeout: 10_000 })
    }
    const { page: deputy } = await staffPage(browser, baseUrl, OTHER_COUNTRY, 'DEPUTY')
    try {
      for (const url of pages) {
        await deputy.goto(url)
        await expect(deputy.getByRole('heading', { name: 'Page not found' })).toBeVisible({
          timeout: 10_000,
        })
      }
      await deputy.goto(`${baseUrl}/admin/chapter-reports`)
      await deputy.waitForURL(/\/projects\?notice=/, { timeout: 10_000 })
    } finally {
      await deputy.context().close()
    }
  })

  test('A lead says how the chapter works, and it shows on the chapter page', async ({
    adminPage,
    browser,
    baseUrl,
    snap,
  }) => {
    const { page: lead, chapterId } = await staffPage(browser, baseUrl, TOOLS_COUNTRY, 'LEAD')
    try {
      await lead.goto(`${baseUrl}/admin/chapters/${chapterId}`)
      await lead.getByRole('link', { name: 'Fill in how we work' }).click()
      const documents = lead.getByRole('group', { name: 'Documents' })
      await documents.getByLabel('What you use').selectOption('Google Drive')
      await documents.getByLabel('Link').fill('https://chat.whatsapp.com/abc')
      const chat = lead.getByRole('group', { name: 'Chat' })
      await chat.getByLabel('What you use').selectOption('Signal')
      await expect(chat.getByLabel('Link')).toHaveCount(0)
      await lead
        .getByRole('group', { name: 'Website' })
        .getByLabel('What you use')
        .selectOption('Nothing yet')
      await lead.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(documents.getByText(/^Leave out invite links/)).toBeVisible()
      await snap(lead, 'invite link refused')
      await documents.getByLabel('Link').fill('https://drive.example.org/folder')
      await lead.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(getAlert(lead)).toContainText('Saved how you work', { timeout: 10_000 })

      await lead
        .getByRole('main')
        .getByRole('link', { name: `${TOOLS_COUNTRY} chapter` })
        .click()
      await expect(lead.getByRole('link', { name: 'Google Drive' })).toHaveAttribute(
        'href',
        'https://drive.example.org/folder',
      )
      await adminPage.goto(`${baseUrl}/admin/chapter-reports`)
      await expect(
        adminPage.getByRole('listitem').filter({ hasText: TOOLS_COUNTRY }).last(),
      ).toContainText('Nothing yet for: Website', { timeout: 10_000 })
    } finally {
      await lead.context().close()
    }
  })

  test('The forms fit a phone', async ({ browser, baseUrl }) => {
    const { page, chapterId } = await staffPage(browser, baseUrl, OTHER_COUNTRY, 'DEPUTY')
    try {
      await page.setViewportSize({ width: 390, height: 844 })
      const base = `${baseUrl}/admin/chapters/${chapterId}`
      for (const url of [
        `${base}/reports`,
        `${base}/plan`,
        `${base}/plan/edit`,
        `${base}/how-we-work`,
        `${base}/reports/${QUARTER}`,
      ]) {
        await page.goto(url)
        await expect(page.getByRole('heading', { level: 1 })).toContainText(OTHER_COUNTRY, {
          timeout: 10_000,
        })
        const wider = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        )
        expect(wider, url).toBeLessThanOrEqual(0)
      }
    } finally {
      await page.context().close()
    }
  })
})
