/**
 * Fase 3 verification: risk engine + Sell Watch + memo renderer.
 *
 * Usage:
 *   npm run test:phase3            # fixture mode (deterministic, offline)
 *   npm run test:phase3 -- --live  # + live mode (Demo/GeckoTerminal, no key)
 *
 * Fixture mode runs against the REAL Fase 1/2 surface: the bundle is built
 * by the real pipeline (`resolveToken` + `fetchTokenBundle`) over a stub
 * fetcher that serves the recorded Pro responses in `api/fixtures/` — no
 * hand-made bundle, no mock adapters. Live mode adds checks with real
 * network calls (Demo/GeckoTerminal, no key).
 *
 * NOTE (11 Des 2026, pemulihan Fase 3): an earlier draft of this file was
 * written against an imagined adapter API (`fetchBundle`, `adapters.ts`,
 * fixtures in `tests/fixtures/adapters`) that never existed in this repo,
 * and its check expectations were never verified against real data. This
 * file was rewritten from scratch against the real API. Two expectations
 * from the draft were WRONG for real JUP data and are corrected here, with
 * the reason recorded:
 *   - "2% decrease of top-1 is kecil": false for real JUP. Top-1 holds
 *     ~$321M while the top pool reserve is ~$1.31M, so a 2% sale is ~500%
 *     of the reserve and therefore BESAR by the SPEC reserve rule. The
 *     "kecil" case is now tested with a deep-reserve bundle variant, and
 *     the real-reserve behaviour is asserted as its own check.
 *   - "top10-concentration is red above 70%": real top-10 is 64.71%, which
 *     is YELLOW (50-70% band). The red branch is tested with a synthetic
 *     bundle whose top-10 is 75%.
 *
 * Exit code 0 = all checks pass; 1 = any check fails.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ProAdapter,
  DemoAdapter,
  GeckoTerminalAdapter,
  type Fetcher,
  type SourceSet,
} from '../api/_coingecko.ts'
import { resolveToken } from '../api/_resolve.ts'
import { fetchTokenBundle, type TokenBundle } from '../api/_pipeline.ts'
import { buildSnapshot, validateSnapshot, type HolderSnapshot } from '../api/_snapshot.ts'
import {
  diffSellWatch,
  matchSellTrade,
  SELL_BIG_RESERVE_PCT,
  SELL_COORDINATED_WALLETS,
  SELL_TOTAL_TOP10_PCT,
} from '../api/_sellwatch.ts'
import { computeFlags } from '../api/_flags.ts'
import { renderMemo } from '../api/_memo.ts'
import { handleDd, clearDdCache } from '../api/dd.ts'
import type { Trade } from '../api/_types.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LIVE = process.argv.includes('--live')
const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const JUP_POOL = 'C8Gr6AUuq9hEdSYJzoEpNcdjpojPZwqG5MtQbeouNNwg'

let passed = 0
let failed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed += 1
    console.log(`  PASS ${name}`)
  } else {
    failed += 1
    failures.push(name)
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

// ---------------------------------------------------------------------------
// Stub fetcher (same URL -> fixture map as scripts/test-adapters.ts), with
// one correction: /coins/jupiter-exchange-solana must serve the Solana coin
// fixture, NOT the "Jupiter Project" (Ethereum) coin fixture.
// ---------------------------------------------------------------------------
const FIXTURES = join(__dirname, '..', 'api', 'fixtures')

function fixture(rel: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, rel), 'utf-8')) as unknown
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
      if (url.includes(`/tokens/${MINT}/info`)) return fixture('pro/token-info-jup.json')
      if (url.includes('token_price')) return fixture('pro/token-price-jup.json')
      if (url.includes(`/tokens/${MINT}/pools`)) return fixture('pro/pools-jup.json')
      if (url.includes('/ohlcv/day')) return fixture('pro/ohlcv-jup.json')
      if (url.includes('top_holders')) return fixture('pro/top-holders-jup.json')
      if (url.includes('holders_chart')) return fixture('pro/holders-chart-jup.json')
      if (url.includes('/market_chart')) return fixture('pro/market-chart-jup.json')
      if (url.includes('/coins/jupiter-exchange-solana'))
        return fixture('pro/coin-jupiter-exchange-solana.json')
      if (url.includes('/coins/jupiter')) return fixture('pro/coin-jupiter.json')
      if (url.includes('categories/list')) return fixture('pro/categories.json')
      if (url.includes('/coins/markets')) return fixture('pro/markets-solana-ecosystem.json')
      if (url.includes('/wallets/')) return fixture('pro/wallet-balances-empty.json')
      if (url.includes('/trades')) return fixture('pro/trades-jup.json')
      if (url.includes(`/tokens/${MINT}?`)) return fixture('pro/token-jup.json')
    }
    if (url.startsWith(GT)) {
      if (url.includes(`/tokens/${MINT}/info`)) return fixture('geckoterminal/token-info-jup.json')
      if (url.includes(`/tokens/${MINT}/pools`)) return fixture('geckoterminal/pools-jup.json')
      if (url.includes('/ohlcv/day')) return fixture('geckoterminal/ohlcv-jup.json')
      if (url.includes(`/tokens/${MINT}`)) return fixture('geckoterminal/token-jup.json')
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

function fixtureSources(): SourceSet {
  const stub = stubFetcher()
  return {
    pro: new ProAdapter('test-key', stub),
    demo: new DemoAdapter(stub),
    geckoterminal: new GeckoTerminalAdapter(stub),
    hasProKey: true,
  }
}

/** Scale every amount in a snapshot by a factor (simulates a past snapshot). */
function scaledPrev(snapshot: HolderSnapshot, factor: number): HolderSnapshot {
  return {
    ...snapshot,
    fetchedAt: '2026-12-11T14:00:00.000Z',
    holders: snapshot.holders.map((h) => ({
      ...h,
      amount: h.amount * factor,
      percentage: h.percentage !== null ? h.percentage * factor : null,
      valueUsd: h.valueUsd !== null ? h.valueUsd * factor : null,
    })),
  }
}

