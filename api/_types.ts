/**
 * Internal model — the SINGLE model every CoinGecko source adapter maps into
 * (SPEC §4.2, R11). Raw API shapes differ per source (Pro / Demo /
 * GeckoTerminal); nothing outside `api/_coingecko.ts` may touch a raw payload.
 *
 * Numbers that arrive as strings in the API (amount, percentage, value,
 * total_value_usd, price_usd on GeckoTerminal) are parsed to `number | null`
 * here. A value the API reports as `null` stays `null` — it is never coerced
 * to 0 (SPEC §5.3: null = unknown).
 */

export interface SearchCandidate {
  coinId: string
  name: string
  symbol: string
  marketCapRank: number | null
}

export interface PoolSearchResult {
  poolId: string
  poolAddress: string
  name: string
  baseTokenAddress: string | null
  quoteTokenAddress: string | null
  dex: string | null
}

export type HoneypotStatus = 'yes' | 'no' | 'unknown' | null

export interface HolderDistribution {
  top10: number | null
  from11To20: number | null
  from21To40: number | null
  rest: number | null
}

export interface TokenIdentity {
  address: string
  name: string
  symbol: string
  decimals: number | null
  imageUrl: string | null
  coinId: string | null
  description: string | null
  websites: string[]
  discordUrl: string | null
  telegramHandle: string | null
  twitterHandle: string | null
  categories: string[]
  gtScore: number | null
  gtVerified: boolean | null
  holdersCount: number | null
  holdersDistribution: HolderDistribution
  holdersLastUpdated: string | null
  mintAuthority: string | null
  freezeAuthority: string | null
  isHoneypot: HoneypotStatus
  isNsfw: boolean | null
  developerAddress: string | null
  developerHoldingPercentage: number | null
  launchpadCompleted: boolean | null
}

export interface PoolSummary {
  id: string
  address: string
  name: string
  dex: string | null
  reserveUsd: number | null
  volume24hUsd: number | null
  priceChange24hPct: number | null
  txns24h: {
    buys: number | null
    sells: number | null
    buyers: number | null
    sellers: number | null
    uniqueTraders: number | null
  }
  poolCreatedAt: string | null
  fdvUsd: number | null
  marketCapUsd: number | null
}

export interface TokenMarket {
  priceUsd: number | null
  fdvUsd: number | null
  marketCapUsd: number | null
  totalSupply: number | null
  normalizedTotalSupply: number | null
  volume24hUsd: number | null
  totalReserveUsd: number | null
  topPools: PoolSummary[]
}

export interface TokenPrice {
  priceUsd: number | null
  change24hPct: number | null
  marketCapUsd: number | null
  volume24hUsd: number | null
}

/** One OHLCV candle: [timestamp, open, high, low, close, volume]. */
export type OhlcvRow = [number, number, number, number, number, number]

export interface TopHolder {
  rank: number
  address: string
  /** Label from CoinGecko, or null. Null means "tanpa label" — never guessed. */
  label: string | null
  amount: number | null
  percentage: number | null
  valueUsd: number | null
}

export interface TopHolders {
  lastUpdatedAt: string | null
  holders: TopHolder[]
}

export interface HoldersChartPoint {
  at: string
  count: number
}

export interface CoinData {
  id: string
  name: string
  symbol: string
  categories: string[]
  marketCapRank: number | null
  currentPriceUsd: number | null
  marketCapUsd: number | null
  fdvUsd: number | null
  volume24hUsd: number | null
  change24hPct: number | null
  change7dPct: number | null
  change30dPct: number | null
  athUsd: number | null
  athDate: string | null
  atlUsd: number | null
  circulatingSupply: number | null
  totalSupply: number | null
  maxSupply: number | null
}

export interface MarketChart {
  prices: Array<[number, number]>
  marketCaps: Array<[number, number]>
}

export interface Category {
  id: string
  name: string
}

export interface Peer {
  id: string
  name: string
  symbol: string
  currentPriceUsd: number | null
  marketCapUsd: number | null
  change24hPct: number | null
}

export interface WalletHolding {
  address: string
  symbol: string | null
  name: string | null
  balance: number | null
  valueUsd: number | null
  priceUsd: number | null
  change24hPct: number | null
}

export interface WalletBalances {
  walletAddress: string
  /** Total value across the REQUESTED networks only (here: Solana). */
  totalValueUsd: number | null
  totalHoldings: number | null
  holdings: WalletHolding[]
}

/**
 * One entry of the W2 `token_stats` array (docs.coingecko.com/reference/
 * wallet-pnl, verified live 11 Des 2026): per-token realized/unrealized
 * PnL plus the trade history behind it. `unrealizedUsd` is null when the
 * wallet holds none of the token any more.
 */
export interface WalletTokenPnl {
  address: string
  symbol: string | null
  name: string | null
  realizedUsd: number | null
  unrealizedUsd: number | null
  averageBuyPriceUsd: number | null
  averageSellPriceUsd: number | null
  totalBuyCount: number | null
  totalSellCount: number | null
  totalBuyUsd: number | null
  totalSellUsd: number | null
}

/**
 * W2 wallet PnL (all-time, across the requested networks only — here:
 * Solana). Totals are wallet-wide; `tokenStats` carries the per-token
 * breakdown the ownership panel matches by mint address. When a wallet
 * has no trade history, the API answers 200 with totals 0 and an empty
 * `token_stats` — that is "PnL tidak dapat dihitung", not a zero PnL
 * (verified live 11 Des 2026 on a top JUP holder).
 */
export interface WalletPnl {
  realizedUsd: number | null
  unrealizedUsd: number | null
  totalTokens: number | null
  tokenStats: WalletTokenPnl[]
}

/** Response of GET /key: plan + quota for the Analyst key. */
export interface KeyInfo {
  plan: string | null
  rateLimitPerMinute: number | null
  monthlyCallCredit: number | null
  currentTotalMonthlyCalls: number | null
  currentRemainingMonthlyCalls: number | null
}

export interface Trade {
  poolAddress: string
  dex: string | null
  blockNumber: number | null
  blockTimestamp: string | null
  txHash: string
  txFromAddress: string | null
  kind: 'buy' | 'sell' | 'unknown'
  fromTokenAddress: string | null
  toTokenAddress: string | null
  fromTokenAmount: number | null
  toTokenAmount: number | null
  priceFromUsd: number | null
  volumeUsd: number | null
}
