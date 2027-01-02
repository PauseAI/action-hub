import { createServer, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SesTransport } from './email-transport'
import { env } from './env'

/** Stands in for SES itself, so that the AWS client's own retries and waiting are the real ones. */
let server: Server
let requests = 0
let respond: (res: ServerResponse) => void

beforeEach(async () => {
  requests = 0
  server = createServer((_, res) => {
    requests++
    respond(res)
  })
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  vi.stubEnv('AWS_ENDPOINT_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`)
  vi.stubEnv('AWS_ACCESS_KEY_ID', 'made-up')
  vi.stubEnv('AWS_SECRET_ACCESS_KEY', 'made-up')
  vi.stubEnv('AWS_REGION', 'eu-west-2')
  vi.stubEnv('FROM_EMAIL', 'hub@example.org')
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  server.closeAllConnections()
  server.close()
})

const deliver = (once?: boolean) =>
  new SesTransport(env).deliver({ to: 'group@example.org', subject: 'S', html: 'H', once })

describe('an email that must go at most once', () => {
  it('is tried once when the connection drops, where others are tried again', async () => {
    respond = (res) => res.destroy()
    expect(await deliver(true)).toMatchObject({ accepted: false, reason: 'unavailable' })
    expect(requests).toBe(1)
    await deliver()
    expect(requests).toBeGreaterThan(2)
  })

  it('is given up on when no answer comes', async () => {
    respond = () => {}
    const limit = vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => {
      const stop = new AbortController()
      setTimeout(() => stop.abort(), 200)
      return stop.signal
    })
    expect(await deliver(true)).toMatchObject({ accepted: false, reason: 'unavailable' })
    expect(limit).toHaveBeenCalledWith(20_000)
    expect(requests).toBe(1)
  })

  it('is accepted like any other', async () => {
    respond = (res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ MessageId: 'm-1' }))
    }
    expect(await deliver(true)).toEqual({ accepted: true, provider: 'ses', messageId: 'm-1' })
  })
})
