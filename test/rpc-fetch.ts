import type { RPCHandler } from '@orpc/server/fetch'

/**
 * Routes the browser-side oRPC client (`lib/client.ts`, which speaks over `fetch`) straight
 * into the real router and the test file's own SQLite database — exactly what
 * `app/api/rpc/[...orpc]/route.ts` does, minus the network.
 *
 * The router is loaded on the first request rather than when the setup file runs, so a test
 * file's `vi.mock` of a server-side module (an email sender, Google's token check) is
 * registered before the server code that imports it is evaluated.
 */
let handler:
  | Promise<{
      rpc: RPCHandler<Record<never, never>>
      createContext: (r: Request) => Promise<unknown>
    }>
  | undefined

async function load() {
  const [{ createHandler }, { createContext }] = await Promise.all([
    import('@/server/handler'),
    import('@/server/context'),
  ])
  return { rpc: createHandler(), createContext }
}

let failures = 0
let failingPath: string | undefined
let canned: { path: string; response: Response } | undefined
const requested: string[] = []
let heldPath: string | undefined
let held: { released: Promise<void>; release: () => void } | undefined

/**
 * The next request to a procedure is answered from the database as it is now, but its response
 * reaches the page only once the returned function is called, as a slow network delivers it.
 */
export function holdNextFetch(path: string): () => void {
  let release!: () => void
  const released = new Promise<void>((resolve) => (release = resolve))
  heldPath = path
  held = { released, release }
  return release
}

/**
 * The next request fails as a dropped connection does, before reaching the router; given a
 * procedure's path (`volunteers/lookup`), the next request to that procedure.
 */
export function failNextFetch(path?: string): void {
  failures = 1
  failingPath = path
}

/** The next request to a procedure gets `response`, as from a proxy, and never reaches the router. */
export function answerNextFetch(path: string, response: Response): void {
  canned = { path, response }
}

/** The requests made to a procedure since the test began. */
export const requestsTo = (path: string) => requested.filter((p) => p === `/api/rpc/${path}`)

export function resetRpcFetch(): void {
  failures = 0
  failingPath = undefined
  canned = undefined
  held?.release()
  held = heldPath = undefined
  requested.length = 0
}

const inFlight = new Set<Promise<Response>>()
// Taken before any test can install fake timers, which would never fire it.
const realSetTimeout = globalThis.setTimeout
const nextMacrotask = () => new Promise((resolve) => realSetTimeout(resolve, 0))

/**
 * Lets any held request go, and resolves once none is in flight, including any that the client
 * starts once a response has been read.
 */
export async function settleRpcFetch(): Promise<void> {
  held?.release()
  do {
    await Promise.allSettled(inFlight)
    await nextMacrotask()
  } while (inFlight.size > 0)
}

export function rpcFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const pending = answer(input, init)
  inFlight.add(pending)
  void pending.catch(() => {}).finally(() => inFlight.delete(pending))
  return pending
}

async function answer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  const { pathname } = new URL(request.url)
  requested.push(pathname)
  if (failures > 0 && (!failingPath || pathname === `/api/rpc/${failingPath}`)) {
    failures--
    throw new TypeError('Failed to fetch')
  }
  if (!pathname.startsWith('/api/rpc')) {
    throw new Error(`Unexpected fetch in a component test: ${request.method} ${request.url}`)
  }
  if (canned && pathname === `/api/rpc/${canned.path}`) {
    const { response } = canned
    canned = undefined
    return response
  }
  // Claimed on arrival, so a later request to the same procedure that is answered sooner is
  // never the one held.
  const hold = held && pathname === `/api/rpc/${heldPath}` ? held : undefined
  if (hold) heldPath = undefined
  handler ??= load()
  const { rpc, createContext } = await handler
  // `TEST_RPC_JITTER_MS` delays each request by up to that long at random, so requests are
  // answered out of order as on a loaded machine: a race that needs CI's load shows up locally.
  const jitter = Number(process.env.TEST_RPC_JITTER_MS)
  if (jitter > 0) await new Promise((resolve) => realSetTimeout(resolve, Math.random() * jitter))
  const { response } = await rpc.handle(request, {
    prefix: '/api/rpc',
    context: (await createContext(request)) as Record<never, never>,
  })
  const signal = init?.signal ?? request.signal
  if (hold && !signal.aborted) {
    const aborted = new Promise<void>((resolve) =>
      signal.addEventListener('abort', () => resolve(), { once: true }),
    )
    await Promise.race([hold.released, aborted])
  }
  // A real fetch rejects once its signal is aborted; react-query relies on that to discard a
  // cancelled refetch's result rather than let a stale response overtake a newer one.
  signal.throwIfAborted()
  return response ?? new Response('Not found', { status: 404 })
}

export function installRpcFetch(): void {
  globalThis.fetch = rpcFetch as typeof fetch
}
