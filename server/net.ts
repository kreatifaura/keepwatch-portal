import { isIP } from 'node:net'
import type { Context } from 'hono'
import { getConnInfo } from '@hono/node-server/conninfo'

/**
 * Client address. Behind Coolify's Traefik the socket peer is the proxy, so
 * with TRUST_PROXY we use X-Real-Ip, which Traefik overwrites with the peer it
 * saw. Only enable it when the container is reachable solely through Traefik.
 */
export function clientIp(c: Context, trustProxy: boolean): string | null {
  if (trustProxy) {
    const real = c.req.header('x-real-ip')?.trim()
    if (real && isIP(real)) return normalise(real)
    return null
  }
  try {
    const address = getConnInfo(c).remote.address
    return address && isIP(address) ? normalise(address) : null
  } catch {
    return null
  }
}

function normalise(ip: string): string {
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number)
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null
  return ((parts[0]! << 24) | (parts[1]! << 16) | (parts[2]! << 8) | parts[3]!) >>> 0
}

/** IPv4 exact addresses or CIDRs. IPv6 matches exact strings only. */
export function ipAllowed(ip: string | null, rules: string[]): boolean {
  if (!ip) return false
  for (const rule of rules) {
    const [base, bitsText] = rule.split('/')
    if (!base) continue
    if (bitsText === undefined) {
      if (ip === base) return true
      continue
    }
    const bits = Number(bitsText)
    const a = ipv4ToInt(ip)
    const b = ipv4ToInt(base)
    if (a === null || b === null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0
    if ((a & mask) === (b & mask)) return true
  }
  return false
}
