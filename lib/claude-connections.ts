import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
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
/** How long a connection lasts without being renewed. */
const REFRESH_TTL_MS = 90 * 24 * 60 * MINUTE_MS
/** How long after it is spent a refresh token still gets the answer it got. */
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

/**
 * The tokens that follow a spent one. Made from it with a salt only the server knows, so that the
 * same one asked about twice has one answer, and nobody can work out the answer without asking.
 */
function successors(spent: string, salt: string, family: string) {
  const make = (kind: string) =>
    createHmac('sha256', salt).update(`${kind}:${spent}`).digest('base64url')
  return { access: ACCESS_PREFIX + make('access'), refresh: `${family}.${make('refresh')}` }
}

const answer = (
  { access, refresh }: ReturnType<typeof successors>,
  scopes: string[],
  accessExpiresAt: Date,
): Tokens => ({
  access_token: access,
  refresh_token: refresh,
  expires_in: Math.round((accessExpiresAt.getTime() - Date.now()) / 1000),
  scope: scopes.join(' '),
})

/** Spends a token, or a code, and gives the connection the ones that follow it. */
async function spend(
  tx: Tx,
  connection: { id: number; scopes: string[] },
  spent: string,
  family: string,
): Promise<Tokens> {
  const salt = secret()
  const next = successors(spent, salt, family)
  const now = Date.now()
  const accessExpiresAt = new Date(now + ACCESS_TTL_MS)
  await tx.claudeConnection.update({
    where: { id: connection.id },
    data: {
      familyHash: hashToken(family),
      accessTokenHash: hashToken(next.access),
      accessExpiresAt,
      refreshTokenHash: hashToken(next.refresh),
      refreshExpiresAt: new Date(now + REFRESH_TTL_MS),
      spentRefreshHash: hashToken(spent),
      renewalSalt: salt,
      refreshedAt: new Date(now),
    },
  })
  return answer(next, connection.scopes, accessExpiresAt)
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
    if (connection.familyHash !== null) {
      await tx.claudeConnection.delete({ where: { id: connection.id } })
      return null
    }
    if (connection.codeExpiresAt <= new Date()) return null
    if (!provesChallenge(verifier, connection.codeChallenge)) return null
    return spend(tx, connection, code, secret())
  })
}

/**
 * Swaps a refresh token for new tokens. For a minute after one is spent it gets the same answer
 * again, as Claude can renew twice at once or miss the answer. Any other old one ends the
 * connection, however old it is, since only a copy would still be about. Null when it is refused.
 *
 * What this misses: someone with a copy who renews within the minute every time gets the same tokens
 * as Claude, so neither is cut off; nor is one who renews when Claude never does again. Catching the
 * first would lock out a Claude that renews twice at once. Disconnecting ends either.
 */
export function renew(refreshToken: string): Promise<Tokens | null> {
  const [family] = refreshToken.split('.')
  const hash = hashToken(refreshToken)
  return prisma.$transaction(async (tx) => {
    const connection = await lockBy(tx, { familyHash: hashToken(family) })
    if (!connection || connection.refreshExpiresAt! <= new Date()) return null
    if (hash === connection.refreshTokenHash) return spend(tx, connection, refreshToken, family)
    const sinceSpent = Date.now() - connection.refreshedAt!.getTime()
    if (hash === connection.spentRefreshHash && sinceSpent <= RETRY_MS) {
      return answer(
        successors(refreshToken, connection.renewalSalt!, family),
        connection.scopes,
        connection.accessExpiresAt!,
      )
    }
    await tx.claudeConnection.delete({ where: { id: connection.id } })
    return null
  })
}

/** The connections Claude can still use. */
export const usableConnections = (now: Date): Prisma.ClaudeConnectionWhereInput => ({
  refreshExpiresAt: { gt: now },
})

/** Deletes connections that have run out, and approvals Claude never came back for. */
export async function dropDeadConnections(now: Date): Promise<number> {
  const { count } = await prisma.claudeConnection.deleteMany({
    where: {
      OR: [
        { refreshExpiresAt: { lte: now } },
        { refreshExpiresAt: null, codeExpiresAt: { lte: now } },
      ],
    },
  })
  return count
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
