import { test, expect } from '../fixtures'

test.describe('Sitemap and robots.txt', () => {
  test('give absolute URLs on the running server, from its APP_URL', async ({
    request,
    baseUrl,
  }) => {
    const sitemap = await (await request.get(`${baseUrl}/sitemap.xml`)).text()
    const locs = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])
    expect(locs).toContain(baseUrl)
    expect(locs).toContain(`${baseUrl}/signup`)
    for (const loc of locs) expect(loc.startsWith(baseUrl)).toBe(true)

    const robots = await (await request.get(`${baseUrl}/robots.txt`)).text()
    expect(robots).toContain(`Sitemap: ${baseUrl}/sitemap.xml`)
  })
})
