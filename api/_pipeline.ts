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
import { ApiError, type SourceSet } from './_coingecko.ts'
import { SourceLog, type SourceEntry, type SourceMeta } from './_evidence.ts'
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
} from './_types.ts'
import type { Resolution } from './_resolve.ts'

export type SectionState = 'ok' | 'unavailable' | 'failed'

export interface SectionStatus {
  state: SectionState
  reason?: string
}

export type { SourceEntry } from './_evidence.ts'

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
  /** Human-readable category name for peerCategory (Fase 5 polish: the UI
   * shows the name, not the raw id). Null when the name is unknown. */
  peerCategoryName: string | null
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

export function clearCategoriesCache(): void {
  categoriesCache = null
}

// ---------------------------------------------------------------------------

export async function fetchTokenBundle(
  resolved: Resolved,
  sources: SourceSet,
  sourceLog: SourceLog = new SourceLog(),
): Promise<TokenBundle> {
  const mint = resolved.mint
  const coinSrc = sources.hasProKey ? sources.pro : sources.demo
  const onchainSrc = sources.hasProKey ? sources.pro : sources.geckoterminal
  const fetchedAt = new Date().toISOString()

  const sections: Record<string, SectionStatus> = {}
  // The log is shared with resolution + the trades call (created per memo
  // in api/dd.ts), so source ids are unique across the whole memo.
  const log = sourceLog

  async function tracked<T>(
    section: string,
    key: string,
    endpoint: string,
    fn: () => Promise<T>,
    meta?: (value: T) => SourceMeta,
  ): Promise<T | null> {
    const res = await log.recordCall(key, endpoint, fn, meta)
    if (res.ok) {
      sections[section] = { state: 'ok' }
      return res.value
    }
    sections[section] = sectionFromError(res.error)
    return null
  }

  // --- Wave 1 ---------------------------------------------------------------
  const [identity, market, topHolders, holdersChart, coin, marketChart] =
    await Promise.all([
      tracked(
        'identity',
        'info',
        `GET /onchain/networks/solana/tokens/${mint}/info`,
        () => onchainSrc.tokenInfo(mint),
        (v) => ({
          sourceUpdatedAt: v.holdersLastUpdated ?? null,
          rawSnippet: {
            gt_score: v.gtScore,
            holders_count: v.holdersCount,
            mint_authority: v.mintAuthority,
            freeze_authority: v.freezeAuthority,
          },
        }),
      ),
      tracked(
        'market',
        'market',
        `GET /onchain/networks/solana/tokens/${mint}`,
        () => onchainSrc.tokenData(mint),
        (v) => ({
          rawSnippet: {
            price_usd: v.priceUsd,
            market_cap_usd: v.marketCapUsd,
            fdv_usd: v.fdvUsd,
            volume_usd_h24: v.volume24hUsd,
          },
        }),
      ),
      tracked(
        'holders',
        'holders',
        `GET /onchain/networks/solana/tokens/${mint}/top_holders`,
        () => onchainSrc.topHolders(mint, 40),
        (v) => ({
          sourceUpdatedAt: v.lastUpdatedAt ?? null,
          rawSnippet: {
            holders_count: v.holders.length,
            top1_percentage: v.holders[0]?.percentage ?? null,
          },
        }),
      ),
      tracked(
        'holdersChart',
        'holdersChart',
        `GET /onchain/networks/solana/tokens/${mint}/holders_chart`,
        () => onchainSrc.holdersChart(mint),
        (v) => ({
          rawSnippet: {
            points: v.length,
            latest_count: v.length > 0 ? v[v.length - 1].count : null,
          },
        }),
      ),
      resolved.coinId
        ? tracked(
            'coin',
            'coin',
            `GET /coins/${resolved.coinId}`,
            () => coinSrc.coin(resolved.coinId as string),
            (v) => ({
              rawSnippet: {
                current_price_usd: v.currentPriceUsd,
                market_cap_usd: v.marketCapUsd,
                market_cap_rank: v.marketCapRank,
              },
            }),
          )
        : Promise.resolve(null),
      resolved.coinId
        ? tracked(
            'marketChart',
            'marketChart',
            `GET /coins/${resolved.coinId}/market_chart`,
            () =>
              coinSrc.marketChart(resolved.coinId as string, 30),
            (v) => ({ rawSnippet: { points: v.prices.length } }),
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
      'pools',
      `GET /onchain/networks/solana/tokens/${mint}/pools`,
      () => onchainSrc.tokenPools(mint, 1),
      (v) => ({
        rawSnippet: {
          pools: v.length,
          top_reserve_usd: v[0]?.reserveUsd ?? null,
        },
      }),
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
      'ohlcv',
      `GET /onchain/networks/solana/pools/${topPool.address}/ohlcv/day`,
      () => onchainSrc.poolOhlcv(topPool.address, 'day', 1, 30),
      (v) => ({
        rawSnippet: {
          candles: v.length,
          last_close: v.length > 0 ? v[v.length - 1][4] : null,
        },
      }),
    )
    ohlcv = rows ?? []
  } else {
    sections.ohlcv = { state: 'unavailable', reason: 'Tidak ada pool untuk diambil OHLCV-nya.' }
  }

  // --- Wave 2c: peers (C4), paginated until 5 collected ----------------------
  let peers: Peer[] = []
  let peerCategory: string | null = null
  let peerCategoryName: string | null = null
  if (coin) {
    try {
      // Categories are cached 1h (SPEC §4.2). A cache hit makes no call, so
      // no source entry is recorded for this memo — the peers rows then cite
      // the markets calls (C4), which are recorded per memo.
      let categories: Category[] | null
      if (categoriesCache && Date.now() - categoriesCache.at < 3_600_000) {
        categories = categoriesCache.data
      } else {
        const catRes = await log.recordCall(
          'categories',
          'GET /coins/categories/list',
          () => coinSrc.categories(),
          (v) => ({ rawSnippet: { categories: v.length } }),
        )
        if (!catRes.ok) {
          categories = null
          sections.peers = sectionFromError(catRes.error)
        } else {
          categories = catRes.value
          categoriesCache = { at: Date.now(), data: categories }
        }
      }
      if (categories === null) {
        // sections.peers already set from the categories error above.
      } else {
        const byName = new Map(categories.map((c) => [c.name.toLowerCase(), c.id]))
        const categoryId = coin.categories
          .map((name) => byName.get(name.toLowerCase()))
          .find((id): id is string => typeof id === 'string')
        if (categoryId) {
          peerCategory = categoryId
          peerCategoryName =
            categories.find((c) => c.id === categoryId)?.name ?? null
          const seen = new Set<string>([coin.id])
          for (let page = 1; page <= 3 && peers.length < 5; page++) {
            const pageRes = await log.recordCall(
              'markets',
              `GET /coins/markets?category=${categoryId}&page=${page}`,
              () => coinSrc.markets(categoryId, page, 20),
              (v) => ({ rawSnippet: { page, returned: v.length } }),
            )
            if (!pageRes.ok) {
              // A failed page keeps peers collected so far; only an empty
              // result marks the section failed.
              if (peers.length === 0) sections.peers = sectionFromError(pageRes.error)
              break
            }
            const batch = pageRes.value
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
    peerCategoryName,
    sections,
    sources: log.entries,
    fetchedAt,
  }
}
