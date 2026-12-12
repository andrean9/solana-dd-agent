/**
 * CoinGecko adapters — one adapter per source, one internal model.
 *
 * Sources (SPEC §4.2, R11): Pro (`pro-api.coingecko.com`, needs
 * `COINGECKO_API_KEY`), Demo (`api.coingecko.com`, keyless coin-level
 * endpoints only — onchain endpoints answer 401 without a Demo key, verified
 * live 11 Des 2026), GeckoTerminal (`api.geckoterminal.com`, keyless).
 * Each adapter maps its own response shape into the internal model in
 * `./types.ts`. Nothing outside this file may touch a raw payload.
 *
 * Verified live 11 Des 2026 (see `api/fixtures/README.md`):
 * - Pro: every endpoint in the interface answers 200, including Analyst+
 *   `top_holders`, `holders_chart`, `wallets/balances` and `trades`.
 * - `holders=max` returns only 10 holders; use `holders=40` for Solana.
 * - Demo keyless: /search, /coins/{id}, /market_chart, /categories/list,
 *   /coins/markets answer 200. Demo onchain answers 401.
 * - No response carries rate-limit headers; quota is read via /key.
 */
import type {
  Category,
  CoinData,
  HoldersChartPoint,
  KeyInfo,
  MarketChart,
  OhlcvRow,
  Peer,
  PoolSearchResult,
  PoolSummary,
  SearchCandidate,
  TokenIdentity,
  TokenMarket,
  TokenPrice,
  TopHolders,
  Trade,
  WalletBalances,
  WalletPnl,
} from './_types.ts'

export type ApiErrorCode =
  | 'unauthorized'
  | 'not_found'
  | 'rate_limited'
  | 'timeout'
  | 'upstream'
  | 'bad_response'
  | 'not_available'
  | 'no_key'

export class ApiError extends Error {
  code: ApiErrorCode
  status: number | null
  retryable: boolean

  constructor(code: ApiErrorCode, message: string, status: number | null = null) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
    this.retryable = code === 'rate_limited' || code === 'timeout'
  }
}

export function toApiError(status: number, detail = ''): ApiError {
  const suffix = detail ? `: ${detail}` : ''
  if (status === 401 || status === 403) {
    return new ApiError('unauthorized', `CoinGecko menolak permintaan (HTTP ${status})${suffix}`, status)
  }
  if (status === 404) {
    return new ApiError('not_found', `CoinGecko tidak punya resource itu (HTTP 404)${suffix}`, status)
  }
  if (status === 429) {
    return new ApiError('rate_limited', `Batas rate CoinGecko tercapai (HTTP 429)${suffix}`, status)
  }
  if (status >= 500) {
    return new ApiError('upstream', `Server CoinGecko bermasalah (HTTP ${status})${suffix}`, status)
  }
  return new ApiError('upstream', `Kesalahan CoinGecko (HTTP ${status})${suffix}`, status)
}

export interface FetchOptions {
  timeoutMs?: number
  headers?: Record<string, string>
}

/** Raw JSON fetcher with timeout, one retry on 429 (with backoff) and one retry on timeout. */
export async function fetchJson(
  url: string,
  opts: FetchOptions = {},
): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? 8000
  let lastError: ApiError | null = null
  // attempt 0 = first try, attempt 1 = the single retry
  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json', ...(opts.headers ?? {}) },
        signal: controller.signal,
      })
      clearTimeout(timer)
      if (res.status === 429 && attempt === 0) {
        const retryAfter = Number(res.headers.get('retry-after') ?? '1')
        const waitMs = Number.isFinite(retryAfter)
          ? Math.min(Math.max(retryAfter, 1), 5) * 1000
          : 1000
        await new Promise((r) => setTimeout(r, waitMs))
        continue
      }
      if (!res.ok) {
        let detail = ''
        try {
          const text = await res.text()
          detail = text.slice(0, 200)
        } catch {
          detail = ''
        }
        throw toApiError(res.status, detail)
      }
      try {
        return (await res.json()) as unknown
      } catch {
        throw new ApiError('bad_response', 'CoinGecko menjawab dengan data non-JSON')
      }
    } catch (err) {
      clearTimeout(timer)
      if (err instanceof ApiError) {
        if (err.code === 'rate_limited' && attempt === 0) {
          await new Promise((r) => setTimeout(r, 1000))
          continue
        }
        throw err
      }
      const isTimeout =
        err instanceof Error &&
        (err.name === 'AbortError' || err.name === 'TimeoutError')
      lastError = new ApiError(
        isTimeout ? 'timeout' : 'upstream',
        isTimeout
          ? `Permintaan CoinGecko kehabisan waktu setelah ${timeoutMs} ms`
          : `Permintaan CoinGecko gagal: ${err instanceof Error ? err.message : 'kesalahan tidak diketahui'}`,
      )
      if (attempt === 0) {
        continue // one retry on timeout / network failure (cold-start safe)
      }
      throw lastError
    }
  }
  throw lastError ?? new ApiError('upstream', 'Permintaan CoinGecko gagal')
}

