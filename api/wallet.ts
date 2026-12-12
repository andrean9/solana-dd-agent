/**
 * /api/wallet — ownership panel (SPEC §2.7 W1/W2, Fase 7).
 *
 * POST { walletAddress, mint } → whether the connected wallet holds the
 * token being analysed, its USD value, its share of the wallet's Solana
 * value, and — when CoinGecko has trade history for it — the per-token
 * PnL (realized/unrealized, all-time, from W2 `token_stats`).
 *
 * Honesty rules (SPEC §2.7 + §5.3):
 * - Percentage is (token value / TOTAL SOLANA wallet value) × 100% and is
 *   labelled exactly that — `total_value_usd` only covers the requested
 *   networks (`networks=solana`).
 * - A holding with `value_usd: null` is "tidak dapat dinilai", never $0.
 * - PnL comes ONLY from W2. The 24h price change is NOT PnL and is never
 *   labelled as such. When W2 returns no entry for the token (empty
 *   `token_stats` — the common case for wallets without trade history),
 *   PnL is "tidak dapat dihitung" with the reason, never a fabricated 0.
 * - Without a Pro key (Analyst+ endpoints) the whole panel is
 *   "unavailable" with the reason — the memo is unaffected.
 * - The wallet address is only ever sent to CoinGecko (W1/W2); it is
 *   never stored server-side and never logged.
 */
import { ApiError, createSources, type SourceSet } from './_coingecko.ts'
import type { WalletBalances, WalletPnl } from './_types.ts'
import {
  createRateLimiter,
  knownSecrets,
  sanitizeErrorMessage,
  validateSolanaAddress,
  ValidationError,
} from './_security.ts'

/** Minimal Vercel request/response shapes (same as api/dd.ts). */
interface VercelRequest {
  method?: string
  headers: Record<string, string | string[] | undefined>
  body?: unknown
  socket?: { remoteAddress?: string }
}

interface VercelResponse {
  status(code: number): { json(body: unknown): void }
}

export interface WalletRequestBody {
  walletAddress?: unknown
  mint?: unknown
}

export interface OwnershipHolding {
  balance: number | null
  /** null → "tidak dapat dinilai", never $0 (SPEC §2.7). */
  valueUsd: number | null
  priceUsd: number | null
  change24hPct: number | null
  symbol: string | null
  name: string | null
}

/**
 * PnL for one token, from W2 only. A discriminated union so the UI can
 * never render PnL numbers for an unavailable state (or vice versa):
 * `available` carries the W2 numbers, `unavailable` carries the reason.
 */
export type OwnershipPnl =
  | {
      status: 'available'
      realizedUsd: number | null
      unrealizedUsd: number | null
      averageBuyPriceUsd: number | null
      totalBuyCount: number | null
      totalSellCount: number | null
    }
  | {
      status: 'unavailable'
      reason?: string
      realizedUsd: null
      unrealizedUsd: null
      averageBuyPriceUsd: null
      totalBuyCount: null
      totalSellCount: null
    }

export interface OwnershipSummary {
  status: 'held' | 'not_held' | 'unavailable'
  reason?: string
  walletAddress: string
  mint: string
  holding: OwnershipHolding | null
  /** Total value across the REQUESTED networks only (Solana). */
  totalValueUsdSolana: number | null
  totalHoldings: number | null
  /** (token value / total Solana wallet value) × 100; null when either is null/0. */
  percentageOfSolanaWallet: number | null
  pnl: OwnershipPnl
  fetchedAt: string
}

export type WalletResult =
  | { ok: true; ownership: OwnershipSummary }
  | { ok: false; error: string; reason: string }

const RATE_LIMIT = createRateLimiter(60, 60_000)

function clientIp(req: VercelRequest): string {
  const forwarded = req.headers['x-forwarded-for']
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]
  return (first ?? req.socket?.remoteAddress ?? 'unknown').trim()
}

/** Sanitise an error for the client: short message only, no internals. */
function publicErrorMessage(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'no_key') {
      return 'Wallet balances membutuhkan key Analyst — endpoint tidak tersedia tanpa key (mode keyless).'
    }
    if (err.code === 'unauthorized') {
      return 'Penyedia data menolak permintaan wallet (otorisasi).'
    }
    if (err.code === 'rate_limited') {
      return 'Batas permintaan penyedia data tercapai — coba lagi sebentar lagi.'
    }
    if (err.code === 'timeout') {
      return 'Permintaan data wallet kehabisan waktu.'
    }
    return 'Data wallet tidak dapat diambil saat ini.'
  }
  if (err instanceof Error) {
    const msg = sanitizeErrorMessage(err.message, knownSecrets())
    if (/api key|token|secret|401|403/i.test(msg)) {
      return 'Terjadi kesalahan saat mengambil data dari penyedia.'
    }
    return msg.length > 200 ? `${msg.slice(0, 197)}…` : msg
  }
  return 'Terjadi kesalahan tak terduga.'
}

/**
 * Build the ownership summary from already-fetched W1/W2 data. Pure and
 * deterministic — unit-tested without network (scripts/test-phase7).
 *
 * `pnl` may be null when the W2 call failed: the ownership part still
 * renders, the PnL part is "unavailable" with the reason.
 */
