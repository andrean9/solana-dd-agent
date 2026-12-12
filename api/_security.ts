/**
 * Backend hardening for the public `/api/*` proxy (SPEC §4.2, R12).
 *
 * The proxy must never become an open CoinGecko proxy: input is validated,
 * only allowlisted endpoints are callable, each IP is rate limited, responses
 * are cached per mint address, and no API key or sensitive value may ever
 * reach a log or an error message sent to the browser.
 */

export class ValidationError extends Error {
  status = 400
  constructor(message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
const TICKER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,19}$/

export type InputKind = 'mint' | 'ticker'

export interface ValidatedInput {
  kind: InputKind
  value: string
}

/**
 * Validate the user's token input. A Solana mint address (base58, 32–44
 * chars) is the canonical identity; anything else must look like a ticker.
 * Throws ValidationError otherwise — never guess, never sanitize silently.
 */
export function validateInput(raw: string): ValidatedInput {
  const value = raw.trim()
  if (value.length === 0) {
    throw new ValidationError('Masukkan ticker atau alamat mint Solana.')
  }
  if (BASE58.test(value)) {
    return { kind: 'mint', value }
  }
  if (TICKER.test(value)) {
    return { kind: 'ticker', value }
  }
  throw new ValidationError(
    'Input tidak valid: pakai ticker (mis. JUP) atau alamat mint Solana (base58, 32–44 karakter).',
  )
}

/** Solana wallet address validation (same base58 alphabet). */
export function validateSolanaAddress(raw: string): string {
  const value = raw.trim()
  if (!BASE58.test(value)) {
    throw new ValidationError('Alamat wallet Solana tidak valid.')
  }
  return value
}

/** Endpoint keys the backend is allowed to call, by internal name. */
export const ALLOWED_ENDPOINTS = new Set([
  'search',
  'searchPools',
  'tokenInfo',
  'tokenData',
  'tokenPrice',
  'tokenPools',
  'poolOhlcv',
  'topHolders',
  'holdersChart',
  'coin',
  'marketChart',
  'categories',
  'markets',
  'walletBalances',
  'walletPnl',
  'tokenTrades',
])

export function assertAllowedEndpoint(name: string): void {
  if (!ALLOWED_ENDPOINTS.has(name)) {
    throw new ValidationError(`Endpoint '${name}' tidak diizinkan.`)
  }
}

// ---------------------------------------------------------------------------
// Rate limit: in-memory fixed window per key (usually client IP).
// ---------------------------------------------------------------------------

export interface RateLimiter {
  check(key: string): { allowed: boolean; retryAfterSec: number }
}

export function createRateLimiter(
  maxRequests = 60,
  windowMs = 60_000,
): RateLimiter {
  const buckets = new Map<string, { count: number; resetAt: number }>()
  return {
    check(key: string) {
      const now = Date.now()
      const bucket = buckets.get(key)
      if (!bucket || now >= bucket.resetAt) {
        buckets.set(key, { count: 1, resetAt: now + windowMs })
        return { allowed: true, retryAfterSec: 0 }
      }
      if (bucket.count < maxRequests) {
        bucket.count += 1
        return { allowed: true, retryAfterSec: 0 }
      }
      return {
        allowed: false,
        retryAfterSec: Math.ceil((bucket.resetAt - now) / 1000),
      }
    },
  }
}

// ---------------------------------------------------------------------------
// Cache: in-memory TTL map. Keys are namespaced per mint address + time.
// ---------------------------------------------------------------------------

export interface Cache {
  get<T>(key: string): T | undefined
  set(key: string, value: unknown, ttlMs: number): void
}

export function createCache(): Cache {
  const store = new Map<string, { expiresAt: number; value: unknown }>()
  return {
    get<T>(key: string): T | undefined {
      const entry = store.get(key)
      if (!entry) return undefined
      if (Date.now() >= entry.expiresAt) {
        store.delete(key)
        return undefined
      }
      return entry.value as T
    },
    set(key: string, value: unknown, ttlMs: number): void {
      store.set(key, { expiresAt: Date.now() + ttlMs, value })
    },
  }
}

/** TTLs in milliseconds. Static data (categories) is cached longer. */
export const CACHE_TTLS = {
  memo: 60_000,
  token: 60_000,
  pools: 60_000,
  holders: 120_000,
  categories: 3_600_000,
  coin: 300_000,
  markets: 300_000,
} as const

// ---------------------------------------------------------------------------
// Sanitization: never let a secret reach a log or a browser-facing error.
// ---------------------------------------------------------------------------

/**
 * Remove secret values from a message. Pass every secret the process knows
 * (env vars); each is replaced with `[redacted]`. Header-style leaks
 * (`x-cg-pro-api-key: <value>`) are redacted by pattern as well.
 */
export function sanitizeErrorMessage(message: string, secrets: string[]): string {
  let out = message
  for (const secret of secrets) {
    if (secret && secret.length >= 8) {
      out = out.split(secret).join('[redacted]')
    }
  }
  out = out.replace(/x-cg-(pro|demo)-api-key:\s*\S+/gi, 'x-cg-$1-api-key: [redacted]')
  return out
}

/** Collect the secret env values the process holds, for sanitization. */
export function knownSecrets(env: NodeJS.ProcessEnv = process.env): string[] {
  return [env.COINGECKO_API_KEY, env.GEMINI_API_KEY].filter(
    (v): v is string => typeof v === 'string' && v.length > 0,
  )
}
