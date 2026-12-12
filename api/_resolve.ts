/**
 * Input resolution (SPEC §2.1, R13, R1/R2/R3).
 *
 * The mint address is the canonical identity of a token; a ticker is only a
 * search tool. A candidate is never trusted on its name or symbol alone:
 * every /search candidate is verified through GET /coins/{id} — the Solana
 * contract address must come back from
 * `detail_platforms.solana.contract_address` (fallback `platforms.solana`).
 * A candidate with no Solana contract (e.g. coin id `jupiter`, the
 * "Jupiter Project" on Ethereum) is rejected, never auto-picked.
 *
 * Order of attempts for a ticker:
 *   1. /search (R1) → exact symbol matches → verify Solana → 1 match resolves,
 *      >1 matches are ambiguous (picker, never auto-pick).
 *   2. Same, but exact NAME matches (for queries like "jupiter").
 *   3. /onchain/search/pools (R2, network=solana) → check base AND quote
 *      token of the top pools for an exact-symbol match (verified via
 *      token info). 1 match resolves, >1 are ambiguous.
 *   4. Not found: clear message + nearest /search candidates as suggestions.
 *
 * For a mint address (R3): token info must answer 200; 404 means "not a
 * Solana token or not indexed".
 */
import {
  ApiError,
  type CoinGeckoSource,
  type SourceSet,
} from './_coingecko.ts'
import type { SourceLog, SourceMeta } from './_evidence.ts'
import type { SearchCandidate } from './_types.ts'
import { validateInput } from './_security.ts'

export interface ResolvedCandidate {
  coinId: string
  name: string
  symbol: string
  marketCapRank: number | null
  mint: string
}

export type Resolution =
  | {
      status: 'resolved'
      mint: string
      coinId: string | null
      name: string
      symbol: string
      via: 'mint' | 'search' | 'pools'
    }
  | { status: 'ambiguous'; query: string; candidates: ResolvedCandidate[] }
  | { status: 'not_found'; query: string; reason: string; suggestions: SearchCandidate[] }

/** Quote-token mints that can never be the searched token (checked in R2). */
const WELL_KNOWN_QUOTES = new Set([
  'So11111111111111111111111111111111111111112', // SOL
  'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v', // USDC
  'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB', // USDT
])

function isNotFound(err: unknown): boolean {
  return err instanceof ApiError && err.code === 'not_found'
}

/** Verify a /search candidate is a Solana token; null when it is not. */
async function verifyCandidate(
  searchSrc: CoinGeckoSource,
  c: SearchCandidate,
  log?: SourceLog,
): Promise<ResolvedCandidate | null> {
  let mint: string | null
  try {
    mint = await call(
      log,
      'resolve-coin',
      `GET /coins/${c.coinId}`,
      () => searchSrc.coinSolanaMint(c.coinId),
      (v) => ({ rawSnippet: { solana_mint: v } }),
    )
  } catch {
    return null
  }
  if (!mint) return null
  return {
    coinId: c.coinId,
    name: c.name,
    symbol: c.symbol,
    marketCapRank: c.marketCapRank,
    mint,
  }
}

async function verifyList(
  searchSrc: CoinGeckoSource,
  list: SearchCandidate[],
  log?: SourceLog,
  limit = 8,
): Promise<ResolvedCandidate[]> {
  const verified: ResolvedCandidate[] = []
  for (const c of list.slice(0, limit)) {
    const v = await verifyCandidate(searchSrc, c, log)
    if (v) verified.push(v)
  }
  return verified
}

/**
 * Run one resolution API call, recording it in the shared evidence log
 * when provided. The error is rethrown after recording, so existing
 * error handling is unchanged. Without a log, behaves as a plain call.
 */
async function call<T>(
  log: SourceLog | undefined,
  key: string,
  endpoint: string,
  fn: () => Promise<T>,
  meta?: (value: T) => SourceMeta,
): Promise<T> {
  if (!log) return fn()
  const res = await log.recordCall(key, endpoint, fn, meta)
  if (!res.ok) throw res.error
  return res.value
}

