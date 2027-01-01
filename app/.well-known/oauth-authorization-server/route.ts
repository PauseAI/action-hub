import { authorizationServer } from '@/lib/claude-connections'

// Per request, for the same reason as oauth-protected-resource.
export const dynamic = 'force-dynamic'

export const GET = () => Response.json(authorizationServer())
