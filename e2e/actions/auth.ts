import { Page } from '@playwright/test'
import { selectFilterDropdown } from './ui'

export async function signup(
  baseUrl: string,
  page: Page,
  name: string,
  email: string,
  password: string,
): Promise<void> {
  await page.goto(`${baseUrl}/signup`)
  await page.getByLabel('Your name').fill(name)
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password', { exact: true }).fill(password)
  await page.getByLabel('Confirm password').fill(password)
  await page.getByRole('button', { name: 'Next: Contact details' }).click()
  await completeApplication(page)
}

/** From the Contact details step, through Location and Application, to submitting. */
export async function completeApplication(
  page: Page,
  applicationMessage = 'e2e test application message',
): Promise<void> {
  await page.getByRole('button', { name: 'Next: Location' }).click()
  await selectFilterDropdown(page, 'Select country', 'United Kingdom')
  await page.getByRole('button', { name: 'Next: Application' }).click()
  await page.getByLabel('Your application').fill(applicationMessage)
  await page.getByLabel('Hours per week').fill('5')
  await page.getByRole('button', { name: 'Submit application' }).click()
}

export async function login(
  baseUrl: string,
  page: Page,
  email: string,
  password: string,
): Promise<void> {
  await page.goto(`${baseUrl}/login`)
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password').fill(password)
  await page.getByRole('button', { name: 'Login' }).click()
  await page.waitForURL(`${baseUrl}/dashboard`, { timeout: 15_000 })
}
