/**
 * Resolver + pipeline tests (SPEC §7 Fase 2).
 *
 * Fixture mode (default, no network, no key):
 *   npm run test:resolve
 * Live mode (Demo + GeckoTerminal, no key — Pro paths stay fixture-tested):
 *   npm run test:resolve -- --live
 *
 * Fixture cases prove the mechanism deterministically, including the R-13
 * trap (/coins/jupiter is an Ethereum coin, never auto-picked), the R2 pool
 * fallback, and the ambiguous-picker case. Live cases prove the same paths
 * against the real APIs with well-known tokens.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import {
  DemoAdapter,
  GeckoTerminalAdapter,
  ProAdapter,
  createSources,
  type Fetcher,
} from '../api/_coingecko.ts'
import { resolveToken, type Resolution } from '../api/_resolve.ts'
import { clearCategoriesCache, fetchTokenBundle } from '../api/_pipeline.ts'
import { validateInput, ValidationError } from '../api/_security.ts'

const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const JUP_POOL = 'C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg'
const BONK_MINT = 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263'
const DOGE_MINT = 'DogePMoL8zXQtYbvAYNFTFST9pewYi6uHWpZvFUtnBBz'
const TRUMP_MINT = '6p6xgHyF7AeE6TZkSmFsko444wqoP15icUSqi2jfGiPN'
const RANDOM_MINT = '11111111111111111111111111111111'
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'api', 'fixtures')

function fixture(rel: string): unknown {
  return JSON.parse(readFileSync(path.join(FIXTURES, rel), 'utf-8')) as unknown
}

const PRO = 'https://pro-api.coingecko.com/api/v3'
const DEMO = 'https://api.coingecko.com/api/v3'
const GT = 'https://api.geckoterminal.com/api/v2'

const tests: Array<[string, () => void | Promise<void>]> = []
function test(name: string, fn: () => void | Promise<void>): void {
  tests.push([name, fn])
}

function resolved(r: Resolution): Extract<Resolution, { status: 'resolved' }> {
  assert.equal(r.status, 'resolved', `expected resolved, got ${JSON.stringify(r)}`)
  return r as Extract<Resolution, { status: 'resolved' }>
}

// ---------------------------------------------------------------------------
// Fixture stub fetcher (Pro adapter with a test key; no network)
// ---------------------------------------------------------------------------

function fixtureFetcher(): Fetcher {
  return async (url: string): Promise<unknown> => {
    if (url.startsWith(PRO)) {
      if (url.includes('/onchain/search/pools')) return fixture('pro/search-pools-jup.json')
      if (url.includes('/search?query=TEST')) {
        return {
          coins: [
            { id: 'test-a', name: 'Test A', symbol: 'TEST', market_cap_rank: 100 },
            { id: 'test-b', name: 'Test B', symbol: 'TEST', market_cap_rank: 200 },
          ],
        }
      }
      if (url.includes('/search?query=DOGE')) {
        return {
          coins: [
            { id: 'dogecoin', name: 'Dogecoin', symbol: 'DOGE', market_cap_rank: 13 },
            { id: 'baby-doge-coin', name: 'Baby Doge Coin', symbol: 'BABYDOGE', market_cap_rank: 434 },
          ],
        }
      }
      if (url.includes('/search?')) return fixture('pro/search-jup.json')
      if (url.includes('/coins/test-a')) {
        return {
          id: 'test-a',
          detail_platforms: { solana: { contract_address: 'TestMintAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' } },
        }
      }
      if (url.includes('/coins/test-b')) {
        return {
          id: 'test-b',
          detail_platforms: { solana: { contract_address: 'TestMintBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB' } },
        }
      }
      if (url.includes('/market_chart')) return fixture('pro/market-chart-jup.json')
      if (url.includes('/coins/jupiter-exchange-solana')) return fixture('pro/coin-jupiter-exchange-solana.json')
      if (url.includes('/coins/bonk')) return fixture('pro/coin-bonk.json')
      if (url.includes('/coins/dogecoin')) return fixture('pro/coin-dogecoin.json')
      if (url.includes('/coins/jupiter')) return fixture('pro/coin-jupiter.json')
      if (url.includes(`/tokens/${JUP}/info`)) return fixture('pro/token-info-jup.json')
      if (url.includes('token_price')) return fixture('pro/token-price-jup.json')
      if (url.includes(`/tokens/${JUP}/pools`)) return fixture('pro/pools-jup.json')
      if (url.includes('/ohlcv/day')) return fixture('pro/ohlcv-jup.json')
      if (url.includes('top_holders')) return fixture('pro/top-holders-jup.json')
      if (url.includes('holders_chart')) return fixture('pro/holders-chart-jup.json')
      if (url.includes('categories/list')) return fixture('pro/categories.json')
      if (url.includes('/coins/markets')) return fixture('pro/markets-solana-ecosystem.json')
      if (url.includes(`/tokens/${JUP}?`)) return fixture('pro/token-jup.json')
      if (url.includes(`/tokens/${RANDOM_MINT}`)) {
        const { ApiError } = await import('../api/_coingecko.ts')
        throw new ApiError('not_found', 'CoinGecko has no such resource (HTTP 404)', 404)
      }
    }
    throw new Error(`stub fetcher: no fixture for ${url}`)
  }
}

const stub = fixtureFetcher()
const fixtureSources = {
  pro: new ProAdapter('test-key', stub),
  demo: new DemoAdapter(stub),
  geckoterminal: new GeckoTerminalAdapter(stub),
  hasProKey: true,
}

// --- Fixture: resolution ----------------------------------------------------
test('fixture: JUP resolves to jupiter-exchange-solana (R1)', async () => {
  const r = await resolveToken('JUP', fixtureSources)
  const ok = resolved(r)
  assert.equal(ok.mint, JUP)
  assert.equal(ok.coinId, 'jupiter-exchange-solana')
  assert.equal(ok.via, 'search')
})

test('fixture: R-13 guard — coin id "jupiter" (Ethereum) is never picked', async () => {
  // /search JUP returns "jupiter" (Jupiter Project, rank 4837) as an exact
  // symbol match, but it has no Solana contract — resolution must skip it.
  const r = await resolveToken('JUP', fixtureSources)
  const ok = resolved(r)
  assert.notEqual(ok.coinId, 'jupiter')
  assert.equal(ok.mint, JUP)
})

test('fixture: lowercase "jupiter" resolves via exact name match', async () => {
  const r = await resolveToken('jupiter', fixtureSources)
  const ok = resolved(r)
  assert.equal(ok.mint, JUP)
  assert.equal(ok.coinId, 'jupiter-exchange-solana')
})

test('fixture: mint address resolves directly (R3)', async () => {
  const r = await resolveToken(JUP, fixtureSources)
  const ok = resolved(r)
  assert.equal(ok.via, 'mint')
  assert.equal(ok.coinId, 'jupiter-exchange-solana')
  assert.equal(ok.name, 'Jupiter')
})

test('fixture: random mint -> not_found (R3 404)', async () => {
  const r = await resolveToken(RANDOM_MINT, fixtureSources)
  assert.equal(r.status, 'not_found')
})

test('fixture: R2 pool fallback resolves when R1 has no Solana candidate', async () => {
  // Search returns only "jupiter" (Ethereum, no Solana contract), so R1
  // yields nothing; R2 inspects pools base AND quote until an exact-symbol
  // match is found — the JUP/SOL pool's base token is JUP.
  const r2Sources = {
    ...fixtureSources,
    pro: new ProAdapter(
      'test-key',
      async (url: string): Promise<unknown> => {
        if (url.includes('/search?')) {
          return { coins: [{ id: 'jupiter', name: 'Jupiter Project', symbol: 'JUP', market_cap_rank: 4837 }] }
        }
        return stub(url)
      },
    ),
  }
  const r2 = await resolveToken('JUP', r2Sources)
  const ok = resolved(r2)
  assert.equal(ok.via, 'pools')
  assert.equal(ok.mint, JUP)
})

test('fixture: ambiguous ticker -> picker, never auto-pick', async () => {
  const r = await resolveToken('TEST', fixtureSources)
  assert.equal(r.status, 'ambiguous')
  if (r.status === 'ambiguous') {
    assert.equal(r.candidates.length, 2)
    assert.ok(r.candidates.every((c) => c.symbol === 'TEST'))
    assert.notEqual(r.candidates[0].mint, r.candidates[1].mint)
  }
})

test('fixture: invalid input throws ValidationError', () => {
  assert.throws(() => validateInput('!!!'), ValidationError)
  assert.throws(() => validateInput(''), ValidationError)
})

// --- Fixture: pipeline -------------------------------------------------------
test('fixture: fetchTokenBundle(JUP) — all sections ok, peers filtered', async () => {
  clearCategoriesCache()
  const r = resolved(await resolveToken('JUP', fixtureSources))
  const b = await fetchTokenBundle(r, fixtureSources)
  assert.equal(b.identity?.name, 'Jupiter')
  assert.equal(b.identity?.coinId, 'jupiter-exchange-solana')
  assert.ok(b.market !== null && b.market.priceUsd !== null && b.market.priceUsd > 0)
  assert.equal(b.pools.length, 3)
  assert.equal(b.pools[0]?.address, JUP_POOL)
  assert.ok(b.ohlcv.length > 0)
  assert.equal(b.topHolders?.holders.length, 40)
  const top10 = b.topHolders?.holders.slice(0, 10).reduce((s, h) => s + (h.percentage ?? 0), 0) ?? 0
  assert.ok(Math.abs(top10 - 64.7067) < 0.01, `top-10 sum ${top10}`)
  assert.equal(b.coin?.marketCapRank, 82)
  assert.ok(b.marketChart !== null && b.marketChart.prices.length > 0)
  // Peers: stablecoins (usdt/usdc/usds/usde) filtered out; JUP itself absent.
  assert.ok(b.peers.length >= 1)
  assert.ok(b.peers.every((p) => !['USDT', 'USDC', 'USDS', 'USDE'].includes(p.symbol.toUpperCase())))
  assert.ok(b.peers.every((p) => p.id !== 'jupiter-exchange-solana'))
  // First category of the coin that exists in C3 (SPEC §2.6): JUP's first
  // category is "Decentralized Exchange (DEX)", not "Solana Ecosystem".
  assert.equal(b.peerCategory, 'decentralized-exchange')
  assert.ok(b.sources.length >= 6, `sources: ${b.sources.length}`)
  for (const s of ['identity', 'market', 'pools', 'ohlcv', 'holders', 'coin', 'peers']) {
    assert.equal(b.sections[s]?.state, 'ok', `section ${s}: ${JSON.stringify(b.sections[s])}`)
  }
})

test('fixture: bundle for unlisted token — coin/peers unavailable, onchain ok', async () => {
  clearCategoriesCache()
  // A resolved token with no coinId (e.g. via pools) still gets a bundle:
  // onchain sections ok, coin-level sections unavailable with a reason.
  const r = {
    status: 'resolved' as const,
    mint: JUP,
    coinId: null,
    name: 'Jupiter',
    symbol: 'JUP',
    via: 'mint' as const,
  }
  const b = await fetchTokenBundle(r, fixtureSources)
  assert.equal(b.identity?.name, 'Jupiter')
  assert.equal(b.coin, null)
  assert.equal(b.sections.coin?.state, 'unavailable')
  assert.equal(b.sections.peers?.state, 'unavailable')
  assert.equal(b.sections.identity?.state, 'ok')
})

// ---------------------------------------------------------------------------
// Live mode (Demo + GeckoTerminal, no key)
// ---------------------------------------------------------------------------

const LIVE = process.argv.includes('--live')

if (LIVE) {
  const liveSources = createSources()
  assert.equal(liveSources.hasProKey, false, 'live mode expects no Pro key in env')

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

  test('live: JUP resolves (R1, R-13 guard)', async () => {
    const r = await resolveToken('JUP', liveSources)
    const ok = resolved(r)
    assert.equal(ok.mint, JUP)
    assert.equal(ok.coinId, 'jupiter-exchange-solana')
  })

  test('live: BONK resolves to the Solana Bonk', async () => {
    await sleep(2000)
    const r = await resolveToken('BONK', liveSources)
    const ok = resolved(r)
    assert.equal(ok.mint, BONK_MINT)
    assert.equal(ok.coinId, 'bonk')
  })

  test('live: DOGE resolves via R1 to the Solana DOGE coin', async () => {
    await sleep(2000)
    const r = await resolveToken('DOGE', liveSources)
    // Live data (11 Des): /search DOGE returns "department-of-government-
    // efficiency" (symbol DOGE) with a Solana contract — the only verified
    // Solana candidate, so it resolves via R1. Dogecoin itself has no
    // Solana contract and can never be the answer for a Solana-only product.
    // The R2 pool fallback is proven by the fixture test instead.
    const ok = resolved(r)
    assert.equal(ok.via, 'search')
    assert.equal(ok.symbol, 'DOGE')
    assert.ok(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(ok.mint), `mint: ${ok.mint}`)
    assert.ok(ok.coinId !== null && ok.coinId.length > 0)
  })

  test('live: DOG -> ambiguous picker (two Solana DOG coins)', async () => {
    await sleep(2000)
    const r = await resolveToken('DOG', liveSources)
    // Live data: both "Dog (Bitcoin)" (dog-go-to-the-moon-rune) and "Own
    // The Doge" (the-doge-nft) report a Solana contract in
    // detail_platforms — so the picker must appear, never an auto-pick.
    assert.equal(r.status, 'ambiguous')
    if (r.status === 'ambiguous') {
      assert.equal(r.candidates.length, 2)
      assert.ok(r.candidates.every((c) => c.symbol === 'DOG'))
      assert.notEqual(r.candidates[0].mint, r.candidates[1].mint)
    }
  })

  test('live: random mint -> not_found', async () => {
    await sleep(2000)
    const r = await resolveToken(RANDOM_MINT, liveSources)
    assert.equal(r.status, 'not_found')
  })

  test('live: TRUMP resolves to official-trump', async () => {
    await sleep(2000)
    const r = await resolveToken('TRUMP', liveSources)
    const ok = resolved(r)
    assert.equal(ok.mint, TRUMP_MINT)
    assert.equal(ok.coinId, 'official-trump')
  })

  test('live: fetchTokenBundle(JUP) — onchain ok, holders unavailable w/o key', async () => {
    await sleep(2000)
    clearCategoriesCache()
    const r = resolved(await resolveToken('JUP', liveSources))
    const b = await fetchTokenBundle(r, liveSources)
    assert.equal(b.identity?.name, 'Jupiter')
    assert.ok(b.market !== null && (b.market.priceUsd ?? 0) > 0)
    assert.ok(b.pools.length >= 1)
    assert.equal(b.pools[0]?.address, JUP_POOL)
    assert.ok(b.ohlcv.length > 0)
    assert.equal(b.sections.holders?.state, 'unavailable')
    assert.equal(b.coin?.marketCapRank, 82)
    assert.ok(b.peers.length >= 1)
    assert.ok(b.peers.every((p) => !['USDT', 'USDC', 'USDS', 'USDE'].includes(p.symbol.toUpperCase())))
    assert.ok(b.sources.length >= 6)
  })

  test('live: fetchTokenBundle(DOGE mint) — long-tail split: onchain ok, coin unavailable', async () => {
    await sleep(2000)
    clearCategoriesCache()
    const r = resolved(await resolveToken(DOGE_MINT, liveSources))
    assert.equal(r.via, 'mint')
    const b = await fetchTokenBundle(r, liveSources)
    assert.equal(b.identity?.name, 'DOGE')
    assert.equal(b.coin, null)
    assert.equal(b.sections.coin?.state, 'unavailable')
    assert.equal(b.sections.peers?.state, 'unavailable')
    assert.equal(b.sections.identity?.state, 'ok')
    assert.equal(b.sections.market?.state, 'ok')
  })
}

// --- Runner ------------------------------------------------------------------
let passed = 0
for (const [name, fn] of tests) {
  try {
    await fn()
    passed++
    console.log(`PASS ${name}`)
  } catch (err) {
    console.error(`FAIL ${name}`)
    console.error(err instanceof Error ? err.message : err)
  }
}
console.log(`\n${passed}/${tests.length} passed${LIVE ? ' (live)' : ' (fixtures)'}`)
if (passed !== tests.length) process.exit(1)
