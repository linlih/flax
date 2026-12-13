// 极简口令鉴权：单口令 + HMAC-SHA256 签名 Cookie（HttpOnly）。
// 签名密钥存在资料目录下的 server.secret，重启不掉登录状态；不配置口令时只允许监听回环地址。
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import type { IncomingMessage } from 'node:http'
import { dirname } from 'node:path'

const COOKIE_NAME = 'flax_session'
const SESSION_TTL_MS = 30 * 24 * 3600_000

export interface AuthManager {
  readonly required: boolean
  verifyPassword(candidate: string): boolean
  isAuthenticated(req: IncomingMessage): boolean
  issueCookie(req: IncomingMessage): string
  clearCookie(req: IncomingMessage): string
}

function loadOrCreateSecret(file: string): Buffer {
  try {
    const raw = readFileSync(file)
    if (raw.length >= 32) return raw.subarray(0, 32)
  } catch {
    /* 首次启动 */
  }
  mkdirSync(dirname(file), { recursive: true })
  const secret = randomBytes(32)
  try {
    writeFileSync(file, secret, { mode: 0o600, flag: 'wx' })
    return secret
  } catch {
    return readFileSync(file).subarray(0, 32)
  }
}

function sha256(s: string): Buffer {
  return createHash('sha256').update(s, 'utf8').digest()
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!header) return out
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq <= 0) continue
    const k = part.slice(0, eq).trim()
    const v = part.slice(eq + 1).trim()
    if (k) out[k] = decodeURIComponent(v)
  }
  return out
}

export function createAuth(opts: {
  password: string | null
  secretFile: string
  cookieSecure: 'auto' | 'always' | 'never'
}): AuthManager {
  if (!opts.password) {
    return {
      required: false,
      verifyPassword: () => true,
      isAuthenticated: () => true,
      issueCookie: () => '',
      clearCookie: () => ''
    }
  }

  const secret = loadOrCreateSecret(opts.secretFile)
  const expectedDigest = sha256(opts.password)
  const sign = (payload: string) => createHmac('sha256', secret).update(payload).digest('base64url')

  const isSecure = (req: IncomingMessage): boolean => {
    if (opts.cookieSecure === 'always') return true
    if (opts.cookieSecure === 'never') return false
    const proto = req.headers['x-forwarded-proto']
    if (typeof proto === 'string' && proto.split(',')[0]?.trim().toLowerCase() === 'https') return true
    return Boolean((req.socket as { encrypted?: boolean }).encrypted)
  }

  return {
    required: true,
    verifyPassword(candidate: string): boolean {
      return timingSafeEqual(sha256(candidate), expectedDigest)
    },
    isAuthenticated(req: IncomingMessage): boolean {
      const token = parseCookies(req.headers.cookie)[COOKIE_NAME]
      if (!token) return false
      const dot = token.indexOf('.')
      if (dot <= 0) return false
      const expStr = token.slice(0, dot)
      const sig = token.slice(dot + 1)
      const exp = Number(expStr)
      if (!Number.isFinite(exp) || exp < Date.now()) return false
      const expected = sign(expStr)
      if (sig.length !== expected.length) return false
      return timingSafeEqual(Buffer.from(sig), Buffer.from(expected))
    },
    issueCookie(req: IncomingMessage): string {
      const exp = String(Date.now() + SESSION_TTL_MS)
      const val = `${exp}.${sign(exp)}`
      const parts = [`${COOKIE_NAME}=${encodeURIComponent(val)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax', `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`]
      if (isSecure(req)) parts.push('Secure')
      return parts.join('; ')
    },
    clearCookie(req: IncomingMessage): string {
      const parts = [`${COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=0']
      if (isSecure(req)) parts.push('Secure')
      return parts.join('; ')
    }
  }
}

export interface LoginRateLimiter {
  check(ip: string): { ok: true } | { ok: false; retryAfterSec: number }
  fail(ip: string): void
  reset(ip: string): void
}

/** 按 IP 限制 /api/login 连续失败次数，防公网口令爆破 */
export function createLoginRateLimiter(opts: { maxAttempts?: number; windowMs?: number; lockMs?: number; now?: () => number } = {}): LoginRateLimiter {
  const maxAttempts = opts.maxAttempts ?? 10
  const windowMs = opts.windowMs ?? 15 * 60_000
  const lockMs = opts.lockMs ?? 15 * 60_000
  const now = opts.now ?? Date.now
  const state = new Map<string, { fails: number; firstAt: number; lockedUntil: number }>()

  return {
    check(ip) {
      const t = now()
      const rec = state.get(ip)
      if (!rec) return { ok: true }
      if (rec.lockedUntil > t) {
        return { ok: false, retryAfterSec: Math.max(1, Math.ceil((rec.lockedUntil - t) / 1000)) }
      }
      if (t - rec.firstAt > windowMs) state.delete(ip)
      return { ok: true }
    },
    fail(ip) {
      const t = now()
      const prev = state.get(ip)
      const rec = !prev || t - prev.firstAt > windowMs ? { fails: 0, firstAt: t, lockedUntil: 0 } : prev
      rec.fails++
      if (rec.fails >= maxAttempts) rec.lockedUntil = t + lockMs
      state.set(ip, rec)
    },
    reset(ip) {
      state.delete(ip)
    }
  }
}