// ---------------------------------------------------------------------------
// Coercion helpers. The APIs mix numbers and numeric strings; null stays null.
// ---------------------------------------------------------------------------

export function num(v: unknown): number | null {
  if (v === null || v === undefined) return null
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' ? v : Number.NaN
  return Number.isFinite(n) ? n : null
}

export function str(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function boolOrNull(v: unknown): boolean | null {
  return typeof v === 'boolean' ? v : null
}

function asArray(v: unknown): unknown[] {
  return Array.isArray(v) ? v : []
}

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {}
}

// ---------------------------------------------------------------------------
// Parsers: raw payload -> internal model. Exported for fixture tests.
// ---------------------------------------------------------------------------

export function parseSearch(raw: unknown): SearchCandidate[] {
  const coins = asArray(asRecord(raw).coins)
  return coins
    .map((c) => {
      const r = asRecord(c)
      return {
        coinId: str(r.id) ?? '',
        name: str(r.name) ?? '',
        symbol: str(r.symbol) ?? '',
        marketCapRank: num(r.market_cap_rank),
      }
    })
    .filter((c) => c.coinId.length > 0)
}

export function parseSearchPools(raw: unknown): PoolSearchResult[] {
  return asArray(asRecord(raw).data).map((p) => {
    const r = asRecord(p)
    const attrs = asRecord(r.attributes)
    const rel = asRecord(r.relationships)
    const base = asRecord(asRecord(rel.base_token).data)
    const quote = asRecord(asRecord(rel.quote_token).data)
    return {
      poolId: str(r.id) ?? '',
      poolAddress: str(attrs.address) ?? '',
      name: str(attrs.name) ?? '',
      baseTokenAddress: str(base.id)?.replace(/^solana_/, '') ?? null,
      quoteTokenAddress: str(quote.id)?.replace(/^solana_/, '') ?? null,
      dex: str(asRecord(asRecord(rel.dex).data).id) ?? null,
    }
  })
}

function parseHoneypot(v: unknown): 'yes' | 'no' | 'unknown' | null {
  if (v === true || v === 'yes') return 'yes'
  if (v === false || v === 'no') return 'no'
  if (v === 'unknown') return 'unknown'
  return null
}

export function parseTokenInfo(raw: unknown): TokenIdentity {
  const doc = asRecord(raw)
  const data = asRecord(doc.data)
  const attrs = asRecord(data.attributes ?? doc.attributes)
  const holders = asRecord(attrs.holders)
  const dist = asRecord(holders.distribution_percentage)
  const launchpad = asRecord(attrs.launchpad_details)
  return {
    address: str(attrs.address) ?? '',
    name: str(attrs.name) ?? '',
    symbol: str(attrs.symbol) ?? '',
    decimals: num(attrs.decimals),
    imageUrl: str(attrs.image_url),
    coinId: str(attrs.coingecko_coin_id),
    description: str(attrs.description),
    websites: asArray(attrs.websites).filter((w): w is string => typeof w === 'string'),
    discordUrl: str(attrs.discord_url),
    telegramHandle: str(attrs.telegram_handle),
    twitterHandle: str(attrs.twitter_handle),
    categories: asArray(attrs.categories).filter((c): c is string => typeof c === 'string'),
    gtScore: num(attrs.gt_score),
    gtVerified: boolOrNull(attrs.gt_verified),
    holdersCount: num(holders.count),
    holdersDistribution: {
      top10: num(dist.top_10),
      from11To20: num(dist['11_20']),
      from21To40: num(dist['21_40']),
      rest: num(dist.rest),
    },
    holdersLastUpdated: str(holders.last_updated),
    mintAuthority: attrs.mint_authority === 'no' ? 'no' : str(attrs.mint_authority),
    freezeAuthority: attrs.freeze_authority === 'no' ? 'no' : str(attrs.freeze_authority),
    isHoneypot: parseHoneypot(attrs.is_honeypot),
    isNsfw: boolOrNull(attrs.is_nsfw),
    developerAddress: str(attrs.developer_address),
    developerHoldingPercentage: num(attrs.developer_holding_percentage),
    launchpadCompleted: boolOrNull(launchpad.completed),
  }
}

