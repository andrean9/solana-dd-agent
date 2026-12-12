/**
 * /api/dd orchestration (SPEC §2.5.1 + §5.3, Fase 3).
 *
 * Flow: resolve input → fetch bundle (parallel, ≤10 calls/memo) → Sell Watch
 * (diff vs client-supplied previous snapshot; trades fetched only when a
 * previous snapshot exists) → deterministic flags → deterministic memo JSON.
 *
 * Wiring uses the real Fase 1/2 surface: `createSources` (Pro when
 * COINGECKO_API_KEY is set, else Demo for coin-level + GeckoTerminal for
 * onchain), `resolveToken` and `fetchTokenBundle`.
 *
 * Guards (SPEC §5.3 + Fase 1 amendments):
 *   - Rate limit: 60 requests/minute per IP (fail CLOSED on overflow — 429,
 *     no retry logic on the server side).
 *   - Memo cache: 60 seconds, keyed by mint + snapshot fetch time (if a
 *     previousSnapshot is present it is part of the key — otherwise a cached
 *     memo could show a stale Sell Watch state).
 *   - Every error is sanitised before leaving the server: no stack traces,
 *     no upstream response bodies, no API keys — only a short message and a
 *     status label.
 *   - The memo is still issued when one endpoint fails: that section is
 *     "tidak tersedia" with its reason, never a fake number.
 *   - Sell Watch trade confirmation never blocks the memo: if trades cannot
 *     be fetched, events stay "indikasi penjualan" with the reason recorded.
 */
/**
 * Minimal Vercel request/response shapes — only what this handler uses.
 * Defined locally instead of depending on `@vercel/node`, which pulls a
 * large toolchain for a types-only import. The local dev adapter passes
 * Express req/res objects, which satisfy these shapes at runtime.
 */
interface VercelRequest {
  method?: string
  headers: Record<string, string | string[] | undefined>
  body?: unknown
  socket?: { remoteAddress?: string }
}

interface VercelResponse {
  status(code: number): { json(body: unknown): void }
}

import { resolveToken, type ResolvedCandidate } from './_resolve.ts'
import { fetchTokenBundle, type TokenBundle } from './_pipeline.ts'
import { createSources, type SourceSet } from './_coingecko.ts'
import { ValidationError } from './_security.ts'
import { SourceLog, type RecordCallResult } from './_evidence.ts'
import { validateSnapshot } from './_snapshot.ts'
import { diffSellWatch, type SellWatchResult } from './_sellwatch.ts'
import { computeFlags } from './_flags.ts'
import { renderMemo, type MemoDocument } from './_memo.ts'
import {
  checkMintOnChain,
  SOLANA_RPC_URL,
  type RpcConnection,
  type RpcMintCheck,
} from './_solana.ts'
import {
  createGeminiClientFromEnv,
  synthesizeAnalysis,
  type LlmClient,
} from './_llm.ts'
import type { Trade } from './_types.ts'

export interface DdRequestBody {
  query?: unknown
  previousSnapshot?: unknown
  /**
   * Lightweight mode (SPEC §2.5.2, Fase 10): watchlist re-checks only
   * need the deterministic memo (price, reserve, flags, Sell Watch) —
   * they skip the one Gemini call per memo, so a "check all" over a
   * watchlist does not burn the thin free-tier LLM quota. The memo is
   * otherwise identical; `analysis` stays null.
   */
  lightweight?: unknown
}

export interface DdError {
  ok: false
  error: string
  reason: string
  picker?: ResolvedCandidate[]
}

export type DdSuccess = { ok: true; memo: MemoDocument }
export type DdResult = DdSuccess | DdError

const RATE_WINDOW_MS = 60_000
const RATE_LIMIT = 60
const CACHE_TTL_MS = 60_000

const rateBuckets = new Map<string, { count: number; windowStart: number }>()
const memoCache = new Map<string, { memo: MemoDocument; at: number }>()

/** Test hook (same pattern as `clearCategoriesCache` in pipeline.ts): empty the memo cache. */
export function clearDdCache(): void {
  memoCache.clear()
  rateBuckets.clear()
}

function clientIp(req: VercelRequest): string {
  const forwarded = req.headers['x-forwarded-for']
  const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(',')[0]
  return (first ?? req.socket?.remoteAddress ?? 'unknown').trim()
}

