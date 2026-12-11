import { test, expect, approveVolunteer } from '../fixtures'
import { createApiClient } from '../client'
import { fake } from '../fake'

test.describe('Unconfirmed emails', () => {
  test('A global admin sees who has not confirmed their email, and resends the link', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    // Signed up and approved, the confirmation link never followed.
    const person = fake.person()
    const signup = await createApiClient(baseUrl).auth.signup({
      body: {
        name: person.name,
        email: person.email,
        password: 'testpassword1',
        bio: 'e2e test bio, at least twenty characters long',
        country: 'UK',
        availabilityHoursPerWeek: 5,
        applicationMessage: 'e2e test application message',
        consentMakeProfileVisibleInDirectory: true,
        consentContactableByProjectOwners: true,
      },
    })
    expect(signup.status).toBe(200)
    const { id } = signup.body as { id: number }
    await approveVolunteer(baseUrl, id)

    await adminPage.goto(`${baseUrl}/admin/unconfirmed-emails`)
    await expect(adminPage.getByRole('heading', { name: 'Unconfirmed emails' })).toBeVisible({
      timeout: 10_000,
    })
    await expect(adminPage.getByRole('status')).toContainText(/\d+ accounts?, /)
    const card = adminPage.getByRole('listitem').filter({
      has: adminPage.getByRole('link', { name: person.name }),
    })
    await expect(card).toContainText(person.email)
    await expect(card).toContainText('Not part of any open work, team or role.')
    await snap(adminPage, 'unconfirmed list')
    await card.getByRole('button', { name: 'Resend confirmation email' }).click()
    await expect(card.getByRole('button', { name: 'Sent' })).toBeDisabled()
  })
})
