import {
  test,
  expect,
  readAdminToken,
  createApprovedVolunteer,
  getAlert,
  signedInPage,
} from '../fixtures'
import { fake } from '../fake'
import { createApiClient } from '../client'

/** A team with two members, and someone approved who is in neither it nor its running. */
async function makeTeam(baseUrl: string) {
  const api = createApiClient(baseUrl, readAdminToken(baseUrl))
  const name = fake.teamName()
  const created = await api.admin.teams.create({
    body: { name, description: null, lumaUrl: null, docUrl: null },
  } as never)
  const { id } = (created as unknown as { body: { id: number } }).body
  const [ann, bo, outsider] = [
    await createApprovedVolunteer(baseUrl),
    await createApprovedVolunteer(baseUrl),
    await createApprovedVolunteer(baseUrl),
  ]
  for (const member of [ann, bo]) {
    await api.teams.assignMember({ body: { teamId: id, volunteerId: member.id } } as never)
  }
  return { id, name, ann, bo, outsider }
}

test.describe('Team meetings', () => {
  test('a member writes up a meeting, and starts the next one from it', async ({
    browser,
    baseUrl,
    snap,
  }) => {
    const team = await makeTeam(baseUrl)
    const page = await signedInPage(browser, team.ann.token)
    await page.goto(`${baseUrl}/teams/${team.id}`)
    await page.getByRole('tab', { name: 'Meetings' }).click()
    await expect(page.getByText('No meetings yet')).toBeVisible()
    await page.getByRole('link', { name: 'Add a meeting' }).click()

    await page.getByLabel('Title').fill('General meeting 1')
    await page.getByLabel('Date and time').fill('2027-01-05T19:00')
    await page.getByLabel('Call link or place').fill('https://meet.example.org/abc-defg')
    await page.getByLabel('Who came').fill('Sam, Alex and a guest')
    await page
      .getByLabel('Notes', { exact: true })
      .fill('## Agenda\n\n1. Plan the stall\n2. Flyers\n\n**Agreed:** print 500.')
    await snap(page, 'new meeting filled in')
    await page.getByRole('link', { name: `← ${team.name} meetings` }).click()
    await expect(page.getByRole('dialog', { name: 'Leave without saving?' })).toBeVisible()
    await page.getByRole('button', { name: 'Keep writing' }).click()
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('heading', { name: 'General meeting 1' })).toBeVisible()
    await expect(page.getByRole('heading', { name: 'Agenda' })).toBeVisible()
    await snap(page, 'meeting with notes')

    await page.getByRole('link', { name: 'Start the next one' }).click()
    await expect(page.getByLabel('Who came')).toHaveValue('Sam, Alex and a guest')
    await expect(page.getByLabel('Notes', { exact: true })).toHaveValue('')
    await page.getByLabel('Title').fill('General meeting 2')
    await page.getByLabel('Date and time').fill('2027-01-12T19:00')
    await page.getByRole('button', { name: 'Save' }).click()
    await expect(page.getByRole('heading', { name: 'General meeting 2' })).toBeVisible()
    await page.getByRole('link', { name: `← ${team.name} meetings` }).click()
    await expect(page.getByRole('list', { name: 'Meetings' }).getByRole('link')).toHaveText([
      'General meeting 2',
      'General meeting 1',
    ])
    await snap(page, 'list of meetings')
    await page.context().close()
  })

  test('two people write in the same notes, and neither loses their text', async ({
    browser,
    baseUrl,
    snap,
  }) => {
    const team = await makeTeam(baseUrl)
    const created = await createApiClient(baseUrl, team.ann.token).meetings.create({
      body: {
        teamId: team.id,
        title: 'Live meeting',
        startsAt: new Date('2027-01-05T19:00:00Z'),
        place: null,
        attendees: null,
        meetingNotes: 'Agenda',
      },
    } as never)
    const { id } = (created as unknown as { body: { id: number } }).body
    const pages = [
      await signedInPage(browser, team.ann.token),
      await signedInPage(browser, team.bo.token),
    ]
    for (const page of pages) {
      await page.goto(`${baseUrl}/teams/${team.id}/meetings/${id}`)
      await page.getByRole('button', { name: 'Edit' }).click()
    }
    const [ann, bo] = pages
    await bo.getByLabel('Notes', { exact: true }).fill('Agenda\n\nWritten by Bo')
    await bo.getByRole('button', { name: 'Save and keep writing' }).click()
    await expect(getAlert(bo)).toContainText('Saved')

    await ann.getByLabel('Notes', { exact: true }).fill('Agenda\n\nWritten by Ann')
    await ann.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(ann.getByText(/Not saved yet/)).toBeVisible()
    await expect(ann.getByRole('region', { name: 'Their Notes' })).toContainText('Written by Bo')
    await expect(ann.getByLabel('Notes', { exact: true })).toHaveValue('Agenda\n\nWritten by Ann')
    await snap(ann, 'someone else saved first')
    await ann.getByLabel('Notes', { exact: true }).fill('Agenda\n\nWritten by Bo\n\nWritten by Ann')
    await ann.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(ann.getByRole('button', { name: 'Edit' })).toBeVisible()
    await expect(ann.getByText('Written by Bo')).toBeVisible()
    await expect(ann.getByText('Written by Ann')).toBeVisible()
    for (const page of pages) await page.context().close()
  })

  test('someone outside the team sees no meetings, on its page or by a link', async ({
    browser,
    baseUrl,
  }) => {
    const team = await makeTeam(baseUrl)
    const created = await createApiClient(baseUrl, team.ann.token).meetings.create({
      body: {
        teamId: team.id,
        title: 'Private meeting',
        startsAt: new Date('2027-01-05T19:00:00Z'),
        place: null,
        attendees: null,
        meetingNotes: 'Private notes',
      },
    } as never)
    const { id } = (created as unknown as { body: { id: number } }).body
    const page = await signedInPage(browser, team.outsider.token)
    await page.goto(`${baseUrl}/teams/${team.id}/meetings/${id}`)
    await expect(page.getByText('Meeting not found')).toBeVisible()
    await page.goto(`${baseUrl}/teams/${team.id}/meetings/new`)
    await expect(page.getByText('Team not found')).toBeVisible()
    await page.context().close()
  })
})