export async function resolveToken(
  rawInput: string,
  sources: SourceSet,
  sourceLog?: SourceLog,
): Promise<Resolution> {
  const input = validateInput(rawInput)
  const query = input.value
  // Search + coin detail run on Pro when a key exists, else Demo (keyless).
  // Onchain calls run on Pro when a key exists, else GeckoTerminal.
  const searchSrc = sources.hasProKey ? sources.pro : sources.demo
  const onchainSrc = sources.hasProKey ? sources.pro : sources.geckoterminal

  // --- R3: mint address is the canonical identity -------------------------
  if (input.kind === 'mint') {
    try {
      const info = await call(
        sourceLog,
        'resolve-info',
        `GET /onchain/networks/solana/tokens/${query}/info`,
        () => onchainSrc.tokenInfo(query),
        (v) => ({ rawSnippet: { name: v.name, symbol: v.symbol } }),
      )
      return {
        status: 'resolved',
        mint: info.address || query,
        coinId: info.coinId,
        name: info.name,
        symbol: info.symbol,
        via: 'mint',
      }
    } catch (err) {
      if (isNotFound(err)) {
        return {
          status: 'not_found',
          query,
          reason:
            'Alamat ini bukan token Solana atau belum terindeks di CoinGecko. Coba alamat mint lain.',
          suggestions: [],
        }
      }
      throw err
    }
  }

  // --- R1: /search ----------------------------------------------------------
  const qUpper = query.toUpperCase()
  let candidates: SearchCandidate[]
  try {
    candidates = await call(
      sourceLog,
      'resolve-search',
      `GET /search?query=${query}`,
      () => searchSrc.search(query),
      (v) => ({ rawSnippet: { candidates: v.length } }),
    )
  } catch (err) {
    if (err instanceof ApiError && err.code === 'not_available') {
      candidates = []
    } else {
      throw err
    }
  }
  const exactSymbol = candidates.filter((c) => c.symbol.toUpperCase() === qUpper)
  const exactName = candidates.filter(
    (c) =>
      c.name.toUpperCase() === qUpper && !exactSymbol.some((s) => s.coinId === c.coinId),
  )

  let verified = await verifyList(searchSrc, exactSymbol, sourceLog)
  if (verified.length === 0) {
    verified = await verifyList(searchSrc, exactName, sourceLog)
  }
  if (verified.length === 1) {
    const v = verified[0]
    return {
      status: 'resolved',
      mint: v.mint,
      coinId: v.coinId,
      name: v.name,
      symbol: v.symbol,
      via: 'search',
    }
  }
  if (verified.length > 1) {
    return { status: 'ambiguous', query, candidates: verified.slice(0, 5) }
  }

  // --- R2: pool search fallback (network=solana, base OR quote) ------------
  try {
    const pools = await call(
      sourceLog,
      'resolve-pools',
      `GET /onchain/search/pools?query=${query}&network=solana`,
      () => onchainSrc.searchPools(query),
      (v) => ({ rawSnippet: { pools: v.length } }),
    )
    const seen = new Set<string>()
    const matches: ResolvedCandidate[] = []
    for (const p of pools.slice(0, 5)) {
      for (const addr of [p.baseTokenAddress, p.quoteTokenAddress]) {
        if (!addr || seen.has(addr) || WELL_KNOWN_QUOTES.has(addr)) continue
        seen.add(addr)
        let info
        try {
          info = await call(
            sourceLog,
            'resolve-info',
            `GET /onchain/networks/solana/tokens/${addr}/info`,
            () => onchainSrc.tokenInfo(addr),
            (v) => ({ rawSnippet: { name: v.name, symbol: v.symbol } }),
          )
        } catch {
          continue
        }
        if (info.symbol.toUpperCase() === qUpper) {
          matches.push({
            coinId: info.coinId ?? '',
            name: info.name,
            symbol: info.symbol,
            marketCapRank: null,
            mint: addr,
          })
        }
        if (matches.length >= 2) break
      }
      if (matches.length >= 2) break
    }
    if (matches.length === 1) {
      const m = matches[0]
      return {
        status: 'resolved',
        mint: m.mint,
        coinId: m.coinId || null,
        name: m.name,
        symbol: m.symbol,
        via: 'pools',
      }
    }
    if (matches.length > 1) {
      return { status: 'ambiguous', query, candidates: matches.slice(0, 5) }
    }
  } catch (err) {
    // Pool search unavailable on this source (e.g. Demo) — fall through.
    if (!(err instanceof ApiError && err.code === 'not_available')) throw err
  }

  // --- Not found -------------------------------------------------------------
  return {
    status: 'not_found',
    query,
    reason:
      `Tidak ditemukan token Solana untuk "${query}". ` +
      'Coba alamat mint Solana-nya langsung, atau periksa ejaan tickernya.',
    suggestions: candidates.slice(0, 5),
  }
}
