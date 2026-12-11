/**
 * Core data pipeline (SPEC §1.3, §2, §7 Fase 2).
 *
 * After resolution (see ./resolve.ts) the pipeline fetches everything the
 * memo needs, in parallel, and never lets one failing endpoint kill the
 * bundle: every section carries its own status (`ok` / `unavailable` /
 * `failed`) with a reason, so Fase 3 can render "tidak tersedia" per
 * section and still publish the memo.
 *
 * Fetch waves (≤10 calls per memo; categories are cached 1h):
 *   Wave 1 (parallel): token info (I1), token data + top pools (M1),
 *     top holders (H1), holders chart (H2), coin data (C1, if coinId),
 *     market chart (C2, if coinId).
 *   Wave 2 (depends on wave 1): pools — M1's included top pools are used
 *     as-is (they already carry transactions.h24); L1 is called ONLY when
 *     M1 returned no pools (dedup §2.3). OHLCV (L2) for the top pool.
 *     Peers (C4) for the first category of the coin, paginated until 5
 *     peers are collected (stablecoins + the token itself filtered out).
 *
 * Every call is recorded in `sources` (SPEC §1.3.1): source id, endpoint,
 * fetch time and status, for the Fase 4 evidence panel.
 */
import {
  ApiError,
  type CoinGeckoSource,
  type SourceSet,
} from './coingecko.ts'
import type {
  Category,
  CoinData,
  HoldersChartPoint,
  MarketChart,
  OhlcvRow,
  Peer,
  PoolSummary,
  TokenIdentity,
  TokenMarket,
  TopHolders,
} from './types.ts'
import type { Resolution } from './resolve.ts'

export type SectionState = 'ok' | 'unavailable' | 'failed'

export interface SectionStatus {
  state: SectionState
  reason?: string
}

export interface SourceEntry {
  id: string
  endpoint: string
  fetchedAt: string
  status: number | 'error'
}

export interface TokenBundle {
  mint: string
  coinId: string | null
  name: string
  symbol: string
  resolvedVia: 'mint' | 'search' | 'pools'
  identity: TokenIdentity | null
  market: TokenMarket | null
  /** Top 3 pools by reserve (M1 included pools, L1 only as fallback). */
  pools: PoolSummary[]
  ohlcv: OhlcvRow[]
  topHolders: TopHolders | null
  holdersChart: HoldersChartPoint[]
  coin: CoinData | null
  marketChart: MarketChart | null
  peers: Peer[]
  peerCategory: string | null
  sections: Record<string, SectionStatus>
  sources: SourceEntry[]
  fetchedAt: string
}

type Resolved = Extract<Resolution, { status: 'resolved' }>

/** Stablecoin symbols (uppercased) — excluded from category peers (C4). */
const STABLECOINS = new Set([
  'USDT',
  'USDC',
  'USDS',
  'DAI',
  'USDE',
  'FDUSD',
  'TUSD',
  'USD1',
  'PYUSD',
  'USDD',
  'FRAX',
  'GUSD',
  'LUSD',
  'SUSD',
  'USTC',
  'USD0',
  'USDY',
  'USDB',
])

function sectionFromError(err: unknown): SectionStatus {
  if (err instanceof ApiError) {
    if (err.code === 'not_available' || err.code === 'no_key') {
      return { state: 'unavailable', reason: err.message }
    }
    if (err.code === 'not_found') {
      return { state: 'unavailable', reason: 'Data tidak tersedia untuk token ini.' }
    }
    return { state: 'failed', reason: err.message }
  }
  return { state: 'failed', reason: 'Gagal mengambil data.' }
}

// --- Categories cache (SPEC §4.2: static data cached longer, 1h) -----------
let categoriesCache: { at: number; data: Category[] } | null = null

async function getCategories(src: CoinGeckoSource): Promise<Category[]> {
  const now = Date.now()
  if (categoriesCache && now - categoriesCache.at < 3_600_000) {
    return categoriesCache.data
  }
  const data = await src.categories()
  categoriesCache = { at: now, data }
  return data
}

export function clearCategoriesCache(): void {
  categoriesCache = null
}

// ---------------------------------------------------------------------------