function rateLimited(ip: string): boolean {
  const now = Date.now()
  const bucket = rateBuckets.get(ip)
  if (!bucket || now - bucket.windowStart >= RATE_WINDOW_MS) {
    rateBuckets.set(ip, { count: 1, windowStart: now })
    return false
  }
  if (bucket.count >= RATE_LIMIT) return true
  bucket.count += 1
  return false
}

/** Sanitise an error for the client: short message only, no internals. */
function publicErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const msg = err.message
    // Never leak upstream bodies, keys or stack traces.
    if (/api key|token|secret|401|403/i.test(msg)) {
      return 'Terjadi kesalahan saat mengambil data dari penyedia.'
    }
    return msg.length > 200 ? `${msg.slice(0, 197)}…` : msg
  }
  return 'Terjadi kesalahan tak terduga.'
}

function cacheKey(mint: string, prevSnapshotTime: string | null, lightweight: boolean): string {
  return `${mint}|${prevSnapshotTime ?? 'none'}|${lightweight ? 'light' : 'full'}`
}

/**
 * Run the full /api/dd flow. `body` is the parsed JSON request body.
 * `sources` is injectable for tests (defaults to the real sources).
 * `llm` is injectable for tests: `undefined` (default) builds the
 * Gemini client from env (template mode when no key is set); `null`
 * forces template mode; a client object is used as-is.
 * `rpc` is injectable for tests (SPEC §3.3, Fase 11): `undefined`
 * (default) uses the real public Solana RPC; `null` skips the
 * onchain check (offline fixture tests); a connection object is used
 * as-is. The check runs in parallel with the bundle fetch and never
 * blocks the memo — on failure the RPC section is "tidak tersedia".
 */
