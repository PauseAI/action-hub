import { BlockList, isIPv4, isIPv6 } from 'node:net'
import { env } from './env'

// Cloudflare's published edge ranges: https://www.cloudflare.com/ips/
const CLOUDFLARE_RANGES = [
  '173.245.48.0/20',
  '103.21.244.0/22',
  '103.22.200.0/22',
  '103.31.4.0/22',
  '141.101.64.0/18',
  '108.162.192.0/18',
  '190.93.240.0/20',
  '188.114.96.0/20',
  '197.234.240.0/22',
  '198.41.128.0/17',
  '162.158.0.0/15',
  '104.16.0.0/13',
  '104.24.0.0/14',
  '172.64.0.0/13',
  '131.0.72.0/22',
  '2400:cb00::/32',
  '2606:4700::/32',
  '2803:f800::/32',
  '2405:b500::/32',
  '2405:8100::/32',
  '2a06:98c0::/29',
  '2c0f:f248::/32',
]

const cloudflare = new BlockList()
for (const range of CLOUDFLARE_RANGES) {
  const [address, prefix] = range.split('/')
  cloudflare.addSubnet(address, Number(prefix), isIPv6(address) ? 'ipv6' : 'ipv4')
}

export function isCloudflareIp(ip: string): boolean {
  if (isIPv4(ip)) return cloudflare.check(ip, 'ipv4')
  if (isIPv6(ip)) return cloudflare.check(ip, 'ipv6')
  return false
}

/**
 * The address a request came from, for rate limiting. On Railway, the edge sets X-Real-IP to the
 * peer it accepted the connection from, which a client cannot forge. When that peer is
 * Cloudflare's proxy, the visitor is in CF-Connecting-IP; from anyone else that header is the
 * caller's own claim and is ignored. Elsewhere (the Render standby, the dev server) X-Real-IP is
 * whatever the client sent, so the first X-Forwarded-For entry is used, which behind Cloudflare
 * is also the client's to choose.
 */
export function getClientIp(request: Request): string {
  const headers = request.headers
  const peer = env.RAILWAY_SERVICE_ID ? headers.get('x-real-ip')?.trim() : undefined
  if (peer) {
    const visitor = headers.get('cf-connecting-ip')?.trim()
    return visitor && isCloudflareIp(peer) ? visitor : peer
  }
  return headers.get('x-forwarded-for')?.split(',')[0].trim() || 'unknown'
}