export async function fetchTokenBundle(
  resolved: Resolved,
  sources: SourceSet,
): Promise<TokenBundle> {
  const mint = resolved.mint
  const coinSrc = sources.hasProKey ? sources.pro : sources.demo
  const onchainSrc = sources.hasProKey ? sources.pro : sources.geckoterminal
  const fetchedAt = new Date().toISOString()

  const sections: Record<string, SectionStatus> = {}
  const sourcesLog: SourceEntry[] = []
  let sourceSeq = 0
  const nextSourceId = (): string => `S${++sourceSeq}`

  async function tracked<T>(
    section: string,
    endpoint: string,
    fn: () => Promise<T>,
  ): Promise<T | null> {
    const id = nextSourceId()
    const at = new Date().toISOString()
    try {
      const value = await fn()
      sourcesLog.push({ id, endpoint, fetchedAt: at, status: 200 })
      sections[section] = { state: 'ok' }
      return value
    } catch (err) {
      const status = err instanceof ApiError && err.status !== null ? err.status : 'error'
      sourcesLog.push({ id, endpoint, fetchedAt: at, status })
      sections[section] = sectionFromError(err)
      return null
    }
  }

  // --- Wave 1 ---------------------------------------------------------------
  const [identity, market, topHolders, holdersChart, coin, marketChart] =
    await Promise.all([
      tracked('identity', `GET /onchain/networks/solana/tokens/${mint}/info`, () =>
        onchainSrc.tokenInfo(mint),
      ),
      tracked('market', `GET /onchain/networks/solana/tokens/${mint}`, () =>
        onchainSrc.tokenData(mint),
      ),
      tracked('holders', `GET /onchain/networks/solana/tokens/${mint}/top_holders`, () =>
        onchainSrc.topHolders(mint, 40),
      ),
      tracked('holdersChart', `GET /onchain/networks/solana/tokens/${mint}/holders_chart`, () =>
        onchainSrc.holdersChart(mint),
      ),
      resolved.coinId
        ? tracked('coin', `GET /coins/${resolved.coinId}`, () => coinSrc.coin(resolved.coinId as string))
        : Promise.resolve(null),
      resolved.coinId
        ? tracked('marketChart', `GET /coins/${resolved.coinId}/market_chart`, () =>
            coinSrc.marketChart(resolved.coinId as string, 30),
          )
        : Promise.resolve(null),
    ])
  if (!resolved.coinId) {
    sections.coin = { state: 'unavailable', reason: 'Token belum terdaftar di CoinGecko.' }
    sections.marketChart = {
      state: 'unavailable',
      reason: 'Token belum terdaftar di CoinGecko.',
    }
  }

  // --- Wave 2a: pools (M1 included first, L1 only as fallback) -------------
  let pools: PoolSummary[] = []
  const m1Pools = market?.topPools ?? []
  if (m1Pools.length > 0) {
    pools = [...m1Pools]
      .sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))
      .slice(0, 3)
    sections.pools = { state: 'ok' }
  } else {
    const l1 = await tracked(
      'pools',
      `GET /onchain/networks/solana/tokens/${mint}/pools`,
      () => onchainSrc.tokenPools(mint, 1),
    )
    pools = [...(l1 ?? [])]
      .sort((a, b) => (b.reserveUsd ?? 0) - (a.reserveUsd ?? 0))
      .slice(0, 3)
    if (l1 === null && !sections.pools) {
      sections.pools = { state: 'unavailable', reason: 'Data pool tidak tersedia.' }
    }
  }

  // --- Wave 2b: OHLCV for the top pool ---------------------------------------
  let ohlcv: OhlcvRow[] = []
  const topPool = pools[0]
  if (topPool) {
    const rows = await tracked(
      'ohlcv',
      `GET /onchain/networks/solana/pools/${topPool.address}/ohlcv/day`,
      () => onchainSrc.poolOhlcv(topPool.address, 'day', 1, 30),
    )
    ohlcv = rows ?? []
  } else {
    sections.ohlcv = { state: 'unavailable', reason: 'Tidak ada pool untuk diambil OHLCV-nya.' }
  }

  // --- Wave 2c: peers (C4), paginated until 5 collected ----------------------
  let peers: Peer[] = []
  let peerCategory: string | null = null
  if (coin) {
    try {
      const categories = await getCategories(coinSrc)
      const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c.id]))
      const categoryId = coin.categories
        .map((name) => byName.get(name.toLowerCase()))
        .find((id): id is string => typeof id === 'string')
      if (categoryId) {
        peerCategory = categoryId
        const seen = new Set<string>([coin.id])
        for (let page = 1; page <= 3 && peers.length < 5; page++) {
          const batch = await coinSrc.markets(categoryId, page, 20)
          let added = 0
          for (const p of batch) {
            if (seen.has(p.id)) continue
            seen.add(p.id)
            if (STABLECOINS.has(p.symbol.toUpperCase())) continue
            peers.push(p)
            added++
            if (peers.length >= 5) break
          }
          if (batch.length === 0 || added === 0) break
        }
        sections.peers = { state: 'ok' }
      } else {
        sections.peers = {
          state: 'unavailable',
          reason: 'Kategori coin tidak ditemukan di daftar kategori.',
        }
      }
    } catch (err) {
      sections.peers = sectionFromError(err)
    }
  } else {
    sections.peers = {
      state: 'unavailable',
      reason: 'Token belum terdaftar di CoinGecko — tidak ada pembanding kategori.',
    }
  }

  return {
    mint,
    coinId: identity?.coinId ?? resolved.coinId,
    name: identity?.name ?? resolved.name,
    symbol: identity?.symbol ?? resolved.symbol,
    resolvedVia: resolved.via,
    identity,
    market,
    pools,
    ohlcv,
    topHolders,
    holdersChart: holdersChart ?? [],
    coin,
    marketChart,
    peers,
    peerCategory,
    sections,
    sources: sourcesLog,
    fetchedAt,
  }
}
