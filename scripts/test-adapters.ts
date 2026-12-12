/**
 * Adapter + security tests (SPEC §7 Fase 1).
 *
 * Parses every fixture in `api/fixtures/` through the real adapter code,
 * using a stub fetcher that serves fixtures by URL — no network, no key.
 * Run: npm run test:adapters  (tsx scripts/test-adapters.ts)
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  ProAdapter,
  DemoAdapter,
  GeckoTerminalAdapter,
  createSources,
  toApiError,
  ApiError,
  parseWalletBalances,
  parseWalletPnl,
  parseTopHolders,
  type Fetcher,
} from '../api/_coingecko.ts'
import {
  validateInput,
  validateSolanaAddress,
  createRateLimiter,
  createCache,
  sanitizeErrorMessage,
  ValidationError,
} from '../api/_security.ts'

const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const JUP_POOL = 'C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg'
const TEST_WALLET = 'BzQSm5MAPKgmP69Pf5hWPkYefuawmSckyVCrJpbNjyxK'
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'fixtures')

function fixture(rel: string): unknown {
  return JSON.parse(readFileSync(path.join(FIXTURES, rel), 'utf-8')) as unknown
}

const PRO = 'https://pro-api.coingecko.com/api/v3'
const DEMO = 'https://api.coingecko.com/api/v3'
const GT = 'https://api.geckoterminal.com/api/v2'

function stubFetcher(): Fetcher {
  return async (url: string): Promise<unknown> => {
    if (url.startsWith(PRO)) {
      if (url.includes('/key')) return fixture('pro/key.json')
      if (url.includes('/onchain/search/pools')) return fixture('pro/search-pools-jup.json')
      if (url.includes('/search?')) return fixture('pro/search-jup.json')
      if (url.includes(`/tokens/${JUP}/info`)) return fixture('pro/token-info-jup.json')
      if (url.includes('token_price')) return fixture('pro/token-price-jup.json')
      if (url.includes(`/tokens/${JUP}/pools`)) return fixture('pro/pools-jup.json')
      if (url.includes('/ohlcv/day')) return fixture('pro/ohlcv-jup.json')
      if (url.includes('top_holders')) return fixture('pro/top-holders-jup.json')
      if (url.includes('holders_chart')) return fixture('pro/holders-chart-jup.json')
      if (url.includes('/market_chart')) return fixture('pro/market-chart-jup.json')
      if (url.includes('/coins/jupiter')) return fixture('pro/coin-jupiter.json')
      if (url.includes('categories/list')) return fixture('pro/categories.json')
      if (url.includes('/coins/markets')) return fixture('pro/markets-solana-ecosystem.json')
      if (url.includes('/wallets/')) return fixture('pro/wallet-balances-empty.json')
      if (url.includes('/trades')) return fixture('pro/trades-jup.json')
      if (url.includes(`/tokens/${JUP}?`)) return fixture('pro/token-jup.json')
    }
    if (url.startsWith(GT)) {
      if (url.includes(`/tokens/${JUP}/info`)) return fixture('geckoterminal/token-info-jup.json')
      if (url.includes(`/tokens/${JUP}/pools`)) return fixture('geckoterminal/pools-jup.json')
      if (url.includes('/ohlcv/day')) return fixture('geckoterminal/ohlcv-jup.json')
      if (url.includes(`/tokens/${JUP}`)) return fixture('geckoterminal/token-jup.json')
    }
    if (url.startsWith(DEMO)) {
      if (url.includes('/search?')) return fixture('pro/search-jup.json')
      if (url.includes('/market_chart')) return fixture('pro/market-chart-jup.json')
      if (url.includes('categories/list')) return fixture('pro/categories.json')
      if (url.includes('/coins/markets')) return fixture('pro/markets-solana-ecosystem.json')
      if (url.includes('/coins/')) return fixture('pro/coin-jupiter.json')
    }
    throw new Error(`stub fetcher: no fixture for ${url}`)
  }
}

const tests: Array<[string, () => void | Promise<void>]> = []
function test(name: string, fn: () => void | Promise<void>): void {
  tests.push([name, fn])
}

const stub = stubFetcher()
const pro = new ProAdapter('test-key', stub)
const demo = new DemoAdapter(stub)
const gt = new GeckoTerminalAdapter(stub)

// --- Pro adapter: parsing of real Pro responses ---------------------------
test('pro search: first candidate is the Solana JUP coin', async () => {
  const c = await pro.search('JUP')
  assert.equal(c[0]?.coinId, 'jupiter-exchange-solana')
  assert.equal(c[0]?.symbol, 'JUP')
  assert.equal(c[0]?.marketCapRank, 82)
})

test('pro searchPools: JUP appears in base or quote of a pool', async () => {
  const pools = await pro.searchPools('JUP')
  assert.equal(pools.length, 5)
  assert.ok(pools.every((p) => p.poolAddress.length > 0))
  assert.ok(
    pools.some((p) => p.baseTokenAddress === JUP || p.quoteTokenAddress === JUP),
    'expected JUP in base_token or quote_token of at least one pool',
  )
})

test('pro tokenInfo: identity + security fields', async () => {
  const info = await pro.tokenInfo(JUP)
  assert.equal(info.name, 'Jupiter')
  assert.equal(info.symbol, 'JUP')
  assert.equal(info.coinId, 'jupiter-exchange-solana')
  assert.ok(info.gtScore !== null && Math.abs(info.gtScore - 89.61) < 0.01)
  assert.equal(info.mintAuthority, 'no')
  assert.equal(info.freezeAuthority, 'no')
  assert.ok(info.holdersCount !== null && info.holdersCount > 800000)
  assert.ok(
    info.holdersDistribution.top10 !== null &&
      Math.abs(info.holdersDistribution.top10 - 64.71) < 0.01,
  )
})

test('pro tokenData: price, market cap, top pools from included', async () => {
  const m = await pro.tokenData(JUP)
  assert.ok(m.priceUsd !== null && Math.abs(m.priceUsd - 0.1888284554) < 1e-9)
  assert.ok(m.marketCapUsd !== null && Math.abs(m.marketCapUsd - 626791359.755683) < 0.01)
  assert.ok(m.topPools.length >= 1)
  assert.equal(m.topPools[0]?.address, JUP_POOL)
})

test('pro tokenPrice: JSON:API map shape (price, mcap, vol, 24h change)', async () => {
  const p = await pro.tokenPrice([JUP])
  const jup = p[JUP]
  assert.ok(jup !== undefined)
  assert.ok(jup.priceUsd !== null && Math.abs(jup.priceUsd - 0.1888284554) < 1e-9)
  assert.ok(jup.change24hPct !== null && Math.abs(jup.change24hPct - -6.904545038172481) < 1e-9)
  assert.ok(jup.marketCapUsd !== null && Math.abs(jup.marketCapUsd - 626791359.7556832) < 0.01)
  assert.ok(jup.volume24hUsd !== null && Math.abs(jup.volume24hUsd - 2341551.58421867) < 0.01)
})

test('pro keyInfo: plan + quota parse', async () => {
  const k = await pro.keyInfo()
  assert.equal(k.plan, 'Other')
  assert.equal(k.rateLimitPerMinute, 500)
  assert.equal(k.monthlyCallCredit, 500000)
  assert.equal(k.currentTotalMonthlyCalls, 1)
  assert.equal(k.currentRemainingMonthlyCalls, 499999)
})

test('pro topHolders max: original response returns only 10 holders', () => {
  const h = parseTopHolders(fixture('pro/top-holders-max10.json'))
  assert.equal(h.holders.length, 10)
  const top10 = h.holders.reduce((s, x) => s + (x.percentage ?? 0), 0)
  assert.ok(Math.abs(top10 - 64.7067) < 0.001, `top-10 sum is ${top10}`)
})

test('pro tokenPools: 3 pools, first has reserve', async () => {
  const pools = await pro.tokenPools(JUP)
  assert.equal(pools.length, 3)
  assert.ok(pools[0]?.reserveUsd !== null && (pools[0]?.reserveUsd ?? 0) > 0)
})

test('pro poolOhlcv: 30 rows, 6-number candles, chronological', async () => {
  const rows = await pro.poolOhlcv(JUP_POOL, 'day', 1, 30)
  assert.equal(rows.length, 30)
  // Fase 8 QA: the API returns newest-first; the parser normalises to
  // ascending (oldest first, newest last) — memo 24h high/low and the
  // sparkline both read the LAST row as the current day.
  assert.equal(rows[0]?.[0], 1794441600) // 2026-11-12 (oldest)
  assert.equal(rows[29]?.[0], 1796947200) // 2026-12-11 (newest)
  assert.ok(rows.every((r, i) => i === 0 || (rows[i - 1]?.[0] ?? 0) < r[0]))
  assert.ok(rows.every((r) => r.length === 6 && r.every((v) => Number.isFinite(v))))
})

test('pro topHolders: 40 holders, top-10 sums to 64.7067%', async () => {
  const h = await pro.topHolders(JUP, 40)
  assert.equal(h.holders.length, 40)
  assert.ok(h.lastUpdatedAt !== null)
  const top10 = h.holders.slice(0, 10).reduce((s, x) => s + (x.percentage ?? 0), 0)
  assert.ok(Math.abs(top10 - 64.7067) < 0.001, `top-10 sum is ${top10}`)
  assert.ok(h.holders.every((x) => x.address.length > 0))
  assert.equal(h.holders[0]?.address, 'EXJHiMkj6NRFDfhWBMKccHNwdSpCT7tdvQeRf87yHm6T')
  assert.ok(h.holders[0]?.percentage !== null && Math.abs((h.holders[0]?.percentage ?? 0) - 24.776) < 0.001)
  // Labels are mostly null, but at least one holder carries one ('Wallet 3')
  // — the parser must keep labels verbatim and never invent them.
  assert.ok(h.holders.some((x) => x.label === 'Wallet 3'))
})

test('pro holdersChart: 30 points, last count 824532', async () => {
  const pts = await pro.holdersChart(JUP)
  assert.equal(pts.length, 30)
  assert.equal(pts[pts.length - 1]?.count, 824532)
})

// NOTE: /coins/jupiter is the WRONG coin — "Jupiter Project" (Ethereum),
// not Solana JUP. This fixture pins the R-13 trap: never guess a coin id
// from a ticker; always use coingecko_coin_id from token info/data.
test('pro coin: parses market data (fixture is the R-13 trap coin)', async () => {
  const c = await pro.coin('jupiter')
  assert.equal(c.id, 'jupiter')
  assert.equal(c.name, 'Jupiter Project')
  assert.equal(c.marketCapRank, 4836)
  assert.ok(c.currentPriceUsd !== null && Math.abs(c.currentPriceUsd - 0.00014045) < 1e-9)
})

test('pro marketChart: daily downsampled prices', async () => {
  const mc = await pro.marketChart('jupiter', 30)
  assert.equal(mc.prices.length, 31)
  assert.ok(mc.prices.every(([ts, price]) => Number.isFinite(ts) && Number.isFinite(price)))
})

test('pro categories: contains solana-ecosystem', async () => {
  const cats = await pro.categories()
  assert.ok(cats.some((c) => c.id === 'solana-ecosystem'))
})

test('pro markets: peers parse with prices', async () => {
  const peers = await pro.markets('solana-ecosystem', 1, 20)
  assert.equal(peers.length, 8)
  assert.ok(peers.every((p) => p.id.length > 0 && p.symbol.length > 0))
  // Stablecoins come first by market cap — C4 filtering (Fase 2) must drop
  // them before peer comparison.
  assert.equal(peers[0]?.symbol, 'usdt')
  assert.deepEqual(
    peers.map((p) => p.symbol),
    ['usdt', 'usdc', 'sol', 'usds', 'wbtc', 'link', 'cbbtc', 'usde'],
  )
})

test('pro walletBalances: empty wallet parses (strings stay numbers)', async () => {
  const w = await pro.walletBalances(TEST_WALLET)
  assert.equal(w.walletAddress, TEST_WALLET)
  assert.equal(w.totalValueUsd, 0)
  assert.deepEqual(w.holdings, [])
})

test('parseWalletBalances: balance_raw converts with decimals (synthetic)', () => {
  const w = parseWalletBalances({
    data: {
      attributes: {
        wallet_address: TEST_WALLET,
        total_value_usd: '10',
        total_holdings: 2,
        balances: [
          { address: 'MINT1', symbol: 'FOO', balance_raw: '1500000', decimals: 6, value_usd: '1.5' },
          { address: 'MINT2', symbol: 'BAR', balance: '2.5', value_usd: '8.5' },
        ],
      },
    },
  })
  assert.equal(w.holdings[0]?.balance, 1.5)
  assert.equal(w.holdings[1]?.balance, 2.5)
  assert.equal(w.totalValueUsd, 10)
})

test('parseWalletPnl: realized/unrealized parse (synthetic, no fixture)', () => {
  const pnl = parseWalletPnl({
    data: { attributes: { realized_usd: '12.5', unrealized_usd: '-3.25' } },
  })
  assert.equal(pnl.realizedUsd, 12.5)
  assert.equal(pnl.unrealizedUsd, -3.25)
  const empty = parseWalletPnl({ data: { attributes: {} } })
  assert.equal(empty.realizedUsd, null)
  assert.equal(empty.unrealizedUsd, null)
  assert.deepEqual(empty.tokenStats, [])
})

test('parseWalletBalances: live field names price_usd + h24_price_change_percentage', () => {
  // Fixture = trimmed REAL Pro response (top-1 JUP holder, 11 Des 2026).
  // Fase 1 read `price` / `price_change_24h`, which the real API never
  // sends — those fields were silently null. Now verified live.
  const w = parseWalletBalances(fixture('pro/wallet-balances-jup-holder.json'))
  assert.equal(w.totalHoldings, 73)
  assert.equal(w.totalValueUsd, 318981884.294261)
  const jup = w.holdings.find((h) => h.address === JUP)
  assert.ok(jup)
  assert.equal(jup?.balance, 1700000000.10888)
  assert.equal(jup?.priceUsd, 0.1876361927)
  assert.equal(jup?.change24hPct, -6.5741434190215)
  assert.equal(jup?.valueUsd, 318981527.61043)
  assert.equal(jup?.symbol, 'JUP')
})

test('parseWalletPnl: total_* + token_stats parse (docs sample fixture)', () => {
  const pnl = parseWalletPnl(fixture('pro/wallet-pnl-docs-sample.json'))
  assert.ok(
    pnl.realizedUsd !== null && Math.abs(pnl.realizedUsd - 17831328.1894) < 0.001,
    String(pnl.realizedUsd),
  )
  assert.ok(
    pnl.unrealizedUsd !== null && Math.abs(pnl.unrealizedUsd - -5265158.4349) < 0.001,
    String(pnl.unrealizedUsd),
  )
  assert.equal(pnl.totalTokens, 47)
  assert.equal(pnl.tokenStats.length, 2)
  const wst = pnl.tokenStats[0]
  assert.equal(wst?.address, '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0')
  assert.equal(wst?.realizedUsd, 4301337.150173959)
  assert.equal(wst?.unrealizedUsd, null)
  assert.ok(
    wst?.averageBuyPriceUsd !== null &&
      Math.abs((wst?.averageBuyPriceUsd ?? 0) - 3948.3712) < 0.001,
    String(wst?.averageBuyPriceUsd),
  )
  assert.equal(wst?.totalBuyCount, 13)
  assert.equal(wst?.totalSellCount, 15)
})

test('parseWalletPnl: empty token_stats (live) parses to no entries', () => {
  // Fixture = verbatim REAL Pro response (top-1 JUP holder, 11 Des 2026):
  // 200 with totals 0 and token_stats: [] — no trade history.
  const pnl = parseWalletPnl(fixture('pro/wallet-pnl-empty.json'))
  assert.equal(pnl.realizedUsd, 0)
  assert.equal(pnl.unrealizedUsd, 0)
  assert.equal(pnl.totalTokens, 0)
  assert.deepEqual(pnl.tokenStats, [])
})

test('pro tokenTrades: 5 trades with kind + tx hash', async () => {
  const trades = await pro.tokenTrades(JUP)
  assert.equal(trades.length, 5)
  assert.ok(trades.every((t) => t.txHash.length > 0))
  assert.ok(trades.every((t) => t.kind === 'buy' || t.kind === 'sell' || t.kind === 'unknown'))
  assert.deepEqual(
    trades.map((t) => t.kind),
    ['sell', 'sell', 'buy', 'buy', 'buy'],
  )
  assert.equal(
    trades[0]?.txHash,
    '4bDfTB7QaFCAz7eAKmdLC9foZEFA4sGBEUa8Xco8dDzp6R1V9pqR5FehyDtekqt6DA2F2UBrwAgoEMNSqKYVHdX8',
  )
})

// --- GeckoTerminal adapter --------------------------------------------------
test('gt tokenData: price parses, topPools empty (ids only in relationships)', async () => {
  const m = await gt.tokenData(JUP)
  assert.ok(m.priceUsd !== null && Math.abs(m.priceUsd - 0.1888284554) < 1e-9)
  assert.deepEqual(m.topPools, [])
})

test('gt tokenInfo + pools + ohlcv parse', async () => {
  const info = await gt.tokenInfo(JUP)
  assert.equal(info.coinId, 'jupiter-exchange-solana')
  assert.ok(info.gtScore !== null && Math.abs(info.gtScore - 89.61) < 0.01)
  const pools = await gt.tokenPools(JUP)
  assert.equal(pools.length, 3)
  const rows = await gt.poolOhlcv(JUP_POOL, 'day', 1, 30)
  assert.ok(rows.length >= 1)
  // Fase 8 QA: GT rows are chronological too (parser sorts ascending).
  assert.ok(rows.every((r, i) => i === 0 || (rows[i - 1]?.[0] ?? 0) < r[0]))
  assert.equal(rows[rows.length - 1]?.[0], 1796947200) // newest = 2026-12-11
})

test('gt search/coin throw not_available', async () => {
  await assert.rejects(() => gt.search('JUP'), (e: unknown) => e instanceof ApiError && e.code === 'not_available')
  await assert.rejects(() => gt.coin('jupiter'), (e: unknown) => e instanceof ApiError && e.code === 'not_available')
})

// --- Demo adapter -----------------------------------------------------------
test('demo search/coin/categories parse (keyless coin-level)', async () => {
  const c = await demo.search('JUP')
  assert.equal(c[0]?.coinId, 'jupiter-exchange-solana')
  const coin = await demo.coin('jupiter')
  assert.equal(coin.id, 'jupiter')
  const cats = await demo.categories()
  assert.ok(cats.length > 0)
})

test('demo onchain throws not_available (verified live: Demo onchain 401)', async () => {
  await assert.rejects(() => demo.tokenInfo(JUP), (e: unknown) => e instanceof ApiError && e.code === 'not_available')
  await assert.rejects(() => demo.topHolders(JUP), (e: unknown) => e instanceof ApiError && e.code === 'not_available')
})

// --- Error mapping + no-key -------------------------------------------------
test('toApiError maps statuses', () => {
  assert.equal(toApiError(401).code, 'unauthorized')
  assert.equal(toApiError(403).code, 'unauthorized')
  assert.equal(toApiError(404).code, 'not_found')
  assert.equal(toApiError(429).code, 'rate_limited')
  assert.equal(toApiError(429).retryable, true)
  assert.equal(toApiError(500).code, 'upstream')
  assert.equal(toApiError(502).code, 'upstream')
})

test('pro adapter without key throws no_key', async () => {
  const noKey = createSources({}).pro
  await assert.rejects(() => noKey.tokenInfo(JUP), (e: unknown) => e instanceof ApiError && e.code === 'no_key')
})

// --- Security ---------------------------------------------------------------
test('validateInput: mint vs ticker vs invalid', () => {
  assert.deepEqual(validateInput(JUP), { kind: 'mint', value: JUP })
  assert.deepEqual(validateInput('JUP'), { kind: 'ticker', value: 'JUP' })
  assert.deepEqual(validateInput('  bonk  '), { kind: 'ticker', value: 'bonk' })
  assert.throws(() => validateInput(''), ValidationError)
  assert.throws(() => validateInput('!!!not-an-address!!!'), ValidationError)
  assert.equal(validateSolanaAddress(TEST_WALLET), TEST_WALLET)
  assert.throws(() => validateSolanaAddress('short'), ValidationError)
})

test('rate limiter: allows up to max, then blocks', () => {
  const limiter = createRateLimiter(3, 60_000)
  assert.equal(limiter.check('1.2.3.4').allowed, true)
  assert.equal(limiter.check('1.2.3.4').allowed, true)
  assert.equal(limiter.check('1.2.3.4').allowed, true)
  const blocked = limiter.check('1.2.3.4')
  assert.equal(blocked.allowed, false)
  assert.ok(blocked.retryAfterSec > 0)
  assert.equal(limiter.check('5.6.7.8').allowed, true)
})

test('cache: roundtrip + expiry', () => {
  const cache = createCache()
  cache.set('a', { x: 1 }, 60_000)
  assert.deepEqual(cache.get('a'), { x: 1 })
  cache.set('b', { x: 2 }, 0)
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('missing'), undefined)
})

test('sanitizeErrorMessage redacts secrets + header pattern', () => {
  // Deliberately fake key-like values — this test verifies redaction.
  // gitleaks:allow
  const secret = 'sk-test-secret-1234567890'
  // gitleaks:allow
  const msg = `call failed with key ${secret} and x-cg-pro-api-key: abcdefgh12345678`
  const out = sanitizeErrorMessage(msg, [secret])
  assert.ok(!out.includes(secret))
  assert.ok(!out.includes('abcdefgh12345678'))
  assert.ok(out.includes('[redacted]'))
})

// --- Run --------------------------------------------------------------------
let passed = 0
let failed = 0
for (const [name, fn] of tests) {
  try {
    await fn()
    passed++
    console.log(`ok   ${name}`)
  } catch (err) {
    failed++
    console.log(`FAIL ${name}`)
    console.error(err instanceof Error ? err.message : String(err))
  }
}
console.log(`\n${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