export function parsePoolSummary(item: unknown): PoolSummary {
  const r = asRecord(item)
  const attrs = asRecord(r.attributes)
  const vol = asRecord(attrs.volume_usd)
  const priceChange = asRecord(attrs.price_change_percentage)
  const txns = asRecord(asRecord(attrs.transactions).h24)
  const rel = asRecord(r.relationships)
  return {
    id: str(r.id) ?? '',
    address: str(attrs.address) ?? '',
    name: str(attrs.name) ?? '',
    dex: str(asRecord(asRecord(rel.dex).data).id) ?? null,
    reserveUsd: num(attrs.reserve_in_usd),
    volume24hUsd: num(vol.h24),
    priceChange24hPct: num(priceChange.h24),
    txns24h: {
      buys: num(txns.buys),
      sells: num(txns.sells),
      buyers: num(txns.buyers),
      sellers: num(txns.sellers),
      uniqueTraders: num(txns.unique_traders),
    },
    poolCreatedAt: str(attrs.pool_created_at),
    fdvUsd: num(attrs.fdv_usd),
    marketCapUsd: num(attrs.market_cap_usd),
  }
}

export function parseTokenData(raw: unknown): TokenMarket {
  const data = asRecord(asRecord(raw).data)
  const attrs = asRecord(data.attributes)
  const vol = asRecord(attrs.volume_usd)
  const included = asArray(asRecord(raw).included)
  const topPools = included
    .filter((x) => asRecord(x).type === 'pool')
    .map((x) => parsePoolSummary(x))
  return {
    priceUsd: num(attrs.price_usd),
    fdvUsd: num(attrs.fdv_usd),
    marketCapUsd: num(attrs.market_cap_usd),
    totalSupply: num(attrs.total_supply),
    normalizedTotalSupply: num(attrs.normalized_total_supply),
    volume24hUsd: num(vol.h24),
    totalReserveUsd: num(attrs.total_reserve_in_usd),
    topPools,
  }
}

export function parseTokenPrice(raw: unknown): Record<string, TokenPrice> {
  // Pro onchain simple token_price answers a JSON:API doc whose attributes
  // hold one map per field, keyed by mint address — NOT the flat
  // {address: {usd, ...}} map of the coin-level /simple/token_price.
  const attrs = asRecord(asRecord(asRecord(raw).data).attributes)
  const prices = asRecord(attrs.token_prices)
  const mcaps = asRecord(attrs.market_cap_usd)
  const vols = asRecord(attrs.h24_volume_usd)
  const changes = asRecord(attrs.h24_price_change_percentage)
  const out: Record<string, TokenPrice> = {}
  for (const [addr, v] of Object.entries(prices)) {
    out[addr] = {
      priceUsd: num(v),
      change24hPct: num(changes[addr]),
      marketCapUsd: num(mcaps[addr]),
      volume24hUsd: num(vols[addr]),
    }
  }
  return out
}

export function parsePools(raw: unknown): PoolSummary[] {
  return asArray(asRecord(raw).data).map((p) => parsePoolSummary(p))
}

export function parseOhlcv(raw: unknown): OhlcvRow[] {
  const attrs = asRecord(asRecord(asRecord(raw).data).attributes)
  const list = asArray(attrs.ohlcv_list)
  // Fase 8 QA: both the Pro and the GeckoTerminal API return ohlcv_list
  // NEWEST-FIRST (fixture first row 2026-12-11, last row 2026-11-12).
  // Consumers (memo 24h high/low, sparkline closes) assume chronological
  // order, so normalise here — ascending by timestamp — instead of
  // trusting the wire order. Before this fix the memo's "24h high/low"
  // silently showed the OLDEST candle (11 Nov: $0,2686/$0,2517) while the
  // price was $0,19.
  return list
    .map((row) => (Array.isArray(row) ? row.map((v) => num(v)) : []))
    .filter((row): row is OhlcvRow => row.length === 6 && row.every((v) => v !== null))
    .map((row) => row as unknown as OhlcvRow)
    .sort((a, b) => a[0] - b[0])
}

export function parseTopHolders(raw: unknown): TopHolders {
  const attrs = asRecord(asRecord(asRecord(raw).data).attributes)
  return {
    lastUpdatedAt: str(attrs.last_updated_at),
    holders: asArray(attrs.holders).map((h) => {
      const r = asRecord(h)
      return {
        rank: num(r.rank) ?? 0,
        address: str(r.address) ?? '',
        label: str(r.label),
        amount: num(r.amount),
        percentage: num(r.percentage),
        valueUsd: num(r.value),
      }
    }),
  }
}

