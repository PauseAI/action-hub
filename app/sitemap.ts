import type { MetadataRoute } from 'next'
import { env } from '@/lib/env'

// APP_URL is a runtime variable, unset while the image is built, so this is made per request.
export const dynamic = 'force-dynamic'

export default function sitemap(): MetadataRoute.Sitemap {
  const routes = [
    '',
    '/login',
    '/signup',
    '/forgot-password',
    '/privacy',
    '/terms',
    '/local-groups',
  ]

  return routes.map((route) => ({
    url: `${env.APP_URL}${route}`,
    lastModified: new Date(),
  }))
}