export async function handleDd(
  body: DdRequestBody,
  sources: SourceSet = createSources(),
  llm?: LlmClient | null,
  rpc?: RpcConnection | null,
): Promise<DdResult> {
  const query = typeof body.query === 'string' ? body.query : ''

  // One evidence log per memo (SPEC §1.3.1, Fase 4): resolution, the fetch
  // pipeline and the trades call all record into it, so the Sources panel
  // lists every API call behind the memo in call order.
  const sourceLog = new SourceLog()

  let resolved
  try {
    resolved = await resolveToken(query, sources, sourceLog)
  } catch (err) {
    // Invalid user input is a client error (400), not a server failure —
    // same convention as /api/wallet. Upstream failures stay 500.
    if (err instanceof ValidationError) {
      return { ok: false, error: 'invalid_input', reason: err.message }
    }
    return {
      ok: false,
      error: 'resolve_failed',
      reason: publicErrorMessage(err),
    }
  }

  if (resolved.status === 'ambiguous') {
    return {
      ok: false,
      error: 'ambiguous',
      reason: 'Beberapa token cocok dengan pencarian Anda — pilih salah satu.',
      picker: resolved.candidates,
    }
  }
  if (resolved.status !== 'resolved') {
    return {
      ok: false,
      error: 'not_found',
      reason:
        resolved.reason ??
        'Token tidak ditemukan. Coba alamat mint Solana yang lengkap.',
    }
  }

  const mint = resolved.mint
  const prevSnapshot = validateSnapshot(body.previousSnapshot, mint)
  const prevTime = prevSnapshot ? prevSnapshot.fetchedAt : null
  // Lightweight mode (SPEC §2.5.2): watchlist re-checks skip the LLM.
  // The cache key MUST include it — a cached lightweight memo (analysis
  // null) must never be served to a full request, and vice versa.
  const lightweight = body.lightweight === true

  const key = cacheKey(mint, prevTime, lightweight)
  const cached = memoCache.get(key)
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) {
    return { ok: true, memo: cached.memo }
  }

  // RPC cross-check (SPEC §3.3, Fase 11): started in parallel with the
  // CoinGecko bundle fetch — the chain verifies the same mint/freeze
  // authorities CoinGecko reports. `rpc === undefined` (default) uses
  // the real public Solana RPC; `null` skips the check (offline fixture
  // tests); a connection object is used as-is (tests). The check never
  // blocks the memo: on failure the RPC section is "tidak tersedia".
  const rpcEndpoint = `POST ${SOLANA_RPC_URL} (getAccountInfo)`
  const rpcPromise: Promise<RecordCallResult<RpcMintCheck>> =
    rpc === null
      ? Promise.resolve({
          ok: true as const,
          value: {
            status: 'unavailable' as const,
            reason: 'Pemeriksaan onchain tidak dijalankan dalam mode ini.',
            program: null,
            mintAuthority: null,
            freezeAuthority: null,
            extensions: [],
            fetchedAt: new Date().toISOString(),
          },
          id: sourceLog.record('rpc', rpcEndpoint, 'error', {
            rawSnippet: { skipped: true },
          }),
        })
      : sourceLog.recordCall(
          'rpc',
          rpcEndpoint,
          () => checkMintOnChain(mint, rpc ?? undefined),
          (v) => ({
            rawSnippet: {
              program: v.program,
              mint_authority: v.mintAuthority,
              freeze_authority: v.freezeAuthority,
              extensions: v.extensions.length,
            },
          }),
        )

  let bundle: TokenBundle
  try {
    bundle = await fetchTokenBundle(resolved, sources, sourceLog)
  } catch (err) {
    return {
      ok: false,
      error: 'fetch_failed',
      reason: publicErrorMessage(err),
    }
  }

  // Sell Watch: trades are only fetched when a previous snapshot exists —
  // without one there is nothing to confirm.
  let sellWatch: SellWatchResult | null = null
  let trades: Trade[] = []
  if (prevSnapshot) {
    const tradesRes = await sourceLog.recordCall(
      'trades',
      `GET /onchain/networks/solana/tokens/${mint}/trades`,
      () => sources.pro.tokenTrades(mint),
      (v) => ({
        lastTradeTimestamp:
          v.length > 0
            ? v
                .map((t) => t.blockTimestamp)
                .filter((t): t is string => t !== null)
                .sort()
                .at(-1) ?? null
            : null,
        rawSnippet: {
          trades: v.length,
          latest_block_timestamp:
            v.length > 0
              ? v
                  .map((t) => t.blockTimestamp)
                  .filter((t): t is string => t !== null)
                  .sort()
                  .at(-1) ?? null
              : null,
        },
      }),
    )
    // Trades unavailable (e.g. no key: Demo/GT have no trades): events stay
    // "indikasi penjualan". The failed call is still recorded in the
    // Sources panel, so the panel shows the attempt and its status.
    trades = tradesRes.ok ? tradesRes.value : []
  }
  // The bundle was returned before the trades call; refresh its source
  // list so the memo's Sources panel includes it.
  bundle.sources = sourceLog.entries
  sellWatch = diffSellWatch(prevSnapshot, bundle, trades)

  // Await the RPC check (it ran in parallel with the bundle fetch) and
  // refresh the source list again so the RPC call is in the panel too.
  const rpcRes = await rpcPromise
  const rpcCheck: RpcMintCheck = rpcRes.ok
    ? rpcRes.value
    : {
        status: 'failed',
        reason: publicErrorMessage(rpcRes.error),
        program: null,
        mintAuthority: null,
        freezeAuthority: null,
        extensions: [],
        fetchedAt: new Date().toISOString(),
      }
  bundle.sources = sourceLog.entries

  const flags = computeFlags(bundle, sellWatch, rpcCheck)
  const memo = renderMemo(bundle, flags, sellWatch, rpcCheck)

  // LLM synthesis (SPEC §5.2, Fase 6): exactly one Gemini call per
  // memo; template fallback on any failure. Never throws — the memo
  // always issues. The client is built from env here so tests can
  // inject a stub (or null) instead. Lightweight mode (SPEC §2.5.2)
  // skips the call entirely — watchlist re-checks only need the
  // deterministic memo, and `analysis` stays null by design.
  if (!lightweight) {
    const llmClient =
      llm === undefined ? createGeminiClientFromEnv() : llm
    memo.analysis = await synthesizeAnalysis(memo, llmClient)
  }

  memoCache.set(key, { memo, at: Date.now() })
  return { ok: true, memo }
}

/** Vercel serverless handler. */
export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') {
    res.status(405).json({ ok: false, error: 'method_not_allowed', reason: 'Gunakan POST.' })
    return
  }
  const ip = clientIp(req)
  if (rateLimited(ip)) {
    res
      .status(429)
      .json({ ok: false, error: 'rate_limited', reason: 'Terlalu banyak permintaan — coba lagi sebentar lagi.' })
    return
  }
  let body: DdRequestBody = {}
  try {
    body = (req.body ?? {}) as DdRequestBody
  } catch {
    body = {}
  }
  const result = await handleDd(body)
  if (!result.ok) {
    const status =
      result.error === 'ambiguous'
        ? 200
        : result.error === 'not_found'
          ? 404
          : result.error === 'invalid_input'
            ? 400
            : 500
    res.status(status).json(result)
    return
  }
  res.status(200).json(result)
}