export function parseHoldersChart(raw: unknown): HoldersChartPoint[] {
  const attrs = asRecord(asRecord(asRecord(raw).data).attributes)
  return asArray(attrs.token_holders_list)
    .map((p) => (Array.isArray(p) ? p : []))
    .filter((p): p is [string, number] => p.length === 2 && typeof p[0] === 'string')
    .map(([at, count]) => ({ at, count: num(count) ?? 0 }))
}

export function parseCoinSolanaMint(raw: unknown): string | null {
  // Resolution (SPEC §2.1, R13): the Solana contract address of a coin is
  // the proof a /search candidate is the Solana token we want. Read it from
  // detail_platforms.solana.contract_address, falling back to
  // platforms.solana. Returns null when the coin has no Solana contract —
  // that candidate is NOT a Solana token, never auto-picked.
  const r = asRecord(raw)
  const detail = asRecord(r.detail_platforms)
  const solanaDetail = asRecord(detail.solana)
  const byDetail = str(solanaDetail.contract_address)
  if (byDetail) return byDetail
  const platforms = asRecord(r.platforms)
  return str(platforms.solana)
}

export function parseCoin(raw: unknown): CoinData {
  const r = asRecord(raw)
  const md = asRecord(r.market_data)
  const price = asRecord(md.current_price)
  const mcap = asRecord(md.market_cap)
  const fdv = asRecord(md.fully_diluted_valuation)
  const vol = asRecord(md.total_volume)
  const ath = asRecord(md.ath)
  const athDate = asRecord(md.ath_date)
  const atl = asRecord(md.atl)
  return {
    id: str(r.id) ?? '',
    name: str(r.name) ?? '',
    symbol: str(r.symbol) ?? '',
    categories: asArray(r.categories).filter((c): c is string => typeof c === 'string'),
    marketCapRank: num(md.market_cap_rank ?? r.market_cap_rank),
    currentPriceUsd: num(price.usd),
    marketCapUsd: num(mcap.usd),
    fdvUsd: num(fdv.usd),
    volume24hUsd: num(vol.usd),
    change24hPct: num(md.price_change_percentage_24h),
    change7dPct: num(md.price_change_percentage_7d),
    change30dPct: num(md.price_change_percentage_30d),
    athUsd: num(ath.usd),
    athDate: str(athDate.usd),
    atlUsd: num(atl.usd),
    circulatingSupply: num(md.circulating_supply),
    totalSupply: num(md.total_supply),
    maxSupply: num(md.max_supply),
  }
}

export function parseMarketChart(raw: unknown): MarketChart {
  const r = asRecord(raw)
  const pair = (v: unknown): Array<[number, number]> =>
    asArray(v)
      .map((p) => (Array.isArray(p) ? [num(p[0]), num(p[1])] : [null, null]))
      .filter((p): p is [number, number] => p[0] !== null && p[1] !== null)
  return { prices: pair(r.prices), marketCaps: pair(r.market_caps) }
}

export function parseCategories(raw: unknown): Category[] {
  return asArray(raw)
    .map((c) => {
      const r = asRecord(c)
      return { id: str(r.category_id) ?? '', name: str(r.name) ?? '' }
    })
    .filter((c) => c.id.length > 0)
}

export function parseMarkets(raw: unknown): Peer[] {
  return asArray(raw).map((m) => {
    const r = asRecord(m)
    return {
      id: str(r.id) ?? '',
      name: str(r.name) ?? '',
      symbol: str(r.symbol) ?? '',
      currentPriceUsd: num(r.current_price),
      marketCapUsd: num(r.market_cap),
      change24hPct: num(r.price_change_percentage_24h),
    }
  })
}

export function parseWalletBalances(raw: unknown): WalletBalances {
  const attrs = asRecord(asRecord(asRecord(raw).data).attributes)
  return {
    walletAddress: str(attrs.wallet_address) ?? '',
    totalValueUsd: num(attrs.total_value_usd),
    totalHoldings: num(attrs.total_holdings),
    holdings: asArray(attrs.balances).map((b) => {
      const r = asRecord(b)
      // balance may arrive as a string; balance_raw is raw units — convert
      // with decimals when balance is absent (SPEC §2.4.1 W1).
      const decimals = num(r.decimals)
      let balance = num(r.balance)
      if (balance === null && r.balance_raw !== undefined && r.balance_raw !== null) {
        const rawAmt = num(r.balance_raw)
        balance = rawAmt === null ? null : decimals !== null ? rawAmt / 10 ** decimals : rawAmt
      }
      return {
        address: str(r.address) ?? '',
        symbol: str(r.symbol),
        name: str(r.name),
        balance,
        valueUsd: num(r.value_usd),
        // Live-verified field names (Fase 7, Pro response 11 Des 2026):
        // `price_usd` and `h24_price_change_percentage`. The older
        // `price` / `price_change_24h` names are kept as fallbacks only —
        // the Fase 1 parser read those and silently returned nulls.
        priceUsd: num(r.price_usd ?? r.price),
        change24hPct: num(r.h24_price_change_percentage ?? r.price_change_24h),
      }
    }),
  }
}

