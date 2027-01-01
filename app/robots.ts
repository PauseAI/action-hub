import type { MetadataRoute } from 'next'
import { env } from '@/lib/env'

// Per request, for the same reason as sitemap.ts.
export const dynamic = 'force-dynamic'

export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: '*',
      allow: '/',
      disallow: [
        '/admin',
        '/api',
        '/oauth',
        '/dashboard',
        '/settings',
        '/profile',
        '/bugs',
        '/projects',
        '/quick-tasks',
        '/tasks',
        '/teams',
        '/suggest',
        '/suggest-team',
        '/suggest-local-group',
        '/verify-email',
        '/reset-password',
        '/accept-invite',
        '/merge-accounts',
        '/confirm-merge',
        '/onboarding',
      ],
    },
    sitemap: `${env.APP_URL}/sitemap.xml`,
  }
}
