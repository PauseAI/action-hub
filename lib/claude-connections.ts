import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Prisma, Volunteer } from '@/generated/prisma/client'
import type { ApiTokenScope } from './api-token-scopes'
import { extractToken, hashToken, withGlobalAdmin } from './auth'
import { env } from './env'
import { prisma } from './prisma'

/**
 * Signing in to Action Hub from Claude: OAuth 2.1 for one client. Claude's own apps are the only
 * ones accepted, by the address of the document Anthropic publishes for them, and a code is sent
 * only to that document's one callback. So there is no registering of clients, and nothing is
 * fetched while someone signs in.
 *
 * https://claude.com/docs/connectors/building/authentication
 */
export const CLAUDE_CLIENT_ID = 'https://claude.ai/oauth/mcp-oauth-client-metadata'
export const CLAUDE_CALLBACK = 'https://claude.ai/api/mcp/auth_callback'

/** All a connection can hold, whoever approves it. */
export const CONNECTION_SCOPES = [
  'opportunities:read',
  'opportunities:write',
] as const satisfies readonly ApiTokenScope[]

const MINUTE_MS = 60 * 1000
const CODE_TTL_MS = 2 * MINUTE_MS
const ACCESS_TTL_MS = 60 * MINUTE_MS
/** How long a connection lasts unused. */
const REFRESH_TTL_MS = 90 * 24 * 60 * MINUTE_MS
/** Claude may send a refresh token again when the answer to it was lost on the way. */
const RETRY_MS = MINUTE_MS

const ACCESS_PREFIX = 'cla_'

/** The address of the MCP server, as people give it to Claude. */
export const mcpAddress = () => `${env.APP_URL}/api/mcp`

const secret = (prefix = '') => prefix + randomBytes(32).toString('base64url')

/** Where Claude finds out how to sign in to the MCP server (RFC 9728). */
export const protectedResource = () => ({
  resource: mcpAddress(),
  authorization_servers: [env.APP_URL],
  scopes_supported: CONNECTION_SCOPES,
  bearer_methods_supported: ['header'],
})

/** What the sign-in offers (RFC 8414). */
export const authorizationServer = () => ({
  issuer: env.APP_URL,
  authorization_endpoint: `${env.APP_URL}/oauth/authorize`,
  token_endpoint: `${env.APP_URL}/api/oauth/token`,
  scopes_supported: CONNECTION_SCOPES,
  response_types_supported: ['code'],
  grant_types_supported: ['authorization_code', 'refresh_token'],
  token_endpoint_auth_methods_supported: ['none'],
  code_challenge_methods_supported: ['S256'],
  client_id_metadata_document_supported: true,
})

/** The header of a 401 that has Claude offer to sign in. */
export const signInChallenge = () =>
  `Bearer resource_metadata="${env.APP_URL}/.well-known/oauth-protected-resource/api/mcp", ` +
  `scope="${CONNECTION_SCOPES.join(' ')}"`

/** The query of a request to sign in. */
export type SignInRequest = {
  client_id?: string
  redirect_uri?: string
  response_type?: string
  code_challenge?: string
  code_challenge_method?: string
  scope?: string
  state?: string
  resource?: string
}

/** The scopes a request asks for, or why it is refused. */
export function readSignInRequest(
  r: SignInRequest,
): { scopes: ApiTokenScope[] } | { problem: string } {
  if (r.client_id !== CLAUDE_CLIENT_ID || r.redirect_uri !== CLAUDE_CALLBACK) {
    return { problem: 'Only Claude can connect to Action Hub.' }
  }
  if (
    r.response_type !== 'code' ||
    r.code_challenge_method !== 'S256' ||
    !/^[\w-]{43}$/.test(r.code_challenge ?? '') ||
    (r.resource !== undefined && r.resource !== mcpAddress())
  ) {
    return { problem: 'Claude sent a request Action Hub does not understand.' }
  }
  const asked = r.scope?.split(' ').filter(Boolean) ?? []
  const scopes = CONNECTION_SCOPES.filter((s) => asked.length === 0 || asked.includes(s))
  return scopes.length > 0 ? { scopes } : { problem: 'Claude asked for nothing it can have here.' }
}

/** Records an approval, and returns where to send the person so that Claude can finish. */
export async function approveConnection(
  volunteerId: number,
  scopes: ApiTokenScope[],
  request: SignInRequest,
): Promise<string> {
  const code = secret()
  // Approvals Claude never came back for.
  await prisma.claudeConnection.deleteMany({
    where: { volunteerId, refreshTokenHash: null, codeExpiresAt: { lt: new Date() } },
  })
  await prisma.claudeConnection.create({
    data: {
      volunteerId,
      scopes,
      codeHash: hashToken(code),
      codeExpiresAt: new Date(Date.now() + CODE_TTL_MS),
      codeChallenge: request.code_challenge!,
    },
  })
  return callback({ code, state: request.state })
}

