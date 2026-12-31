import { protectedResource } from '@/lib/claude-connections'

// APP_URL is a runtime variable, unset while the image is built, so this is made per request.
export const dynamic = 'force-dynamic'

/** Served with and without the MCP server's path after it, as Claude asks for either. */
export const GET = () => Response.json(protectedResource())