/** Scale ONE holder (by index) in a snapshot; the rest stay identical. */
function oneDownPrev(snapshot: HolderSnapshot, index: number, factor: number): HolderSnapshot {
  return {
    ...snapshot,
    fetchedAt: '2026-12-11T14:00:00.000Z',
    holders: snapshot.holders.map((h, i) =>
      i === index
        ? {
            ...h,
            amount: h.amount * factor,
            percentage: h.percentage !== null ? h.percentage * factor : null,
            valueUsd: h.valueUsd !== null ? h.valueUsd * factor : null,
          }
        : h,
    ),
  }
}

function tradeFixture(overrides: Partial<Trade>): Trade {
  return {
    poolAddress: JUP_POOL,
    dex: 'raydium',
    blockNumber: 480000000,
    blockTimestamp: '2026-12-11T14:20:00.000Z',
    txHash: 'txhash1',
    txFromAddress: '',
    kind: 'sell',
    fromTokenAddress: MINT,
    toTokenAddress: 'So11111111111111111111111111111111111111112',
    fromTokenAmount: 100,
    toTokenAmount: null,
    priceFromUsd: null,
    volumeUsd: null,
    ...overrides,
  }
}

async function main() {
  const sources = fixtureSources()

  // --- Build the REAL fixture bundle through the real pipeline -------------
  const resolved = await resolveToken(MINT, sources)
  check('fixture resolution resolves the JUP mint', resolved.status === 'resolved')
  if (resolved.status !== 'resolved') {
    console.log(`\n${passed} passed, ${failed} failed — ${failures.join(', ')}`)
    process.exit(1)
  }
  const bundle = await fetchTokenBundle(resolved, sources)
  check('fixture bundle has identity', bundle.identity !== null)
  check('fixture bundle top-10 is 64.71%', bundle.identity?.holdersDistribution.top10 !== null && Math.abs((bundle.identity?.holdersDistribution.top10 ?? 0) - 64.71) < 0.01, `top10=${bundle.identity?.holdersDistribution.top10}`)
  check('fixture bundle has a top pool', bundle.pools.length > 0)
  check('fixture bundle has top holders', bundle.topHolders !== null && bundle.topHolders.holders.length >= 10)

  const snapshot = buildSnapshot(bundle)
  if (!snapshot) {
    console.log('  FAIL fixture snapshot could not be built')
    process.exit(1)
  }
  const top1 = snapshot.holders[0]
  const top1Amount = top1.amount
  const reserveUsd = bundle.pools[0]?.reserveUsd ?? 0

  console.log(`\nFixture: JUP top-10[0] amount=${top1Amount.toLocaleString('id-ID')} reserve=${reserveUsd.toLocaleString('id-ID')} USD`)

  // --- Snapshot -------------------------------------------------------------
  console.log('\n[1] snapshot build/validate')
  check('buildSnapshot returns 10 holders', snapshot.holders.length === 10)
  check('buildSnapshot mint matches', snapshot.mint === MINT)
  check('validateSnapshot accepts a good snapshot', validateSnapshot(snapshot, MINT) !== null)
  check('validateSnapshot rejects wrong mint', validateSnapshot(snapshot, 'So11111111111111111111111111111111111111112') === null)
  check('validateSnapshot rejects garbage', validateSnapshot({ mint: MINT, holders: 'nope' }, MINT) === null)
  check('validateSnapshot rejects bad address', validateSnapshot({ ...snapshot, holders: [{ ...snapshot.holders[0], address: 'not-base58!!' }] }, MINT) === null)
  check('validateSnapshot rejects negative amount', validateSnapshot({ ...snapshot, holders: [{ ...snapshot.holders[0], amount: -5 }] }, MINT) === null)

  // --- Sell Watch: no previous ----------------------------------------------
  console.log('\n[2] Sell Watch — no previous snapshot')
  const noPrev = diffSellWatch(null, bundle, [])
  check('status is no_previous', noPrev.status === 'no_previous')
  check('no events without a previous snapshot', noPrev.events.length === 0)
  check('snapshot is returned for the client to store', noPrev.snapshot !== null)

  // --- Sell Watch: no change -------------------------------------------------
  console.log('\n[3] Sell Watch — identical snapshot')
  const samePrev = { ...snapshot, fetchedAt: '2026-12-11T14:00:00.000Z' }
  const noChange = diffSellWatch(samePrev, bundle, [])
  check('status is no_change', noChange.status === 'no_change')
  check('no events on identical balances', noChange.events.length === 0)

  // --- Sell Watch: small sale, deep pool ------------------------------------
  console.log('\n[4] Sell Watch — small sale (2% of one wallet, deep pool)')
  const deepBundle: TokenBundle = {
    ...bundle,
    pools: bundle.pools.map((p) => ({ ...p, reserveUsd: 1_000_000_000 })),
  }
  const oneDown = oneDownPrev(snapshot, 0, 1 / 0.98)
  const small = diffSellWatch(oneDown, deepBundle, [])
  const smallEvent = small.events.find((e) => e.address === top1.address)
  check('one event for the one decreased wallet', small.events.length === 1, `events=${small.events.length}`)
  check('2% decrease is size kecil when the pool is deep', smallEvent?.size === 'kecil')
  check('label is indikasi penjualan without a trade', smallEvent?.sellLabel === 'indikasi penjualan')
  check('not coordinated for a single-wallet window', small.coordinated === false)

  // --- Sell Watch: same 2% sale, REAL reserve (JUP) --------------------------
  console.log('\n[4b] Sell Watch — same 2% sale against the real reserve')
  const realSmall = diffSellWatch(oneDown, bundle, [])
  const realSmallEvent = realSmall.events.find((e) => e.address === top1.address)
  check(
    '2% decrease of top-1 is BESAR on real JUP data (reserve rule dominates)',
    realSmallEvent?.size === 'besar',
    `decreasePctOfReserve=${realSmallEvent?.decreasePctOfReserve?.toFixed(2)}% (threshold ${SELL_BIG_RESERVE_PCT}%)`,
  )

  // --- Sell Watch: reserve rule ----------------------------------------------
  console.log('\n[5] Sell Watch — 2% drop is BIG when the reserve is small')
  const smallPrev = scaledPrev(snapshot, 1 / 0.98)
  const tinyReserveBundle: TokenBundle = {
    ...bundle,
    pools: bundle.pools.map((p) => ({ ...p, reserveUsd: 1_000 })),
  }
  const reserveRule = diffSellWatch(smallPrev, tinyReserveBundle, [])
  const reserveEvent = reserveRule.events.find((e) => e.address === top1.address)
  check(
    '2% decrease is size besar when reserve is tiny',
    reserveEvent?.size === 'besar',
    `decreasePctOfReserve=${reserveEvent?.decreasePctOfReserve?.toFixed(2)}% (threshold ${SELL_BIG_RESERVE_PCT}%)`,
  )

  // --- Sell Watch: big sale (30% of wallet) ----------------------------------
  console.log('\n[6] Sell Watch — big sale (30% of a wallet)')
  const bigPrev = scaledPrev(snapshot, 1 / 0.7)
  const big = diffSellWatch(bigPrev, bundle, [])
  const bigEvent = big.events.find((e) => e.address === top1.address)
  check('30% decrease is size besar', bigEvent?.size === 'besar')
  check('decreasePctOfWallet ≈ 30%', Math.abs((bigEvent?.decreasePctOfWallet ?? 0) - 30) < 0.01)
  check('coordinated when ≥3 wallets sell', big.coordinated === true, `sellingWallets=${big.sellingWallets} (threshold ${SELL_COORDINATED_WALLETS})`)
  check('totalBig when total ≥10% of top-10', big.totalBig === true, `totalPctOfTop10=${big.totalDecreasePctOfTop10?.toFixed(2)}% (threshold ${SELL_TOTAL_TOP10_PCT}%)`)

  // --- Sell Watch: wallet left top-40 ----------------------------------------
  console.log('\n[7] Sell Watch — wallet left top-40')
  const leftPrev: HolderSnapshot = {
    ...snapshot,
    fetchedAt: '2026-12-11T14:00:00.000Z',
    holders: [
      ...snapshot.holders,
      {
        address: 'LeftTop40Wallet1111111111111111111111111111',
        label: null,
        amount: 50_000,
        percentage: 0.001,
        valueUsd: 9_500,
      },
    ],
  }
  const left = diffSellWatch(leftPrev, bundle, [])
  const leftEvent = left.events.find((e) => e.address === 'LeftTop40Wallet1111111111111111111111111111')
  check('left wallet produces an event', leftEvent !== undefined)
  check('left wallet decrease = full previous balance', leftEvent?.decrease === 50_000)
  check('leftTop40 flag is set', leftEvent?.leftTop40 === true)
  check('left wallet event carries a note', leftEvent?.note !== null)

  // --- Trade matching ---------------------------------------------------------
  console.log('\n[8] Trade matching')
  const decrease = top1Amount * 0.3
  const matchingTrade = tradeFixture({
    txFromAddress: top1.address,
    fromTokenAmount: decrease,
    txHash: 'matchtxhash11111111111111111111111111111111111111111111111111',
  })
  const matched = matchSellTrade(top1.address, decrease, [matchingTrade], MINT, '2026-12-11T14:00:00.000Z', '2026-12-11T14:36:00.000Z')
  check('exact-amount sell trade confirms the event', matched === matchingTrade.txHash)
  const withinTolerance = matchSellTrade(
    top1.address,
    decrease,
    [tradeFixture({ txFromAddress: top1.address, fromTokenAmount: decrease * 1.09, txHash: 'tolhash' })],
    MINT,
    '2026-12-11T14:00:00.000Z',
    '2026-12-11T14:36:00.000Z',
  )
  check('trade within 10% confirms', withinTolerance === 'tolhash')
  const outsideTolerance = matchSellTrade(
    top1.address,
    decrease,
    [tradeFixture({ txFromAddress: top1.address, fromTokenAmount: decrease * 1.5, txHash: 'farhash' })],
    MINT,
    '2026-12-11T14:00:00.000Z',
    '2026-12-11T14:36:00.000Z',
  )
  check('trade 50% off does not confirm', outsideTolerance === null)
  const wrongWindow = matchSellTrade(
    top1.address,
    decrease,
    [tradeFixture({ txFromAddress: top1.address, fromTokenAmount: decrease, blockTimestamp: '2026-12-11T13:00:00.000Z', txHash: 'oldhash' })],
    MINT,
    '2026-12-11T14:00:00.000Z',
    '2026-12-11T14:36:00.000Z',
  )
  check('trade outside the window does not confirm', wrongWindow === null)
  const wrongKind = matchSellTrade(
    top1.address,
    decrease,
    [tradeFixture({ txFromAddress: top1.address, fromTokenAmount: decrease, kind: 'buy', txHash: 'buyhash' })],
    MINT,
    '2026-12-11T14:00:00.000Z',
    '2026-12-11T14:36:00.000Z',
  )
  check('buy trade does not confirm a sell', wrongKind === null)

  // --- Trade matching through diffSellWatch (label upgrade) -------------------
  console.log('\n[9] Sell Watch — label upgrade via trade')
  // The trade must match the ACTUAL decrease diffSellWatch computes for
  // top-1 (prev = amount/0.7, so decrease = amount x (1/0.7 - 1)), not the
  // 30% figure used as the matchSellTrade unit-test input above.
  const bigTop1Decrease = big.events.find((e) => e.address === top1.address)?.decrease ?? 0
  const bigMatchingTrade = tradeFixture({
    txFromAddress: top1.address,
    fromTokenAmount: bigTop1Decrease,
    txHash: 'matchtxhash11111111111111111111111111111111111111111111111111',
  })
  const bigWithTrade = diffSellWatch(bigPrev, bundle, [bigMatchingTrade])
  const confirmed = bigWithTrade.events.find((e) => e.address === top1.address)
  check('label upgrades to terkonfirmasi via trade', confirmed?.sellLabel === 'terkonfirmasi via trade')
  check('confirming tx URL is set', confirmed?.confirmingTxUrl !== null && confirmed?.confirmingTxUrl?.includes('solscan.io/tx/') === true)

  // --- Flags ------------------------------------------------------------------
  console.log('\n[10] Risk flags (fixture bundle)')
  const flags = computeFlags(bundle, big)
  const byId = new Map(flags.map((f) => [f.id, f]))
  check('top10-concentration flag exists', byId.has('top10-concentration'))
  check('top10-concentration is yellow at 64.71%', byId.get('top10-concentration')?.status === 'yellow', `observed=${byId.get('top10-concentration')?.observed}`)
  const redTop10Bundle: TokenBundle = {
    ...bundle,
    identity: bundle.identity
      ? {
          ...bundle.identity,
          holdersDistribution: { ...bundle.identity.holdersDistribution, top10: 75 },
        }
      : null,
  }
  const redTop10Flags = computeFlags(redTop10Bundle, null)
  check(
    'top10-concentration is red above 70% (synthetic bundle)',
    redTop10Flags.find((f) => f.id === 'top10-concentration')?.status === 'red',
  )
  check('sell-big flag fires on big events', byId.has('sell-big'))
  check('sell-coordinated flag fires', byId.has('sell-coordinated'))
  check('sell-total flag fires', byId.has('sell-total'))
  check('every flag has a source id', flags.every((f) => f.sourceIds.length > 0))
  check('no flag claims holder count is green', flags.every((f) => !(f.id === 'holders' && f.status === 'green')))

  // Flags with unknown data: nulls become 'unknown', never 0.
  const nullBundle: TokenBundle = {
    ...bundle,
    identity: bundle.identity
      ? {
          ...bundle.identity,
          gtScore: null,
          holdersDistribution: { top10: null, from11To20: null, from21To40: null, rest: null },
          mintAuthority: null,
          freezeAuthority: null,
          isHoneypot: null,
          developerHoldingPercentage: null,
          launchpadCompleted: null,
          gtVerified: null,
        }
      : null,
    pools: [],
  }
  const nullFlags = computeFlags(nullBundle, null)
  const nullById = new Map(nullFlags.map((f) => [f.id, f]))
  check('null GT Score → unknown', nullById.get('gt-score')?.status === 'unknown')
  check('null top-10 → unknown', nullById.get('top10-concentration')?.status === 'unknown')
  check('null mint authority → unknown', nullById.get('mint-authority')?.status === 'unknown')
  check('no pools → liquidity unknown', nullById.get('low-liquidity')?.status === 'unknown')

  // --- Memo rendering ----------------------------------------------------------
  console.log('\n[11] Memo rendering (fixture bundle)')
  const memo = renderMemo(bundle, flags, big)
  check('memo has 8 sections', memo.sections.length === 8)
  check('summary mentions red flag count', memo.summary.includes(`${flags.filter((f) => f.status === 'red').length} bendera merah`))
  check('summary mentions Sell Watch', memo.summary.includes('Sell Watch'))
  check('memo carries the fresh snapshot', memo.snapshot !== null)
  check('memo sources are listed', memo.sources.length > 0)
  check('memo facts have source ids', Object.values(memo.facts).every((f) => f.sourceIds.length > 0))
  check('sellWatch block is present', memo.sellWatch !== null && memo.sellWatch.events.length > 0)

  // Memo with a failed section: still issued, section marked unavailable.
  const noHoldersBundle: TokenBundle = {
    ...bundle,
    topHolders: null,
    sections: { ...bundle.sections, holders: { state: 'unavailable', reason: 'No top holders returned.' } },
  }
  const memoNoHolders = renderMemo(noHoldersBundle, computeFlags(noHoldersBundle, null), diffSellWatch(samePrev, noHoldersBundle, []))
  const holdersSection = memoNoHolders.sections.find((s) => s.title === 'Konsentrasi Holder')
  check('memo still issues when holders fail', holdersSection?.status === 'unavailable')
  check('Sell Watch is unavailable when holders fail', memoNoHolders.sellWatch?.status === 'unavailable')
  check('memo flags still render without holders', memoNoHolders.flags.length > 0)

  // --- handleDd end-to-end (fixture sources) ---------------------------------
  console.log('\n[12] handleDd end-to-end (fixture sources)')
  const ddOk = await handleDd({ query: MINT }, fixtureSources(), undefined, null)
  check('handleDd returns ok for a mint', ddOk.ok === true)
  if (ddOk.ok) {
    check('memo token mint matches', ddOk.memo.token.mint === MINT)
    check('memo has sections', ddOk.memo.sections.length === 8)
    // Fase 8 QA (regression): 24h high/low must come from the NEWEST
    // candle (fixture 2026-12-11: high $0,195442 / low $0,187453), not
    // the oldest (2026-11-12: $0,268628 / $0,251736). The API returns
    // rows newest-first; the parser now sorts them chronological.
    const high24 = ddOk.memo.derived.find((d) => d.label === 'Harga tertinggi 24 jam')
    const low24 = ddOk.memo.derived.find((d) => d.label === 'Harga terendah 24 jam')
    check('24h high is the newest candle high', high24?.value === '$0,195442')
    check('24h low is the newest candle low', low24?.value === '$0,187453')
  }
  const ddBad = await handleDd({ query: 'definitely-not-a-token-xyz' }, fixtureSources(), undefined, null)
  check('handleDd returns not_found for garbage', ddBad.ok === false)
  // Fase 8 QA: invalid input is a client error (invalid_input → HTTP 400),
  // not a server failure.
  const ddInvalid = await handleDd({ query: '!!!' }, fixtureSources(), undefined, null)
  check(
    'handleDd returns invalid_input for bad format',
    ddInvalid.ok === false && ddInvalid.error === 'invalid_input',
  )

  // --- Live mode ---------------------------------------------------------------
  if (LIVE) {
    console.log('\n[13] Live mode (Demo/GeckoTerminal, no key)')
    clearDdCache()
    const live = await handleDd({ query: 'JUP' })
    check('live handleDd returns ok for JUP', live.ok === true)
    if (live.ok) {
      console.log(`  live price: ${live.memo.facts['F1-price']?.value ?? 'n/a'} | holders: ${live.memo.facts['F4-holders']?.value ?? 'n/a'} | sellWatch: ${live.memo.sellWatch?.status ?? 'n/a'}`)
      check('live memo has a summary', live.memo.summary.length > 50)
    }
  }

  console.log(`\n${passed} passed, ${failed} failed${failures.length > 0 ? ` — ${failures.join(', ')}` : ''}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('test-phase3 crashed:', err)
  process.exit(1)
})
