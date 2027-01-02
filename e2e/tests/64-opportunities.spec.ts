import { createHash } from 'node:crypto'
import {
  test,
  expect,
  getAlert,
  createApprovedVolunteer,
  readAdminToken,
  signedInPage,
} from '../fixtures'
import { ensureChapter, makeChapterStaff } from '../actions/chapters'
import { selectFilterDropdown } from '../actions/ui'
import { createApiClient } from '../client'
import { fake } from '../fake'
import { OPPORTUNITIES_OPEN_TO_CHAPTERS } from '@/lib/opportunities-launch'

// Kenya's chapter is this spec's alone.
const COUNTRY = 'Kenya'

const inDays = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

test.describe('Opportunities', () => {
  test('A global admin adds one, a chapter lead takes it on, and the admin sees who is on it', async ({
    adminPage,
    browser,
    baseUrl,
    snap,
  }) => {
    test.skip(!OPPORTUNITIES_OPEN_TO_CHAPTERS, 'Leads do not have Opportunities yet')
    const title = `Consultation on ${fake.projectTitle()}`
    const chapterId = await ensureChapter(baseUrl, COUNTRY)
    const lead = await createApprovedVolunteer(baseUrl, { country: COUNTRY })
    await makeChapterStaff(baseUrl, lead.id, chapterId, 'LEAD')

    await adminPage.goto(`${baseUrl}/opportunities`)
    await adminPage.getByRole('link', { name: 'Add an opportunity' }).click()
    await adminPage.getByLabel('Title').fill(title)
    await adminPage
      .getByLabel('What it is and why it matters')
      .fill('A made-up ministry wants views on its draft strategy.')
    await adminPage.getByLabel('What to do next').fill('Send a two-page response')
    await adminPage
      .getByLabel('Step-by-step guide')
      .fill('## Steps\n\n- [ ] Read the draft\n- [ ] Write the response')
    await adminPage.getByLabel('Act by').fill(inDays(9))
    await adminPage.getByRole('button', { name: 'Add opportunity' }).click()
    await expect(getAlert(adminPage)).toContainText('Choose a country', { timeout: 10_000 })
    await selectFilterDropdown(adminPage, 'Add a country', COUNTRY)
    await snap(adminPage, 'form filled in')
    await adminPage.getByRole('button', { name: 'Add opportunity' }).click()
    await expect(adminPage.getByRole('heading', { name: title })).toBeVisible({ timeout: 10_000 })

    const leadPage = await signedInPage(browser, lead.token)
    try {
      await leadPage.goto(`${baseUrl}/opportunities`)
      const own = leadPage.getByRole('region', { name: `For ${COUNTRY}` })
      await expect(own.getByRole('link', { name: title })).toBeVisible({ timeout: 10_000 })
      await own.getByRole('button', { name: `We're doing this: ${title}` }).click()
      await expect(own.getByRole('button', { name: `Mark as done: ${title}` })).toBeVisible({
        timeout: 10_000,
      })
      await snap(leadPage, 'list with an answer')
      await own.getByRole('link', { name: title }).click()
      await expect(leadPage.getByRole('heading', { name: 'Steps', exact: true })).toBeVisible({
        timeout: 10_000,
      })
      await leadPage.getByLabel('Note for other chapters').fill('Drafting with a partner')
      await leadPage.getByRole('button', { name: 'Save note and link' }).click()
      await expect(
        leadPage.getByRole('list', { name: 'Answers' }).getByText('Drafting with a partner'),
      ).toBeVisible({ timeout: 10_000 })
    } finally {
      await leadPage.context().close()
    }

    await adminPage.reload()
    const answers = adminPage.getByRole('list', { name: 'Answers' })
    await expect(answers).toContainText(COUNTRY, { timeout: 10_000 })
    await adminPage.getByRole('button', { name: 'History of answers' }).click()
    await expect(
      adminPage.getByRole('list', { name: 'History of answers' }).getByRole('listitem'),
    ).toHaveCount(2)
  })

  test('A global admin adds one and takes it on for PauseAI Global; a lead is turned away', async ({
    adminPage,
    browser,
    baseUrl,
    snap,
  }) => {
    test.skip(OPPORTUNITIES_OPEN_TO_CHAPTERS, 'Leads have Opportunities')
    const title = `Summit on ${fake.projectTitle()}`
    await adminPage.goto(`${baseUrl}/opportunities`)
    await adminPage.getByRole('link', { name: 'Add an opportunity' }).click()
    await adminPage.getByLabel('Title').fill(title)
    await adminPage.getByLabel('What it is and why it matters').fill('A made-up summit.')
    await adminPage.getByLabel('Step-by-step guide').fill('## Steps\n\n- [ ] Register')
    await adminPage.getByLabel('Act by').fill(inDays(9))
    await selectFilterDropdown(adminPage, 'Add a country', COUNTRY)
    await snap(adminPage, 'form filled in')
    await adminPage.getByRole('button', { name: 'Add opportunity' }).click()
    await expect(adminPage.getByRole('heading', { name: title })).toBeVisible({ timeout: 10_000 })
    await adminPage.getByRole('button', { name: `We're doing this: ${title}` }).click()
    await expect(adminPage.getByRole('list', { name: 'Answers' })).toContainText('PauseAI Global', {
      timeout: 10_000,
    })
    await adminPage.getByRole('link', { name: 'All opportunities' }).click()
    await adminPage.getByRole('button', { name: `More about ${title}` }).click()
    await expect(adminPage.getByRole('button', { name: `Mark as done: ${title}` })).toBeVisible({
      timeout: 10_000,
    })
    await snap(adminPage, 'list with an answer')

    const chapterId = await ensureChapter(baseUrl, COUNTRY)
    const lead = await createApprovedVolunteer(baseUrl, { country: COUNTRY })
    await makeChapterStaff(baseUrl, lead.id, chapterId, 'LEAD')
    const leadPage = await signedInPage(browser, lead.token)
    try {
      await leadPage.goto(`${baseUrl}/admin`)
      await expect(leadPage.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 10_000 })
      await expect(leadPage.getByRole('link', { name: 'Opportunities' })).toHaveCount(0)
      await leadPage.goto(`${baseUrl}/opportunities`)
      await expect(leadPage).toHaveURL(/\/projects/, { timeout: 10_000 })
    } finally {
      await leadPage.context().close()
    }
  })

  test('A global admin finds one in the list, on a phone too, and comes back to the same view', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    const admin = createApiClient(baseUrl, readAdminToken(baseUrl))
    const place = fake.projectTitle()
    const titles = { election: `Election in ${place}`, summit: `Summit in ${place}` }
    for (const [type, title] of [
      ['ELECTION', titles.election],
      ['CONFERENCE', titles.summit],
    ] as const) {
      const added = await admin.admin.opportunities.create({
        body: {
          title,
          summary: 'Made up',
          type,
          importance: 'HIGH',
          level: 'COUNTRY',
          countries: [COUNTRY],
          actionDeadline: inDays(9),
        },
      })
      expect(added.status).toBe(200)
    }
    const election = adminPage.getByRole('link', { name: titles.election })
    const summit = adminPage.getByRole('link', { name: titles.summit })

    await adminPage.goto(`${baseUrl}/opportunities`)
    // The row of filters is for wider screens; the phone's sheet comes further down.
    await adminPage.setViewportSize({ width: 1280, height: 800 })
    await adminPage.getByRole('searchbox', { name: 'Search' }).fill(place)
    await expect(summit).toBeVisible({ timeout: 10_000 })
    await adminPage.getByRole('button', { name: 'Show more filters' }).click()
    await selectFilterDropdown(adminPage, 'Type', 'Election')
    await expect(summit).toHaveCount(0)
    await expect(adminPage.getByText(/^1 of \d+ match$/)).toBeVisible()
    await snap(adminPage, 'list narrowed')

    await election.click()
    await expect(adminPage).toHaveURL(/\/opportunities\/\d+$/, { timeout: 10_000 })
    await adminPage.goBack()
    await expect(election).toBeVisible({ timeout: 10_000 })
    await expect(summit).toHaveCount(0)
    await expect(adminPage.getByRole('searchbox', { name: 'Search' })).toHaveValue(place)
    await election.click()
    await adminPage.getByRole('link', { name: 'All opportunities' }).click()
    await expect(election).toBeVisible({ timeout: 10_000 })
    await expect(summit).toHaveCount(0)

    // The menu leads to the plain list, from a narrowed one too.
    const back = adminPage.url()
    await adminPage.getByRole('link', { name: 'Opportunities', exact: true }).click()
    await expect(summit).toBeVisible()
    await expect(adminPage.getByRole('searchbox', { name: 'Search' })).toHaveValue('')
    await adminPage.goto(back)

    await adminPage.setViewportSize({ width: 390, height: 844 })
    await expect(adminPage.getByRole('button', { name: /^Country or region/ })).toBeHidden()
    // The list comes soon after the top of a phone's screen, whatever else the page offers.
    const searchTop = await adminPage
      .getByRole('searchbox', { name: 'Search' })
      .evaluate((el) => el.getBoundingClientRect().top + window.scrollY)
    expect(searchTop).toBeLessThan(330)
    await adminPage.getByRole('button', { name: 'Show filters (1)' }).click()
    const sheet = adminPage.getByRole('dialog', { name: 'Filters' })
    await expect(sheet.getByRole('button', { name: 'Type' })).toContainText('Election')
    await snap(adminPage, 'filters open on a phone')
    // The last one's list opens where all of it can be seen, and Escape closes only the list.
    await sheet.getByRole('button', { name: 'Guide' }).click()
    await expect(adminPage.getByRole('option', { name: 'Needs a guide' })).toBeInViewport({
      ratio: 1,
    })
    await adminPage.keyboard.press('Escape')
    await expect(adminPage.getByRole('listbox')).toHaveCount(0)
    await expect(sheet).toBeVisible()
    await sheet.getByRole('button', { name: 'Show 1 result' }).click()
    await expect(sheet).toHaveCount(0)
    await adminPage.getByRole('button', { name: 'Clear filters' }).first().click()
    await expect(summit).toBeVisible()
    await expect(adminPage).toHaveURL(`${baseUrl}/opportunities`)
  })

  test('A global admin makes an organiser, who adds an opportunity but reaches no admin page', async ({
    adminPage,
    browser,
    baseUrl,
    snap,
  }) => {
    const person = await createApprovedVolunteer(baseUrl, { country: 'UK' })
    await adminPage.goto(`${baseUrl}/admin/team`)
    const section = adminPage.getByRole('region', { name: 'Global community organisers' })
    await expect(section).toBeVisible({ timeout: 10_000 })
    await selectFilterDropdown(adminPage, 'Volunteer to make an organiser', person.name, section)
    await section.getByRole('button', { name: 'Appoint organiser' }).click()
    await expect(
      section.getByRole('button', { name: `Remove ${person.name} as an organiser` }),
    ).toBeVisible({ timeout: 10_000 })
    await snap(adminPage, 'organiser appointed')

    const page = await signedInPage(browser, person.token)
    try {
      const title = `Organised ${fake.projectTitle()}`
      await page.goto(`${baseUrl}/opportunities/new`)
      await page.getByLabel('Title').fill(title)
      await page.getByLabel('What it is and why it matters').fill('A made-up event.')
      await page.getByText('For all chapters').click()
      await page.getByRole('button', { name: 'Add opportunity' }).click()
      await expect(page.getByRole('heading', { name: title })).toBeVisible({ timeout: 10_000 })
      await snap(page, 'organiser adds one')
      for (const path of ['/admin', '/admin/applications', '/admin/bugs']) {
        await page.goto(`${baseUrl}${path}`)
        await expect(page).toHaveURL(/\/projects/, { timeout: 10_000 })
      }
    } finally {
      await page.context().close()
    }
  })

  test('A global admin sees what a file would import, then imports it', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    const title = `Imported ${fake.projectTitle()}`
    const entry = {
      externalRef: title,
      title,
      summary: 'A made-up conference',
      type: 'Conference or summit',
      importance: 'medium',
      level: 'country',
      allChapters: false,
      countries: ['Ghana'],
      source: 'person',
      answers: [{ chapter: 'PauseAI Global', status: 'doing' }],
      unassignedStatus: 'Someone may be on it',
    }
    const opportunities = [
      entry,
      { ...entry, externalRef: `${title} 2`, title: 'A made-up entry', countries: ['Atlantis'] },
    ]
    await adminPage.goto(`${baseUrl}/opportunities`)
    await adminPage.getByRole('link', { name: 'Import' }).click()
    await adminPage.getByLabel('Export file (JSON)').setInputFiles({
      name: 'export.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ version: 2, opportunities })),
    })
    await expect(adminPage.getByRole('region', { name: 'Will be added (1)' })).toContainText(
      title,
      { timeout: 10_000 },
    )
    await expect(adminPage.getByRole('region', { name: 'Cannot be imported (1)' })).toContainText(
      'Atlantis',
    )
    await snap(adminPage, 'dry run')
    await adminPage.getByRole('button', { name: 'Import 1' }).click()
    await expect(adminPage.getByRole('region', { name: 'Added (1)' })).toBeVisible({
      timeout: 10_000,
    })
    await adminPage.getByRole('link', { name: 'All opportunities' }).click()
    await expect(adminPage.getByRole('link', { name: title })).toBeVisible({ timeout: 10_000 })
  })

  test('An organiser signs in from Claude, which can then read opportunities until disconnected', async ({
    browser,
    baseUrl,
    snap,
  }) => {
    const person = await createApprovedVolunteer(baseUrl, { country: 'UK' })
    const admin = createApiClient(baseUrl, readAdminToken(baseUrl))
    const made = await admin.admin.organisers.appoint({ body: { volunteerId: person.id } })
    expect(made.status).toBe(200)

    // What Claude does first: ask, and be told where to sign in.
    const asked = await fetch(`${baseUrl}/api/mcp`, { method: 'POST', body: '{}' })
    expect(asked.status).toBe(401)
    expect(asked.headers.get('www-authenticate')).toContain('/.well-known/oauth-protected-resource')
    for (const path of ['oauth-protected-resource/api/mcp', 'oauth-authorization-server']) {
      expect((await fetch(`${baseUrl}/.well-known/${path}`)).status).toBe(200)
    }

    const verifier = 'v'.repeat(43)
    const callback = 'https://claude.ai/api/mcp/auth_callback'
    const client = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
    const signIn = new URLSearchParams({
      client_id: client,
      redirect_uri: callback,
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      state: 'from-claude',
    })
    const page = await signedInPage(browser, person.token)
    try {
      await page.route(`${callback}*`, (route) => route.fulfill({ body: 'Back in Claude' }))
      await page.goto(`${baseUrl}/oauth/authorize?${signIn}`)
      await expect(page.getByRole('main').getByText(person.name)).toBeVisible({ timeout: 10_000 })
      await snap(page, 'allow Claude')
      await page.getByRole('button', { name: 'Allow', exact: true }).click()
      await expect(page.getByText('Back in Claude')).toBeVisible({ timeout: 10_000 })
      const code = new URL(page.url()).searchParams.get('code')!

      const swapped = await fetch(`${baseUrl}/api/oauth/token`, {
        method: 'POST',
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          client_id: client,
          redirect_uri: callback,
          code,
          code_verifier: verifier,
        }),
      })
      const { access_token: access } = (await swapped.json()) as { access_token: string }
      const list = () =>
        fetch(`${baseUrl}/api/mcp`, {
          method: 'POST',
          headers: {
            authorization: `Bearer ${access}`,
            'content-type': 'application/json',
            accept: 'application/json, text/event-stream',
          },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'list_opportunities', arguments: {} },
          }),
        })
      expect((await list()).status).toBe(200)

      await page.goto(`${baseUrl}/opportunities/connect-claude`)
      await expect(page.getByText(/^Last connected/)).toBeVisible({ timeout: 10_000 })
      await snap(page, 'Claude connected')
      await page.getByRole('button', { name: 'Disconnect' }).click()
      await expect(page.getByText(/Not connected yet/)).toBeVisible({ timeout: 10_000 })
      expect((await list()).status).toBe(401)
    } finally {
      await page.context().close()
    }
  })

  test('A global admin says what to look for in a country', async ({
    adminPage,
    baseUrl,
    snap,
  }) => {
    const targets = `The office for ${fake.projectTitle()}`
    await adminPage.goto(`${baseUrl}/opportunities`)
    await adminPage.getByRole('link', { name: 'Countries' }).click()
    await selectFilterDropdown(adminPage, 'Add a country', 'Peru')
    const peru = adminPage.getByRole('region', { name: 'Peru' })
    await peru.getByLabel('Languages to search in').fill('Spanish, Quechua')
    await peru.getByLabel('Key targets').fill(targets)
    await snap(adminPage, 'adding a country')
    await peru.getByRole('button', { name: 'Save' }).click()
    await expect(peru.getByRole('button', { name: 'Edit Peru' })).toBeVisible({ timeout: 10_000 })
    await adminPage.reload()
    await expect(peru).toContainText(targets, { timeout: 10_000 })
  })

  test('A member who runs no chapter is turned away', async ({ volunteer, baseUrl }) => {
    const admin = createApiClient(baseUrl, readAdminToken(baseUrl))
    const title = `Election in ${fake.projectTitle()}`
    const added = await admin.admin.opportunities.create({
      body: {
        title,
        summary: 'A made-up election',
        type: 'ELECTION',
        importance: 'LOW',
        level: 'GLOBAL',
        countries: [],
      },
    })
    expect(added.status).toBe(200)
    await volunteer.page.goto(`${baseUrl}/opportunities/${added.body.id}`)
    await expect(volunteer.page).toHaveURL(/\/projects/, { timeout: 10_000 })
    await expect(volunteer.page.getByText(title)).toHaveCount(0)
  })
})
