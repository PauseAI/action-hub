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
import { selectFilterDropdown } from '../actions/ui'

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
    const who = page.getByRole('combobox', { name: 'Who came' })
    await who.fill(team.bo.name.slice(0, 5))
    await snap(page, 'picking who came')
    await page.getByRole('option', { name: team.bo.name }).click()
    await who.fill('Sam, a guest')
    await who.press('Enter')
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(3)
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
    await expect(page.getByLabel('Call link or place')).toHaveValue(
      'https://meet.example.org/abc-defg',
    )
    await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(0)
    await expect(page.getByLabel('Notes', { exact: true })).toHaveValue(/^## Agenda\n+## Notes\n+$/)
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

  test("a team's own template starts its new meetings", async ({ browser, baseUrl, snap }) => {
    const team = await makeTeam(baseUrl)
    const page = await signedInPage(browser, team.ann.token)
    await page.goto(`${baseUrl}/teams/${team.id}?tab=meetings`)
    await page.getByRole('link', { name: 'Edit template' }).click()
    await page.getByLabel('Template').fill('## Check-in\n\n## Decisions')
    await snap(page, 'editing the template')
    await page.getByRole('button', { name: 'Save' }).click()
    await page.getByRole('link', { name: 'Add a meeting' }).click()
    await expect(page.getByLabel('Notes', { exact: true })).toHaveValue(
      '## Check-in\n\n## Decisions',
    )
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByText('No meetings yet')).toBeVisible()
    await page.context().close()
  })

  test('an action point is agreed, done by its owner, and carried over until then', async ({
    browser,
    baseUrl,
    snap,
  }) => {
    const team = await makeTeam(baseUrl)
    const created = await createApiClient(baseUrl, team.ann.token).meetings.create({
      body: {
        teamId: team.id,
        title: 'General meeting 1',
        startsAt: new Date('2027-01-05T19:00:00Z'),
        place: null,
        attendees: null,
        meetingNotes: 'Agenda',
      },
    } as never)
    const { id } = (created as unknown as { body: { id: number } }).body
    const ann = await signedInPage(browser, team.ann.token)
    await ann.goto(`${baseUrl}/teams/${team.id}/meetings/${id}`)
    for (const [title, owner] of [
      ['Book the hall', team.bo.name],
      ['Find a printer', 'No owner yet'],
    ]) {
      await ann.getByLabel('What needs doing').fill(title)
      await selectFilterDropdown(ann, 'Owner', owner)
      await ann.getByRole('button', { name: 'Add action point' }).click()
      await expect(ann.getByRole('button', { name: `Change ${title}` })).toBeVisible()
      await expect(ann.getByLabel('What needs doing')).toHaveValue('')
    }
    await snap(ann, 'action points on a meeting')
    await ann.getByRole('link', { name: 'Start the next one' }).click()
    await expect(ann.getByRole('list', { name: 'Still open' })).toContainText('Book the hall')
    await snap(ann, 'still open while starting the next meeting')
    await ann.context().close()

    const bo = await signedInPage(browser, team.bo.token)
    await bo.goto(`${baseUrl}/tasks`)
    await snap(bo, 'action point in My tasks')
    await bo.getByRole('link', { name: 'Book the hall' }).click()
    const list = bo.getByRole('list', { name: 'Action points' })
    await list.getByText('Book the hall').click()
    await expect(list.getByText('Done', { exact: true })).toBeVisible()
    await bo.context().close()
  })

  test("a global admin imports a team's past meetings, once the file is right", async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    const team = await makeTeam(baseUrl)
    const notes = [
      '- Stall',
      '  - Table and two chairs',
      '',
      '| Shift | Who |',
      '| --- | --- |',
      '| 10 to 12 | Sam |',
      '',
      '- [x] Print flyers',
      '- [ ] Book the hall',
    ].join('\n')
    const meeting = (title: string) => ({ title, startsAt: '2026-12-15T12:00:00Z', notes })
    const choose = (...meetings: object[]) =>
      adminPage.getByLabel('Meetings file (JSON)').setInputFiles({
        name: 'meetings.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify({ version: 1, meetings })),
      })
    await adminPage.goto(`${baseUrl}/teams/${team.id}?tab=meetings`)
    await adminPage.getByRole('link', { name: 'Import' }).click()
    await choose(meeting('Planning'), meeting('Planning'))
    await expect(adminPage.getByText(/has the same title and start time/)).toBeVisible()
    await snap(adminPage, 'two meetings clash')
    await choose(meeting('Planning'), meeting('Review'))
    await adminPage.getByRole('button', { name: `Import 2 into ${team.name}` }).click()
    await expect(adminPage.getByRole('heading', { name: 'Added (2)' })).toBeVisible()
    await adminPage.getByRole('link', { name: `← ${team.name} meetings` }).click()
    await adminPage.getByRole('link', { name: 'Planning' }).click()
    await expect(adminPage.getByRole('cell', { name: 'Sam' })).toBeVisible()
    await expect(adminPage.getByRole('checkbox').first()).toBeChecked()
    await snap(adminPage, 'an imported meeting')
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
