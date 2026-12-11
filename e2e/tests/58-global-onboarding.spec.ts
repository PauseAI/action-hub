import { test, expect } from '../fixtures'
import { createApprovedVolunteerNamed, readAdminToken, signedInPage } from '../fixtures'
import { createApiClient } from '../client'
import { fake } from '../fake'
import { selectFilterDropdown } from '../actions/ui'

// A global admin names the lead, who adds a member and a call; the member takes it and says
// they're on. Every other path is a router or page test.
test.describe('Global Onboarding', () => {
  test('The lead adds a call and a member, who hosts it', async ({ browser, baseUrl, snap }) => {
    const lead = await createApprovedVolunteerNamed(baseUrl, fake.personName())
    const member = await createApprovedVolunteerNamed(baseUrl, fake.personName())
    const callName = fake.projectTitle()

    const admin = await signedInPage(browser, readAdminToken(baseUrl))
    await admin.goto(`${baseUrl}/onboarding`)
    const leadForm = admin.getByRole('form', { name: 'Team lead' })
    await expect(leadForm.getByText('Only global admins can change this')).toBeVisible()
    await selectFilterDropdown(admin, 'Team lead', lead.name, leadForm)
    await leadForm.getByRole('button', { name: 'Make lead' }).click()
    await expect(admin.getByText(`${lead.name} leads Global Onboarding`)).toBeVisible()

    const leading = await signedInPage(browser, lead.token)
    await leading.goto(`${baseUrl}/onboarding`)
    await expect(leading.getByRole('heading', { name: 'Global Onboarding' })).toBeVisible()
    await expect(leading.getByRole('form', { name: 'Team lead' })).toHaveCount(0)
    await selectFilterDropdown(leading, 'Person to add to the team', member.name)
    await snap(leading, 'adding to the team')
    await leading.getByRole('button', { name: 'Add to team' }).click()
    await expect(leading.getByText(`${member.name} is on the team`)).toBeVisible()

    const add = leading.getByRole('form', { name: 'Add a call' })
    await add.getByLabel('Name').fill(callName)
    await add.getByLabel('When (UTC)').fill('2099-03-04T14:00')
    await add.getByRole('button', { name: 'Add call' }).click()
    const call = leading.getByRole('region', { name: new RegExp(callName) })
    await expect(call.getByText('Needs a host')).toBeVisible()
    await snap(leading, 'lead view')

    const hosting = await signedInPage(browser, member.token)
    await hosting.goto(`${baseUrl}/onboarding`)
    const theirs = hosting.getByRole('region', { name: new RegExp(callName) })
    await expect(theirs.getByText('Needs a host')).toBeVisible()
    await expect(hosting.getByRole('form', { name: 'Add a call' })).toHaveCount(0)
    await expect(hosting.getByRole('form', { name: 'Add to the team' })).toHaveCount(0)
    await theirs.getByRole('button', { name: "I'll host" }).click()
    await expect(theirs.getByText('Not confirmed yet')).toBeVisible()
    await theirs.getByRole('button', { name: "I'm on" }).click()
    await expect(theirs.getByText('Confirmed')).toBeVisible()
    await snap(hosting, 'member hosting')

    await leading.reload()
    await expect(call.getByLabel('Host')).toHaveValue(String(member.id))
  })

  test('The team schedules from the calendar and subscribes to a feed', async ({
    browser,
    baseUrl,
    snap,
  }) => {
    const adminApi = createApiClient(baseUrl, readAdminToken(baseUrl))
    const lead = await createApprovedVolunteerNamed(baseUrl, fake.personName())
    const member = await createApprovedVolunteerNamed(baseUrl, fake.personName())
    expect((await adminApi.onboarding.setLead({ body: { volunteerId: lead.id } })).status).toBe(200)
    const leadApi = createApiClient(baseUrl, lead.token)
    expect((await leadApi.onboarding.addMember({ body: { volunteerId: member.id } })).status).toBe(
      200,
    )
    const callName = fake.projectTitle()
    const now = new Date()
    const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 10))
    const dayLabel = day.toLocaleDateString('en-GB', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
      timeZone: 'UTC',
    })

    const leading = await signedInPage(browser, lead.token)
    await leading.goto(`${baseUrl}/onboarding`)
    await leading.getByRole('tab', { name: 'Calendar' }).click()
    await leading.getByRole('button', { name: 'Next month' }).click()
    await leading.getByRole('button', { name: `Add a call on ${dayLabel}` }).click()
    const adding = leading.getByRole('dialog', { name: 'Add a one-off call' })
    await adding.getByLabel('Name').fill(callName)
    await snap(leading, 'adding a call from the calendar')
    await adding.getByRole('button', { name: 'Add call' }).click()
    await expect(adding).toHaveCount(0)
    await expect(
      leading.getByRole('button', { name: new RegExp(`${callName}.*Needs a host`) }),
    ).toBeVisible()
    await snap(leading, 'lead calendar')

    const hosting = await signedInPage(browser, member.token)
    await hosting.goto(`${baseUrl}/onboarding`)
    await hosting.getByRole('tab', { name: 'Calendar' }).click()
    await hosting.getByRole('button', { name: 'Next month' }).click()
    await hosting.getByRole('button', { name: new RegExp(callName) }).click()
    const dialog = hosting.getByRole('dialog', { name: new RegExp(callName) })
    await dialog.getByRole('button', { name: "I'll host" }).click()
    await expect(dialog.getByText('Not confirmed yet')).toBeVisible()
    await snap(hosting, 'call open from the calendar')
    await dialog.getByRole('button', { name: 'Close' }).click()
    await expect(
      hosting.getByRole('button', { name: new RegExp(`${callName}.*Not confirmed yet, You`) }),
    ).toBeVisible()

    await hosting.getByRole('button', { name: 'Get my calendar feed' }).click()
    const address = hosting.getByRole('textbox', { name: 'Calls you host' })
    await expect(address).toHaveValue(/\/mine\.ics$/)
    await snap(hosting, 'calendar feed')
    const feed = await hosting.request.get(await address.inputValue())
    expect(feed.headers()['content-type']).toBe('text/calendar; charset=utf-8')
    expect(await feed.text()).toContain(callName)
  })

  test('The lead sees the cover every Luma event gets', async ({ browser, baseUrl, snap }) => {
    const adminApi = createApiClient(baseUrl, readAdminToken(baseUrl))
    const lead = await createApprovedVolunteerNamed(baseUrl, fake.personName())
    expect((await adminApi.onboarding.setLead({ body: { volunteerId: lead.id } })).status).toBe(200)
    const page = await signedInPage(browser, lead.token)
    await page.goto(`${baseUrl}/onboarding`)
    const settings = page.getByRole('form', { name: 'Every call' })
    const cover = settings.getByRole('img', { name: 'The usual cover' })
    await cover.scrollIntoViewIfNeeded()
    await expect(cover).toBeVisible()
    await expect.poll(() => cover.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(400)
    // The e2e server does not talk to Luma, so it offers no upload.
    await expect(settings.getByText(/Covers are uploaded to Luma/)).toBeVisible()
    await expect(settings.getByRole('button', { name: 'Upload a cover' })).toHaveCount(0)
    await snap(page, 'luma cover setting')
  })

  test('Someone off the team is turned away', async ({ browser, baseUrl }) => {
    const outsider = await createApprovedVolunteerNamed(baseUrl, fake.personName())
    const page = await signedInPage(browser, outsider.token)
    await page.goto(`${baseUrl}/onboarding`)
    await expect(page).toHaveURL(/\/projects/)
    await expect(page.getByRole('heading', { name: 'Global Onboarding' })).toHaveCount(0)
  })
})