export function parseWalletPnl(raw: unknown): WalletPnl {
  const attrs = asRecord(asRecord(asRecord(raw).data).attributes)
  // Live-verified field names (Fase 7, Pro response + docs 11 Des 2026):
  // `total_realized_pnl_usd` / `total_unrealized_pnl_usd` (strings) and a
  // `token_stats` array with one entry per traded token. The Fase 1
  // parser read `realized_usd` / `unrealized_usd`, which the real API
  // never sends — kept only as a last-resort fallback.
  return {
    realizedUsd: num(
      attrs.total_realized_pnl_usd ?? attrs.realized_pnl_usd ?? attrs.realized_usd,
    ),
    unrealizedUsd: num(
      attrs.total_unrealized_pnl_usd ??
        attrs.unrealized_pnl_usd ??
        attrs.unrealized_usd,
    ),
    totalTokens: num(attrs.total_tokens),
    tokenStats: asArray(attrs.token_stats).map((t) => {
      const r = asRecord(t)
      return {
        address: str(r.address) ?? '',
        symbol: str(r.symbol),
        name: str(r.name),
        realizedUsd: num(r.realized_pnl_usd),
        unrealizedUsd: num(r.unrealized_pnl_usd),
        averageBuyPriceUsd: num(r.average_buy_price_usd),
        averageSellPriceUsd: num(r.average_sell_price_usd),
        totalBuyCount: num(r.total_buy_count),
        totalSellCount: num(r.total_sell_count),
        totalBuyUsd: num(r.total_buy_usd),
        totalSellUsd: num(r.total_sell_usd),
      }
    }),
  }
}

export function parseKeyInfo(raw: unknown): KeyInfo {
  const r = asRecord(raw)
  return {
    plan: str(r.plan),
    rateLimitPerMinute: num(r.rate_limit_request_per_minute),
    monthlyCallCredit: num(r.monthly_call_credit),
    currentTotalMonthlyCalls: num(r.current_total_monthly_calls),
    currentRemainingMonthlyCalls: num(r.current_remaining_monthly_calls),
  }
}

export function parseTrades(raw: unknown): Trade[] {
  return asArray(asRecord(raw).data).map((t) => {
    const attrs = asRecord(asRecord(t).attributes)
    const kindRaw = str(attrs.kind)
    return {
      poolAddress: str(attrs.pool_address) ?? '',
      dex: str(attrs.pool_dex),
      blockNumber: num(attrs.block_number),
      blockTimestamp: str(attrs.block_timestamp),
      txHash: str(attrs.tx_hash) ?? '',
      txFromAddress: str(attrs.tx_from_address),
      kind: kindRaw === 'buy' || kindRaw === 'sell' ? kindRaw : 'unknown',
      fromTokenAddress: str(attrs.from_token_address),
      toTokenAddress: str(attrs.to_token_address),
      fromTokenAmount: num(attrs.from_token_amount),
      toTokenAmount: num(attrs.to_token_amount),
      priceFromUsd: num(attrs.price_from_in_usd),
      volumeUsd: num(attrs.volume_in_usd),
    }
  })
}

// ---------------------------------------------------------------------------
// Adapters
// ---------------------------------------------------------------------------

export type Fetcher = (url: string, opts?: FetchOptions) => Promise<unknown>

export interface CoinGeckoSource {
  name: 'pro' | 'demo' | 'geckoterminal'
  search(query: string): Promise<SearchCandidate[]>
  searchPools(query: string): Promise<PoolSearchResult[]>
  tokenInfo(mint: string): Promise<TokenIdentity>
  tokenData(mint: string): Promise<TokenMarket>
  tokenPrice(mints: string[]): Promise<Record<string, TokenPrice>>
  tokenPools(mint: string, page?: number): Promise<PoolSummary[]>
  poolOhlcv(
    poolAddress: string,
    timeframe?: string,
    aggregate?: number,
    limit?: number,
  ): Promise<OhlcvRow[]>
  topHolders(mint: string, holders?: number): Promise<TopHolders>
  holdersChart(mint: string): Promise<HoldersChartPoint[]>
  coin(id: string): Promise<CoinData>
  /** Solana contract address of a coin, or null when it has none (R13). */
  coinSolanaMint(id: string): Promise<string | null>
  marketChart(id: string, days?: number): Promise<MarketChart>
  categories(): Promise<Category[]>
  markets(categoryId: string, page?: number, perPage?: number): Promise<Peer[]>
  walletBalances(address: string): Promise<WalletBalances>
  walletPnl(address: string): Promise<WalletPnl>
  tokenTrades(mint: string): Promise<Trade[]>
}

