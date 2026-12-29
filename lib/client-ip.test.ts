import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getClientIp, isCloudflareIp } from './client-ip'

const req = (headers: Record<string, string>) => new Request('http://localhost/', { headers })

describe('isCloudflareIp', () => {
  it("matches Cloudflare's IPv4 and IPv6 ranges and nothing else", () => {
    expect(isCloudflareIp('172.70.1.2')).toBe(true)
    expect(isCloudflareIp('2a06:98c1::1')).toBe(true)
    expect(isCloudflareIp('203.0.113.9')).toBe(false)
    expect(isCloudflareIp('2001:db8::1')).toBe(false)
    expect(isCloudflareIp('not an address')).toBe(false)
  })
})

describe('getClientIp on Railway', () => {
  beforeEach(() => vi.stubEnv('RAILWAY_SERVICE_ID', 'web'))
  afterEach(() => vi.unstubAllEnvs())

  it("takes the visitor from CF-Connecting-IP when Railway's peer is Cloudflare", () => {
    const headers = {
      'x-real-ip': '172.70.1.2',
      'cf-connecting-ip': '203.0.113.9',
      'x-forwarded-for': 'spoofed, 203.0.113.9',
    }
    expect(getClientIp(req(headers))).toBe('203.0.113.9')
    expect(getClientIp(req({ ...headers, 'x-real-ip': '2606:4700::6810:1' }))).toBe('203.0.113.9')
  })

  it('ignores CF-Connecting-IP sent by anyone but Cloudflare', () => {
    const direct = { 'x-real-ip': '198.51.100.7', 'cf-connecting-ip': '203.0.113.9' }
    expect(getClientIp(req(direct))).toBe('198.51.100.7')
  })

  it("uses Railway's peer over X-Forwarded-For, even when it is Cloudflare without a visitor", () => {
    expect(getClientIp(req({ 'x-real-ip': '198.51.100.7', 'x-forwarded-for': 'spoofed' }))).toBe(
      '198.51.100.7',
    )
    expect(getClientIp(req({ 'x-real-ip': '172.70.1.2' }))).toBe('172.70.1.2')
  })

  it('falls back to the first X-Forwarded-For entry, then to unknown', () => {
    expect(getClientIp(req({ 'x-forwarded-for': '203.0.113.9, 10.0.0.1' }))).toBe('203.0.113.9')
    expect(getClientIp(req({ 'x-forwarded-for': '' }))).toBe('unknown')
    expect(getClientIp(req({}))).toBe('unknown')
  })
})

describe('getClientIp off Railway', () => {
  it('ignores X-Real-IP and CF-Connecting-IP, which only Railway makes trustworthy', () => {
    const forged = {
      'x-real-ip': '172.70.1.2',
      'cf-connecting-ip': '192.0.2.1',
      'x-forwarded-for': '203.0.113.9',
    }
    expect(getClientIp(req(forged))).toBe('203.0.113.9')
  })
})