/** Where to send someone who said no. */
export const refusal = (request: SignInRequest) =>
  callback({ error: 'access_denied', state: request.state })

function callback(answer: Record<string, string | undefined>): string {
  const url = new URL(CLAUDE_CALLBACK)
  for (const [key, value] of Object.entries(answer)) {
    if (value !== undefined) url.searchParams.set(key, value)
  }
  return url.toString()
}

type Tokens = { access_token: string; refresh_token: string; expires_in: number; scope: string }
type Tx = Prisma.TransactionClient

/** Finds a connection by one of its hashes, and has anyone else using it wait. */
async function lockBy(
  tx: Tx,
  where: Prisma.ClaudeConnectionWhereInput,
): Promise<Prisma.ClaudeConnectionGetPayload<object> | null> {
  const found = await tx.claudeConnection.findFirst({ where, select: { id: true } })
  if (!found) return null
  await tx.$queryRaw`SELECT id FROM claude_connections WHERE id = ${found.id} FOR UPDATE`
  // Read once it is ours: whoever held it may have changed or deleted it.
  return tx.claudeConnection.findFirst({ where: { AND: [{ id: found.id }, where] } })
}

/** Gives a connection new tokens. The one just spent is kept, to know it if it is seen again. */
async function issue(
  tx: Tx,
  connection: { id: number; scopes: string[] },
  spent: string | null,
): Promise<Tokens> {
  const [access, refresh] = [secret(ACCESS_PREFIX), secret()]
  const now = Date.now()
  await tx.claudeConnection.update({
    where: { id: connection.id },
    data: {
      accessTokenHash: hashToken(access),
      accessExpiresAt: new Date(now + ACCESS_TTL_MS),
      refreshTokenHash: hashToken(refresh),
      refreshExpiresAt: new Date(now + REFRESH_TTL_MS),
      previousRefreshHash: spent,
      refreshedAt: new Date(now),
    },
  })
  return {
    access_token: access,
    refresh_token: refresh,
    expires_in: ACCESS_TTL_MS / 1000,
    scope: connection.scopes.join(' '),
  }
}

function provesChallenge(verifier: string, challenge: string): boolean {
  const given = createHash('sha256').update(verifier).digest()
  const expected = Buffer.from(challenge, 'base64url')
  return given.length === expected.length && timingSafeEqual(given, expected)
}

/**
 * Swaps an approval's code for tokens, once. A code brought a second time ends the connection, as
 * someone else may hold it. Null when it is refused.
 */
export function redeemCode(code: string, verifier: string): Promise<Tokens | null> {
  return prisma.$transaction(async (tx) => {
    const connection = await lockBy(tx, { codeHash: hashToken(code) })
    if (!connection) return null
    if (connection.refreshTokenHash !== null) {
      await tx.claudeConnection.delete({ where: { id: connection.id } })
      return null
    }
    if (connection.codeExpiresAt <= new Date()) return null
    if (!provesChallenge(verifier, connection.codeChallenge)) return null
    return issue(tx, connection, null)
  })
}

/**
 * Swaps a refresh token for new tokens. One already spent ends the connection, unless it comes
 * straight back, as it does when Claude never got the answer. Null when it is refused.
 */
export function renew(refreshToken: string): Promise<Tokens | null> {
  const hash = hashToken(refreshToken)
  return prisma.$transaction(async (tx) => {
    const connection = await lockBy(tx, {
      OR: [{ refreshTokenHash: hash }, { previousRefreshHash: hash }],
    })
    if (!connection || connection.refreshExpiresAt! <= new Date()) return null
    const spent = connection.previousRefreshHash === hash
    if (spent && Date.now() - connection.refreshedAt!.getTime() > RETRY_MS) {
      await tx.claudeConnection.delete({ where: { id: connection.id } })
      return null
    }
    return issue(tx, connection, hash)
  })
}

/** Whose Claude an Authorization header is from, and what its connection may do, or null. */
export async function authenticateClaude(
  authorization: string | null | undefined,
): Promise<{ volunteer: Volunteer; scopes: ApiTokenScope[] } | null> {
  const token = extractToken(authorization)
  if (!token?.startsWith(ACCESS_PREFIX)) return null
  const connection = await prisma.claudeConnection.findUnique({
    where: { accessTokenHash: hashToken(token) },
    include: { volunteer: true },
  })
  if (!connection || connection.accessExpiresAt! <= new Date()) return null
  if (connection.volunteer.deletedAt || connection.volunteer.suspendedAt) return null
  // Fire-and-forget: a failed touch should not fail the request it came with.
  prisma.claudeConnection
    .updateMany({ where: { id: connection.id }, data: { lastUsedAt: new Date() } })
    .catch(() => {})
  return {
    volunteer: await withGlobalAdmin(connection.volunteer),
    scopes: connection.scopes as ApiTokenScope[],
  }
}