function notAvailable(source: string, what: string): ApiError {
  return new ApiError(
    'not_available',
    `${what} tidak tersedia di sumber ${source}`,
  )
}

const SOLANA = 'solana'

export class ProAdapter implements CoinGeckoSource {
  name = 'pro' as const
  private base = 'https://pro-api.coingecko.com/api/v3'
  private key: string | undefined
  private fetchJson: Fetcher

  constructor(key: string | undefined, fetchJsonImpl: Fetcher = fetchJson) {
    this.key = key
    this.fetchJson = fetchJsonImpl
  }

  private requireKey(): string {
    if (!this.key) {
      throw new ApiError('no_key', 'COINGECKO_API_KEY belum diatur; adapter Pro butuh key')
    }
    return this.key
  }

  private async get(path: string, params: Record<string, string> = {}): Promise<unknown> {
    const key = this.requireKey()
    const qs = new URLSearchParams(params).toString()
    const url = `${this.base}${path}${qs ? `?${qs}` : ''}`
    return this.fetchJson(url, { headers: { 'x-cg-pro-api-key': key } })
  }

  async search(query: string): Promise<SearchCandidate[]> {
    return parseSearch(await this.get('/search', { query }))
  }

  async searchPools(query: string): Promise<PoolSearchResult[]> {
    return parseSearchPools(await this.get('/onchain/search/pools', { query, network: SOLANA }))
  }

  async tokenInfo(mint: string): Promise<TokenIdentity> {
    return parseTokenInfo(await this.get(`/onchain/networks/${SOLANA}/tokens/${mint}/info`))
  }

  async tokenData(mint: string): Promise<TokenMarket> {
    return parseTokenData(
      await this.get(`/onchain/networks/${SOLANA}/tokens/${mint}`, { include: 'top_pools' }),
    )
  }

  async tokenPrice(mints: string[]): Promise<Record<string, TokenPrice>> {
    return parseTokenPrice(
      await this.get(`/onchain/simple/networks/${SOLANA}/token_price/${mints.join(',')}`, {
        include_24hr_price_change: 'true',
        include_market_cap: 'true',
        include_24hr_vol: 'true',
      }),
    )
  }

  async tokenPools(mint: string, page = 1): Promise<PoolSummary[]> {
    return parsePools(
      await this.get(`/onchain/networks/${SOLANA}/tokens/${mint}/pools`, { page: String(page) }),
    )
  }

  async poolOhlcv(
    poolAddress: string,
    timeframe = 'day',
    aggregate = 1,
    limit = 30,
  ): Promise<OhlcvRow[]> {
    return parseOhlcv(
      await this.get(`/onchain/networks/${SOLANA}/pools/${poolAddress}/ohlcv/${timeframe}`, {
        aggregate: String(aggregate),
        limit: String(limit),
        currency: 'usd',
      }),
    )
  }

  async topHolders(mint: string, holders = 40): Promise<TopHolders> {
    // holders=max returns only 10 on this key; always request 40 for Solana.
    return parseTopHolders(
      await this.get(`/onchain/networks/${SOLANA}/tokens/${mint}/top_holders`, {
        holders: String(holders),
      }),
    )
  }

  async holdersChart(mint: string): Promise<HoldersChartPoint[]> {
    return parseHoldersChart(
      await this.get(`/onchain/networks/${SOLANA}/tokens/${mint}/holders_chart`),
    )
  }

  async coin(id: string): Promise<CoinData> {
    return parseCoin(
      await this.get(`/coins/${encodeURIComponent(id)}`, {
        localization: 'false',
        tickers: 'false',
        community_data: 'false',
        developer_data: 'false',
      }),
    )
  }

  async coinSolanaMint(id: string): Promise<string | null> {
    return parseCoinSolanaMint(
      await this.get(`/coins/${encodeURIComponent(id)}`, {
        localization: 'false',
        tickers: 'false',
        community_data: 'false',
        developer_data: 'false',
      }),
    )
  }

  async marketChart(id: string, days = 30): Promise<MarketChart> {
    return parseMarketChart(
      await this.get(`/coins/${encodeURIComponent(id)}/market_chart`, {
        vs_currency: 'usd',
        days: String(days),
      }),
    )
  }

  async categories(): Promise<Category[]> {
    return parseCategories(await this.get('/coins/categories/list'))
  }