export function summarizeOwnership(
  balances: WalletBalances,
  pnl: WalletPnl | null,
  walletAddress: string,
  mint: string,
  fetchedAt: string,
): OwnershipSummary {
  const raw = balances.holdings.find((h) => h.address === mint) ?? null
  const holding: OwnershipHolding | null = raw
    ? {
        balance: raw.balance,
        valueUsd: raw.valueUsd,
        priceUsd: raw.priceUsd,
        change24hPct: raw.change24hPct,
        symbol: raw.symbol,
        name: raw.name,
      }
    : null
  const total = balances.totalValueUsd
  const percentageOfSolanaWallet =
    holding !== null &&
    holding.valueUsd !== null &&
    total !== null &&
    total > 0
      ? (holding.valueUsd / total) * 100
      : null

  let pnlSummary: OwnershipPnl
  if (pnl === null) {
    pnlSummary = {
      status: 'unavailable',
      reason:
        'Data PnL tidak dapat diambil dari penyedia — kepemilikan di atas tetap dari data balances.',
      realizedUsd: null,
      unrealizedUsd: null,
      averageBuyPriceUsd: null,
      totalBuyCount: null,
      totalSellCount: null,
    }
  } else {
    const entry = pnl.tokenStats.find((t) => t.address === mint) ?? null
    if (entry === null) {
      pnlSummary = {
        status: 'unavailable',
        // Live-verified: W2 answers 200 with token_stats: [] for wallets
        // without trade history (11 Des 2026). That means "cannot be
        // computed from the available data", never a PnL of 0.
        reason:
          'Coingecko tidak mengembalikan data PnL untuk token ini di wallet ini (tidak ada riwayat trade tercatat) — PnL tidak dapat dihitung dari data yang ada.',
        realizedUsd: null,
        unrealizedUsd: null,
        averageBuyPriceUsd: null,
        totalBuyCount: null,
        totalSellCount: null,
      }
    } else {
      pnlSummary = {
        status: 'available',
        realizedUsd: entry.realizedUsd,
        unrealizedUsd: entry.unrealizedUsd,
        averageBuyPriceUsd: entry.averageBuyPriceUsd,
        totalBuyCount: entry.totalBuyCount,
        totalSellCount: entry.totalSellCount,
      }
    }
  }

  return {
    status: holding !== null ? 'held' : 'not_held',
    walletAddress,
    mint,
    holding,
    totalValueUsdSolana: total,
    totalHoldings: balances.totalHoldings,
    percentageOfSolanaWallet,
    pnl: pnlSummary,
    fetchedAt,
  }
}

/**
 * Run the full /api/wallet flow. `sources` is injectable for tests
 * (defaults to the real sources).
 */
export async function handleWallet(
  body: WalletRequestBody,
  sources: SourceSet = createSources(),
): Promise<WalletResult> {
  let walletAddress: string
  let mint: string
  try {
    walletAddress = validateSolanaAddress(
      typeof body.walletAddress === 'string' ? body.walletAddress : '',
    )
  } catch (err) {
    if (err instanceof ValidationError) {
      return { ok: false, error: 'invalid_input', reason: err.message }
    }
    throw err
  }
  try {
    // Mint validated separately so a bad/missing mint does not report the
    // wallet-address message (Fase 8 QA: the old code reused one message
    // for both fields).
    mint = validateSolanaAddress(typeof body.mint === 'string' ? body.mint : '')
  } catch (err) {
    if (err instanceof ValidationError) {
      return {
        ok: false,
        error: 'invalid_input',
        reason: 'Alamat mint Solana tidak valid.',
      }
    }
    throw err
  }

  // W1 (balances) and W2 (PnL) are both Analyst+ on Pro; without a key
  // both throw `no_key` — the panel is then honestly "unavailable".
  const [balancesRes, pnlRes] = await Promise.allSettled([
    sources.pro.walletBalances(walletAddress),
    sources.pro.walletPnl(walletAddress),
  ])

  if (balancesRes.status === 'rejected') {
    return {
      ok: true,
      ownership: {
        status: 'unavailable',
        reason: publicErrorMessage(balancesRes.reason),
        walletAddress,
        mint,
        holding: null,
        totalValueUsdSolana: null,
        totalHoldings: null,
        percentageOfSolanaWallet: null,
        pnl: {
          status: 'unavailable',
          reason: 'Data PnL tidak diambil karena balances tidak tersedia.',
          realizedUsd: null,
          unrealizedUsd: null,
          averageBuyPriceUsd: null,
          totalBuyCount: null,
          totalSellCount: null,
        },
        fetchedAt: new Date().toISOString(),
      },
    }
  }

  const pnl = pnlRes.status === 'fulfilled' ? pnlRes.value : null
  return {
    ok: true,
    ownership: summarizeOwnership(
      balancesRes.value,
      pnl,
      walletAddress,
      mint,
      new Date().toISOString(),
    ),
  }
}

/** Vercel serverless handler. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method_not_allowed', reason: 'Gunakan POST.' })
    return
  }
  const ip = clientIp(req)
  const limit = RATE_LIMIT.check(ip)
  if (!limit.allowed) {
    res
      .status(429)
      .json({ ok: false, error: 'rate_limited', reason: 'Terlalu banyak permintaan — coba lagi sebentar lagi.' })
    return
  }
  let body: WalletRequestBody = {}
  try {
    body = (req.body ?? {}) as WalletRequestBody
  } catch {
    body = {}
  }
  const result = await handleWallet(body)
  if (!result.ok) {
    const status = result.error === 'invalid_input' ? 400 : 500
    res.status(status).json(result)
    return
  }
  res.status(200).json(result)
}
