import { test, expect } from '../fixtures'
import { IS_LOCAL } from '../config'

test.describe('Sitemap and robots.txt', () => {
  test('give absolute URLs on the running server, from its APP_URL', async ({
    request,
    baseUrl,
  }) => {
    test.skip(!IS_LOCAL, "a remote server's APP_URL need not be the address the tests reach it by")
    const sitemap = await (await request.get(`${baseUrl}/sitemap.xml`)).text()
    const locs = [...sitemap.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1])
    expect(locs).toContain(baseUrl)
    expect(locs).toContain(`${baseUrl}/signup`)
    for (const loc of locs) expect(URL.parse(loc)?.origin).toBe(baseUrl)

    const robots = await (await request.get(`${baseUrl}/robots.txt`)).text()
    expect(robots).toContain(`Sitemap: ${baseUrl}/sitemap.xml`)
  })
})