  async markets(categoryId: string, page = 1, perPage = 20): Promise<Peer[]> {
    return parseMarkets(
      await this.get('/coins/markets', {
        vs_currency: 'usd',
        category: categoryId,
        order: 'market_cap_desc',
        per_page: String(perPage),
        page: String(page),
        price_change_percentage: '24h',
      }),
    )
  }

  async keyInfo(): Promise<KeyInfo> {
    return parseKeyInfo(await this.get('/key'))
  }

  async walletBalances(address: string): Promise<WalletBalances> {
    return parseWalletBalances(
      await this.get(`/onchain/wallets/${address}/balances`, {
        networks: SOLANA,
        per_page: '100',
      }),
    )
  }

  async walletPnl(address: string): Promise<WalletPnl> {
    return parseWalletPnl(
      await this.get(`/onchain/wallets/${address}/pnl`, { networks: SOLANA }),
    )
  }

  async tokenTrades(mint: string): Promise<Trade[]> {
    return parseTrades(await this.get(`/onchain/networks/${SOLANA}/tokens/${mint}/trades`))
  }
}

export class DemoAdapter implements CoinGeckoSource {
  name = 'demo' as const
  private base = 'https://api.coingecko.com/api/v3'
  private fetchJson: Fetcher

  constructor(fetchJsonImpl: Fetcher = fetchJson) {
    this.fetchJson = fetchJsonImpl
  }

  private async get(path: string, params: Record<string, string> = {}): Promise<unknown> {
    const qs = new URLSearchParams(params).toString()
    return this.fetchJson(`${this.base}${path}${qs ? `?${qs}` : ''}`)
  }

  async search(query: string): Promise<SearchCandidate[]> {
    return parseSearch(await this.get('/search', { query }))
  }

  async searchPools(_query: string): Promise<PoolSearchResult[]> {
    throw notAvailable('demo', 'onchain pool search (needs a Demo API key)')
  }

  async tokenInfo(_mint: string): Promise<TokenIdentity> {
    throw notAvailable('demo', 'onchain token info (needs a Demo API key)')
  }

  async tokenData(_mint: string): Promise<TokenMarket> {
    throw notAvailable('demo', 'onchain token data (needs a Demo API key)')
  }

  async tokenPrice(_mints: string[]): Promise<Record<string, TokenPrice>> {
    throw notAvailable('demo', 'onchain token price (needs a Demo API key)')
  }

  async tokenPools(_mint: string, _page = 1): Promise<PoolSummary[]> {
    throw notAvailable('demo', 'onchain token pools (needs a Demo API key)')
  }

  async poolOhlcv(
    _poolAddress: string,
    _timeframe = 'day',
    _aggregate = 1,
    _limit = 30,
  ): Promise<OhlcvRow[]> {
    throw notAvailable('demo', 'onchain pool OHLCV (needs a Demo API key)')
  }

  async topHolders(_mint: string, _holders = 40): Promise<TopHolders> {
    throw notAvailable('demo', 'top holders (Analyst+ on Pro)')
  }

  async holdersChart(_mint: string): Promise<HoldersChartPoint[]> {
    throw notAvailable('demo', 'holders chart (Analyst+ on Pro)')
  }

  async coin(id: string): Promise<CoinData> {
    return parseCoin(
      await this.get(`/coins/${encodeURIComponent(id)}`, {
        localization: 'false',
        tickers: 'false',
        community_data: 'false',
        developer_data: 'false',
      }),
    )
  }

  async coinSolanaMint(id: string): Promise<string | null> {
    return parseCoinSolanaMint(
      await this.get(`/coins/${encodeURIComponent(id)}`, {
        localization: 'false',
        tickers: 'false',
        community_data: 'false',
        developer_data: 'false',
      }),
    )
  }

  async marketChart(id: string, days = 30): Promise<MarketChart> {
    return parseMarketChart(
      await this.get(`/coins/${encodeURIComponent(id)}/market_chart`, {
        vs_currency: 'usd',
        days: String(days),
      }),
    )
  }

  async categories(): Promise<Category[]> {
    return parseCategories(await this.get('/coins/categories/list'))
  }

  async markets(categoryId: string, page = 1, perPage = 20): Promise<Peer[]> {
    return parseMarkets(
      await this.get('/coins/markets', {
        vs_currency: 'usd',
        category: categoryId,
        order: 'market_cap_desc',
        per_page: String(perPage),
        page: String(page),
        price_change_percentage: '24h',
      }),
    )
  }

  async walletBalances(_address: string): Promise<WalletBalances> {
    throw notAvailable('demo', 'wallet balances (Analyst+ on Pro)')
  }

  async walletPnl(_address: string): Promise<WalletPnl> {
    throw notAvailable('demo', 'wallet PnL (Analyst+ on Pro)')
  }

