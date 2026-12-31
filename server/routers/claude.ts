import { ORPCError } from '@orpc/server'
import { z } from 'zod'
import { API_TOKEN_SCOPES } from '@/lib/api-token-scopes'
import {
  approveConnection,
  CLAUDE_CALLBACK,
  mcpAddress,
  readSignInRequest,
  refusal,
  usableConnections,
} from '@/lib/claude-connections'
import { prisma } from '@/lib/prisma'
import { opportunityManagerProcedure, publicProcedure } from '../procedures'

const param = z.string().max(2000).optional()
const SignInInput = z.object({
  client_id: param,
  redirect_uri: param,
  response_type: param,
  code_challenge: param,
  code_challenge_method: param,
  scope: param,
  state: param,
  resource: param,
})

function scopesAsked(input: z.output<typeof SignInInput>) {
  const read = readSignInRequest(input)
  if ('problem' in read) throw new ORPCError('BAD_REQUEST', { message: read.problem })
  return read.scopes
}

/** Connecting someone's Claude to Action Hub by signing in (lib/claude-connections.ts). */
export const claudeRouter = {
  /** What Claude asks to be able to do, in words, and where the answer goes. */
  signInRequest: publicProcedure.input(SignInInput).handler(({ input }) => ({
    permissions: scopesAsked(input).map((scope) => API_TOKEN_SCOPES[scope]),
    returnsTo: new URL(CLAUDE_CALLBACK).host,
  })),

  /** Connects the caller's Claude, and returns where to send them. */
  approve: opportunityManagerProcedure.input(SignInInput).handler(async ({ input, context }) => ({
    redirectTo: await approveConnection(context.volunteer.id, scopesAsked(input), input),
  })),

  /** Where to send someone who does not want to connect. */
  decline: publicProcedure.input(SignInInput).handler(({ input }) => {
    scopesAsked(input)
    return { redirectTo: refusal(input) }
  }),

  /** The address to give Claude, and the caller's connections. */
  connections: opportunityManagerProcedure.handler(async ({ context }) => ({
    address: mcpAddress(),
    connections: await prisma.claudeConnection.findMany({
      where: { volunteerId: context.volunteer.id, ...usableConnections(new Date()) },
      select: { id: true, createdAt: true, lastUsedAt: true },
      orderBy: { createdAt: 'desc' },
    }),
  })),

  disconnect: opportunityManagerProcedure
    .input(z.object({ id: z.number().int() }))
    .handler(async ({ input, context }) => {
      const { count } = await prisma.claudeConnection.deleteMany({
        where: { id: input.id, volunteerId: context.volunteer.id },
      })
      if (!count) throw new ORPCError('NOT_FOUND', { message: 'Connection not found' })
      return { message: 'Claude is disconnected' }
    }),
}
