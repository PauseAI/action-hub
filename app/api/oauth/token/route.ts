import {
  CLAUDE_CALLBACK,
  CLAUDE_CLIENT_ID,
  mcpAddress,
  redeemCode,
  renew,
} from '@/lib/claude-connections'
import { checkRateLimit } from '@/lib/rate-limit'
import { readBody } from '@/lib/read-body'

const MAX_BODY_BYTES = 10_000

const reply = (body: object, status = 200) =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } })
const refuse = (error: string, status = 400) => reply({ error }, status)

/** Where Claude swaps a code, or a refresh token, for an access token (RFC 6749). */
export async function POST(request: Request): Promise<Response> {
  // Everyone's Claude calls from the same few addresses.
  const { allowed } = checkRateLimit(request, 'oauth:token', { limit: 300, windowMs: 60_000 })
  if (!allowed) return refuse('temporarily_unavailable', 429)

  const text = await readBody(request, MAX_BODY_BYTES)
  if (text === null) return refuse('invalid_request')
  const form = new URLSearchParams(text)
  if (form.get('client_id') !== CLAUDE_CLIENT_ID) return refuse('invalid_client', 401)
  const resource = form.get('resource')
  if (resource !== null && resource !== mcpAddress()) return refuse('invalid_target')

  switch (form.get('grant_type')) {
    case 'authorization_code': {
      if (form.get('redirect_uri') !== CLAUDE_CALLBACK) return refuse('invalid_grant')
      const [code, verifier] = [form.get('code'), form.get('code_verifier')]
      if (!code || !verifier) return refuse('invalid_request')
      const tokens = await redeemCode(code, verifier)
      return tokens ? reply({ token_type: 'Bearer', ...tokens }) : refuse('invalid_grant')
    }
    case 'refresh_token': {
      const token = form.get('refresh_token')
      if (!token) return refuse('invalid_request')
      const tokens = await renew(token)
      return tokens ? reply({ token_type: 'Bearer', ...tokens }) : refuse('invalid_grant')
    }
    default:
      return refuse('unsupported_grant_type')
  }
}