  async tokenTrades(_mint: string): Promise<Trade[]> {
    throw notAvailable('demo', 'token trades (Analyst+ on Pro)')
  }
}

export class GeckoTerminalAdapter implements CoinGeckoSource {
  name = 'geckoterminal' as const
  private base = 'https://api.geckoterminal.com/api/v2'
  private fetchJson: Fetcher

  constructor(fetchJsonImpl: Fetcher = fetchJson) {
    this.fetchJson = fetchJsonImpl
  }

  private async get(path: string, params: Record<string, string> = {}): Promise<unknown> {
    const qs = new URLSearchParams(params).toString()
    return this.fetchJson(`${this.base}${path}${qs ? `?${qs}` : ''}`)
  }

  async search(_query: string): Promise<SearchCandidate[]> {
    throw notAvailable('geckoterminal', 'coin search (use Pro or Demo)')
  }

  async searchPools(query: string): Promise<PoolSearchResult[]> {
    // GeckoTerminal search endpoint differs; map its pool search shape.
    const raw = await this.get(`/search/pools`, { query, network: SOLANA })
    return parseSearchPools(raw)
  }

  async tokenInfo(mint: string): Promise<TokenIdentity> {
    return parseTokenInfo(await this.get(`/networks/${SOLANA}/tokens/${mint}/info`))
  }

  async tokenData(mint: string): Promise<TokenMarket> {
    // GT token endpoint returns relationship ids for top pools, not pool
    // objects — topPools stays empty here; call tokenPools() to fill it.
    return parseTokenData(await this.get(`/networks/${SOLANA}/tokens/${mint}`))
  }

  async tokenPrice(_mints: string[]): Promise<Record<string, TokenPrice>> {
    throw notAvailable('geckoterminal', 'simple token price (unverified on this host)')
  }

  async tokenPools(mint: string, page = 1): Promise<PoolSummary[]> {
    return parsePools(await this.get(`/networks/${SOLANA}/tokens/${mint}/pools`, { page: String(page) }))
  }

  async poolOhlcv(
    poolAddress: string,
    timeframe = 'day',
    aggregate = 1,
    limit = 30,
  ): Promise<OhlcvRow[]> {
    return parseOhlcv(
      await this.get(`/networks/${SOLANA}/pools/${poolAddress}/ohlcv/${timeframe}`, {
        aggregate: String(aggregate),
        limit: String(limit),
      }),
    )
  }

  async topHolders(_mint: string, _holders = 40): Promise<TopHolders> {
    throw notAvailable('geckoterminal', 'top holders (Analyst+ on Pro)')
  }

  async holdersChart(_mint: string): Promise<HoldersChartPoint[]> {
    throw notAvailable('geckoterminal', 'holders chart (Analyst+ on Pro)')
  }

  async coin(_id: string): Promise<CoinData> {
    throw notAvailable('geckoterminal', 'coin data (use Pro or Demo)')
  }

  async coinSolanaMint(_id: string): Promise<string | null> {
    throw notAvailable('geckoterminal', 'coin platforms (use Pro or Demo)')
  }

  async marketChart(_id: string, _days = 30): Promise<MarketChart> {
    throw notAvailable('geckoterminal', 'market chart (use Pro or Demo)')
  }

  async categories(): Promise<Category[]> {
    throw notAvailable('geckoterminal', 'categories (use Pro or Demo)')
  }

  async markets(_categoryId: string, _page = 1, _perPage = 20): Promise<Peer[]> {
    throw notAvailable('geckoterminal', 'coin markets (use Pro or Demo)')
  }

  async walletBalances(_address: string): Promise<WalletBalances> {
    throw notAvailable('geckoterminal', 'wallet balances (Analyst+ on Pro)')
  }

  async walletPnl(_address: string): Promise<WalletPnl> {
    throw notAvailable('geckoterminal', 'wallet PnL (Analyst+ on Pro)')
  }

  async tokenTrades(_mint: string): Promise<Trade[]> {
    throw notAvailable('geckoterminal', 'token trades (use Pro)')
  }
}

export interface SourceSet {
  pro: ProAdapter
  demo: DemoAdapter
  geckoterminal: GeckoTerminalAdapter
  /** The source the runtime should use: Pro when a key exists, else GeckoTerminal for onchain + Demo for coin-level. */
  hasProKey: boolean
}

export function createSources(env: NodeJS.ProcessEnv = process.env): SourceSet {
  const key = env.COINGECKO_API_KEY
  return {
    pro: new ProAdapter(key),
    demo: new DemoAdapter(),
    geckoterminal: new GeckoTerminalAdapter(),
    hasProKey: typeof key === 'string' && key.length > 0,
  }
}
