import { afterEach, describe, it, expect, vi } from 'vitest'
import { HttpLumaClient, lumaClient, lumaIsLive, setLumaClient } from './luma'
import { luma } from '@/test/fakes/luma'

type Sent = { url: string; method: string; headers: Record<string, string>; body: unknown }

/** A fetch that records each request and answers with the next of `replies`. */
function fakeFetch(...replies: Array<{ status?: number; body: unknown }>) {
  const sent: Sent[] = []
  const fetchFn = (async (url: URL | string, init: RequestInit) => {
    sent.push({
      url: url.toString(),
      method: init.method!,
      headers: init.headers as Record<string, string>,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body,
    })
    const reply = replies.shift()!
    return new Response(JSON.stringify(reply.body), { status: reply.status ?? 200 })
  }) as unknown as typeof fetch
  return { sent, client: new HttpLumaClient('key-1', fetchFn) }
}

const event = {
  name: 'Welcome call',
  startAt: new Date('2026-12-02T14:00:00Z'),
  endAt: new Date('2026-12-02T15:00:00Z'),
  descriptionMd: 'Hello',
  meetingUrl: 'https://meet.google.com/x',
  coverUrl: 'https://images.lumacdn.com/uploads/cover.png',
}

describe('HttpLumaClient', () => {
  it('creates an event with the calendar key and the Meet link', async () => {
    const { sent, client } = fakeFetch({ body: { id: 'evt-1' } })
    expect(await client.createEvent(event)).toBe('evt-1')
    expect(sent[0]).toMatchObject({
      url: 'https://public-api.luma.com/v1/events/create',
      method: 'POST',
      headers: { 'x-luma-api-key': 'key-1' },
      body: {
        name: 'Welcome call',
        start_at: '2026-12-02T14:00:00.000Z',
        end_at: '2026-12-02T15:00:00.000Z',
        timezone: 'Etc/UTC',
        description_md: 'Hello',
        meeting_url: 'https://meet.google.com/x',
        cover_url: 'https://images.lumacdn.com/uploads/cover.png',
      },
    })
  })

  it('updates an event by id, leaving out a Meet link it does not have', async () => {
    const { sent, client } = fakeFetch({ body: {} }, { body: {} })
    await client.updateEvent('evt-1', { ...event, meetingUrl: null })
    expect(sent[0].url).toBe('https://public-api.luma.com/v1/events/update')
    expect(sent[0].body).toMatchObject({ event_id: 'evt-1', cover_url: event.coverUrl })
    expect(sent[0].body).not.toHaveProperty('meeting_url')
    await client.updateEvent('evt-1', event)
    expect(sent[1].body).toMatchObject({ meeting_url: event.meetingUrl })
  })

  it('reads an event’s page and approved registrations', async () => {
    const { sent, client } = fakeFetch(
      { body: { url: 'https://luma.com/abc', guest_counts: { approved: { guests: 4 } } } },
      { body: {} },
    )
    expect(await client.getEvent('evt-1')).toEqual({
      url: 'https://luma.com/abc',
      approvedGuests: 4,
    })
    expect(sent[0]).toMatchObject({
      url: 'https://public-api.luma.com/v1/events/get?event_id=evt-1',
      method: 'GET',
      body: undefined,
    })
    expect(await client.getEvent('evt-2')).toEqual({ url: null, approvedGuests: null })
  })

  it('cancels in two steps, with the token the first gives', async () => {
    const { sent, client } = fakeFetch({ body: { cancellation_token: 'tok' } }, { body: {} })
    await client.cancelEvent('evt-1')
    expect(sent.map((s) => [s.url, s.body])).toEqual([
      ['https://public-api.luma.com/v1/events/cancel/request', { event_id: 'evt-1' }],
      [
        'https://public-api.luma.com/v1/events/cancel',
        { event_id: 'evt-1', cancellation_token: 'tok' },
      ],
    ])
  })

  it('adds a host who can manage the event and shows on its page, and removes them', async () => {
    const { sent, client } = fakeFetch({ body: {} }, { body: {} })
    await client.addHost('evt-1', { email: 'jo@pauseai.info', name: 'Jo' })
    await client.removeHost('evt-1', 'jo@pauseai.info')
    expect(sent.map((s) => [s.url, s.body])).toEqual([
      [
        'https://public-api.luma.com/v1/events/hosts/add',
        {
          event_id: 'evt-1',
          email: 'jo@pauseai.info',
          name: 'Jo',
          access_level: 'manager',
          is_visible: true,
        },
      ],
      [
        'https://public-api.luma.com/v1/events/hosts/remove',
        { event_id: 'evt-1', email: 'jo@pauseai.info' },
      ],
    ])
  })

  it('uploads a cover where Luma says, without the key, and returns its CDN address', async () => {
    const image = new Uint8Array([1, 2, 3])
    const { sent, client } = fakeFetch(
      {
        body: {
          upload_url: 'https://uploads.example.com/put?sig=x',
          file_url: 'https://images.lumacdn.com/event-covers/ab/cover.png',
        },
      },
      { body: {} },
    )
    expect(await client.uploadImage(image, 'image/png')).toBe(
      'https://images.lumacdn.com/event-covers/ab/cover.png',
    )
    expect(sent[0]).toMatchObject({
      url: 'https://public-api.luma.com/v1/images/create-upload-url',
      method: 'POST',
      headers: { 'x-luma-api-key': 'key-1' },
      body: { content_type: 'image/png' },
    })
    expect(sent[1]).toEqual({
      url: 'https://uploads.example.com/put?sig=x',
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: image,
    })
  })

  it('refuses an upload Luma does not take, or would not serve as a cover', async () => {
    const offCdn = fakeFetch({
      body: {
        upload_url: 'https://uploads.example.com/put',
        file_url: 'https://evil.example/x.png',
      },
    })
    await expect(offCdn.client.uploadImage(new Uint8Array([1]), 'image/png')).rejects.toThrow(
      'Luma gave an image URL off its CDN',
    )
    expect(offCdn.sent).toHaveLength(1)
    const refused = fakeFetch(
      {
        body: {
          upload_url: 'https://uploads.example.com/put',
          file_url: 'https://images.lumacdn.com/x.jpg',
        },
      },
      { status: 403, body: {} },
    )
    await expect(refused.client.uploadImage(new Uint8Array([1]), 'image/jpeg')).rejects.toThrow(
      "Luma's image upload answered 403",
    )
  })

  it('throws Luma’s answer when it refuses', async () => {
    const { client } = fakeFetch({ status: 429, body: { message: 'slow down' } })
    await expect(client.createEvent(event)).rejects.toThrow(
      'Luma /v1/events/create answered 429: {"message":"slow down"}',
    )
  })
})

describe('lumaClient', () => {
  afterEach(() => {
    setLumaClient(luma)
    vi.unstubAllEnvs()
  })

  it('talks to the real calendar only on the live site with a key', () => {
    setLumaClient(undefined)
    vi.stubEnv('LUMA_API_KEY', 'key')
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'pr-12')
    expect(lumaIsLive()).toBe(false)
    expect(lumaClient()).toBeNull()
    vi.stubEnv('RAILWAY_ENVIRONMENT_NAME', 'production')
    expect(lumaClient()).toBeInstanceOf(HttpLumaClient)
    vi.stubEnv('LUMA_API_KEY', '')
    expect(lumaClient()).toBeNull()
  })

  it('returns the client a test sets', () => {
    expect(setLumaClient(null)).toBe(luma)
    expect(lumaClient()).toBeNull()
  })
})
