/**
 * Phase 10 verification: autonomous mode / Watchlist (SPEC §2.5.2).
 *
 * Usage:
 *   npm run test:phase10            # fixture mode (deterministic, offline)
 *   npm run test:phase10 -- --live  # + live mode (Demo/GeckoTerminal, no
 *                                   # key; Pro checks are skipped when the
 *                                   # key is not in env — it lives in the
 *                                   # Secure Vault, see SPEC §8.1)
 *
 * What is verified:
 *   [1] Watchlist add/remove — validation, dedupe, cap of 10.
 *   [2] deriveAlerts — Sell Watch events in a real fixture memo raise
 *       one 'sell' alert (red when coordinated/total-big).
 *   [3] deriveAlerts — no change raises NO alert (no false alerts):
 *       'no_change' memo, and a first check without a baseline.
 *   [4] deriveAlerts — price ≥5%, reserve ≥10%, red-flags increase
 *       raise alerts; below-threshold moves do not.
 *   [5] Corrupt localStorage data → empty defaults, never a throw;
 *       save/load roundtrip.
 *   [6] handleDd lightweight — analysis stays null, memo otherwise
 *       complete; cache keeps lightweight and full memos apart.
 *   [7] WatchlistPanel SSR — empty state, list, alert history, and the
 *       honest note that the demo watchlist is checked hourly by a
 *       GitHub Action (Scheduled server alerts).
 *   [8] Live mode — lightweight handleDd for JUP returns a memo with a
 *       real price in memo.watch; no false alerts keyless.
 *
 * Exit code 0 = all checks pass; 1 = any check fails.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  DemoAdapter,
  GeckoTerminalAdapter,
  ProAdapter,
  type Fetcher,
  type SourceSet,
} from '../api/_coingecko.ts'
import { handleDd, clearDdCache } from '../api/dd.ts'
import type { HolderSnapshot } from '../api/_snapshot.ts'
import type { MemoDocument } from '../api/_memo.ts'
import {
  addWatchedToken,
  appendAlerts,
  buildCheckRecord,
  clearAlerts,
  deriveAlerts,
  loadAlerts,
  loadCheckRecords,
  loadWatchlist,
  removeWatchedToken,
  saveCheckRecord,
  saveWatchlist,
  WATCH_ALERTS_KEY,
  WATCH_CHECKS_KEY,
  WATCHLIST_KEY,
  type WatchAlert,
  type WatchCheckRecord,
  type WatchedToken,
} from '../src/lib/watchlist.ts'
import WatchlistPanel from '../src/components/WatchlistPanel.tsx'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LIVE = process.argv.includes('--live')

// tsx compiles JSX in src/*.tsx with the classic runtime (the node
// tsconfig sets no jsx option), so the React identifier must exist
// globally when those components render.
;(globalThis as unknown as { React: typeof React }).React = React

const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const BOB = 'A3H3i6NApqJhuW17dXV6jdfKcJPmrRdz9dyAufWBXqnD'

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

function installLocalStorageStub(values: Record<string, string>): void {
  const store = new Map<string, string>(Object.entries(values))
  const stub = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, v)
    },
    removeItem: (k: string) => {
      store.delete(k)
    },
    clear: () => {
      store.clear()
    },
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  }
  ;(globalThis as unknown as { localStorage: unknown }).localStorage = stub
}

function emptyPanelProps() {
  return {
    tokens: [] as WatchedToken[],
    checks: {} as Record<string, WatchCheckRecord>,
    alerts: [] as WatchAlert[],
    scheduled: null,
    checking: false,
    checkStatus: {},
    checkError: null,
    lastCheckedAt: null,
    currentMint: null,
    currentTicker: null,
    currentName: null,
    onAddCurrent: () => {},
    onRemove: () => {},
    onCheckAll: () => {},
    onAnalyze: () => {},
    onClearAlerts: () => {},
  }
}

async function main() {
  // --- [1] Watchlist add/remove ---------------------------------------------
  console.log('\n[1] Watchlist add/remove — validation, dedupe, cap')
  const empty: WatchedToken[] = []
  const bad = addWatchedToken(empty, 'not-a-mint', 'X', null)
  check('invalid mint rejected', bad.ok === false)
  const added = addWatchedToken(empty, MINT, 'JUP', 'Jupiter')
  check('valid mint added', added.ok === true)
  if (added.ok) {
    check('one token in list', added.tokens.length === 1)
    check('ticker kept', added.tokens[0]?.ticker === 'JUP')
    const dup = addWatchedToken(added.tokens, MINT, 'JUP', 'Jupiter')
    check('duplicate rejected', dup.ok === false)
    let full: WatchedToken[] = added.tokens
    // Nine more distinct valid base58 mints (33 chars, letters only —
    // skip 'I', which is not in the base58 alphabet).
    for (let i = 1; i < 10; i += 1) {
      const mint = `A${'B'.repeat(31)}${String.fromCharCode(65 + i + (i >= 8 ? 1 : 0))}`
      const r = addWatchedToken(full, mint, null, null)
      if (r.ok) full = r.tokens
    }
    check('list grows to the cap of 10', full.length === 10, String(full.length))
    const over = addWatchedToken(full, BOB, 'bob', null)
    check('11th token rejected', over.ok === false)
    const removed = removeWatchedToken(full, MINT)
    check('remove drops one token', removed.length === 9)
    check('remove keeps the others', removed.every((t) => t.mint !== MINT))
  }

  // --- Fixture memos for the deriveAlerts checks -----------------------------
  console.log('\n[fixture] handleDd memos (fixture sources)')
  clearDdCache()
  const sources = fixtureSources()
  const memo1Res = await handleDd({ query: MINT }, sources, null, null)
  check('memo1 (no previous snapshot) returns ok', memo1Res.ok === true)
  if (!memo1Res.ok) {
    console.log(`\n${passed} passed, ${failed} failed — ${failures.join(', ')}`)
    process.exit(1)
  }
  const memo1 = memo1Res.memo
  check('memo1 sellWatch is no_previous', memo1.sellWatch?.status === 'no_previous')
  check(
    'memo1 has a snapshot for the next check',
    memo1.snapshot !== null && memo1.snapshot.holders.length === 10,
  )
  check('memo1 watch price is a real number', memo1.watch.priceUsd !== null && memo1.watch.priceUsd > 0)
  check('memo1 watch reserve is a real number', memo1.watch.reserveUsd !== null && memo1.watch.reserveUsd > 0)
  check('memo1 watch redFlags is a count', Number.isInteger(memo1.watch.redFlags))

  // A scaled-up previous snapshot: every top-10 wallet "lost" ~20% of its
  // balance since, so the memo's own Sell Watch must fire.
  const prevScaled = scaledPrev(memo1.snapshot as HolderSnapshot, 1.25)
  const memo2Res = await handleDd(
    { query: MINT, previousSnapshot: prevScaled },
    sources,
    null,
    null,
  )
  check('memo2 (scaled previous snapshot) returns ok', memo2Res.ok === true)
  if (!memo2Res.ok) {
    console.log(`\n${passed} passed, ${failed} failed — ${failures.join(', ')}`)
    process.exit(1)
  }
  const memo2 = memo2Res.memo
  check('memo2 sellWatch is ok with events', memo2.sellWatch?.status === 'ok' && (memo2.sellWatch?.events.length ?? 0) > 0)
  check('memo2 sellWatch is coordinated', memo2.sellWatch?.coordinated === true)

  // Same amounts as the stored snapshot: no change at all.
  const memoSameRes = await handleDd(
    { query: MINT, previousSnapshot: memo1.snapshot },
    sources,
    null,
    null,
  )
  check('memoSame (identical snapshot) returns ok', memoSameRes.ok === true)
  if (!memoSameRes.ok) {
    console.log(`\n${passed} passed, ${failed} failed — ${failures.join(', ')}`)
    process.exit(1)
  }
  const memoSame = memoSameRes.memo
  check("memoSame sellWatch is no_change", memoSame.sellWatch?.status === 'no_change')

  // --- [2] deriveAlerts — Sell Watch events ----------------------------------
  console.log('\n[2] deriveAlerts — Sell Watch events raise a sell alert')
  const sellAlerts = deriveAlerts(null, memo2)
  const sell = sellAlerts.find((a) => a.kind === 'sell')
  check('one sell alert', sell !== undefined && sellAlerts.filter((a) => a.kind === 'sell').length === 1)
  check('sell alert is red when coordinated', sell?.severity === 'red', sell?.severity)
  check('sell alert names the token', (sell?.message ?? '').includes('JUP'))
  check('sell alert has per-wallet detail', (sell?.detail ?? '').length > 0)
  check('sell alert carries the mint', sell?.mint === MINT)

  // --- [3] deriveAlerts — no change, no false alerts -------------------------
  console.log('\n[3] deriveAlerts — no change raises NO alert')
  check(
    'first check of a no_change memo raises nothing',
    deriveAlerts(null, memoSame).length === 0,
  )
  const recordSame = buildCheckRecord(memoSame)
  check(
    're-check of the same memo raises nothing',
    deriveAlerts(recordSame, memoSame).length === 0,
  )
  check(
    'first check of a no_previous memo raises nothing',
    deriveAlerts(null, memo1).length === 0,
  )

  // --- [4] deriveAlerts — price / reserve / flags thresholds ------------------
  console.log('\n[4] deriveAlerts — price / reserve / flags thresholds')
  const baseRecord: WatchCheckRecord = {
    mint: MINT,
    checkedAt: '2026-12-11T14:00:00.000Z',
    priceUsd: 0.19,
    reserveUsd: 1_300_000,
    redFlags: 1,
  }
  const withWatch = (over: Partial<MemoDocument['watch']>): MemoDocument => ({
    ...memoSame,
    watch: { ...memoSame.watch, ...over },
    sellWatch: { ...memoSame.sellWatch, status: 'no_change', events: [] } as MemoDocument['sellWatch'],
  })
  const priceUp = deriveAlerts(baseRecord, withWatch({ priceUsd: 0.19 * 1.06 }))
  check('price +6% raises a price alert', priceUp.some((a) => a.kind === 'price'))
  const priceSmall = deriveAlerts(baseRecord, withWatch({ priceUsd: 0.19 * 1.04 }))
  check('price +4% raises nothing', priceSmall.length === 0, JSON.stringify(priceSmall.map((a) => a.kind)))
  const priceDown = deriveAlerts(baseRecord, withWatch({ priceUsd: 0.19 * 0.93 }))
  check('price -7% raises a price alert', priceDown.some((a) => a.kind === 'price'))
  const reserveDown = deriveAlerts(baseRecord, withWatch({ reserveUsd: 1_300_000 * 0.88 }))
  check('reserve -12% raises a reserve alert', reserveDown.some((a) => a.kind === 'reserve'))
  check(
    'reserve drop alert is red',
    reserveDown.find((a) => a.kind === 'reserve')?.severity === 'red',
  )
  const reserveSmall = deriveAlerts(baseRecord, withWatch({ reserveUsd: 1_300_000 * 0.95 }))
  check('reserve -5% raises nothing', reserveSmall.length === 0)
  const flagsUp = deriveAlerts(baseRecord, withWatch({ redFlags: 2 }))
  check('red flags 1 → 2 raises a flags alert', flagsUp.some((a) => a.kind === 'flags'))
  const flagsSame = deriveAlerts(baseRecord, withWatch({ redFlags: 1 }))
  check('red flags unchanged raises nothing', flagsSame.length === 0)
  const nullPrice = deriveAlerts(
    { ...baseRecord, priceUsd: null },
    withWatch({ priceUsd: 0.25 }),
  )
  check('null previous price never alerts on price', !nullPrice.some((a) => a.kind === 'price'))

  // --- [5] Corrupt localStorage → defaults, never a throw ---------------------
  console.log('\n[5] Corrupt localStorage → empty defaults')
  installLocalStorageStub({
    [WATCHLIST_KEY]: 'not json at all{{{',
    [WATCH_CHECKS_KEY]: '{"bad": 1}',
    [WATCH_ALERTS_KEY]: '[{bad}]',
  })
  check('corrupt watchlist loads as []', loadWatchlist().length === 0)
  check('corrupt checks load as {}', Object.keys(loadCheckRecords()).length === 0)
  check('corrupt alerts load as []', loadAlerts().length === 0)
  installLocalStorageStub({})
  saveWatchlist([{ mint: MINT, ticker: 'JUP', name: 'Jupiter', addedAt: '2026-12-11T15:00:00.000Z' }])
  const roundtrip = loadWatchlist()
  check('save/load roundtrip keeps the token', roundtrip.length === 1 && roundtrip[0]?.mint === MINT)
  saveCheckRecord(baseRecord)
  check('check record roundtrip', loadCheckRecords()[MINT]?.redFlags === 1)
  const appended = appendAlerts([], sellAlerts)
  check('appendAlerts stores the alert', appended.length === sellAlerts.length)
  check('appended alert loads back', loadAlerts().length === sellAlerts.length)
  clearAlerts()
  check('clearAlerts empties the history', loadAlerts().length === 0)

  // --- [6] handleDd lightweight ----------------------------------------------
  console.log('\n[6] handleDd lightweight mode')
  clearDdCache()
  const lightRes = await handleDd(
    { query: MINT, lightweight: true },
    sources,
    null,
    null,
  )
  check('lightweight memo returns ok', lightRes.ok === true)
  if (lightRes.ok) {
    check('lightweight memo has analysis null', lightRes.memo.analysis === null)
    check('lightweight memo still has a price', lightRes.memo.watch.priceUsd !== null)
    check('lightweight memo still has sections', lightRes.memo.sections.length === 8)
  }
  const fullRes = await handleDd({ query: MINT }, sources, null, null)
  check('full memo after lightweight returns ok', fullRes.ok === true)
  if (fullRes.ok) {
    check(
      'full memo analysis is template (not null) — cache kept apart',
      fullRes.memo.analysis !== null && fullRes.memo.analysis.source === 'template',
    )
  }
  clearDdCache()
  const fullFirst = await handleDd({ query: MINT }, sources, null, null)
  const lightAfter = await handleDd({ query: MINT, lightweight: true }, sources, null, null)
  check('full-then-lightweight both return ok', fullFirst.ok === true && lightAfter.ok === true)
  if (lightAfter.ok) {
    check(
      'lightweight after full still has analysis null',
      lightAfter.memo.analysis === null,
    )
  }

  // --- [7] WatchlistPanel SSR ---------------------------------------------------
  console.log('\n[7] WatchlistPanel SSR')
  installLocalStorageStub({})
  const emptyHtml = renderToStaticMarkup(<WatchlistPanel {...emptyPanelProps()} />)
  check('empty state says the watchlist is empty', emptyHtml.includes('The Watchlist is still empty'))
  check(
    'honest note says the demo watchlist is checked hourly by the Action',
    emptyHtml.includes('checked hourly by a GitHub Action'),
  )
  check('empty state explains how to add', emptyHtml.includes('press &quot;Watch'))
  const listProps = {
    ...emptyPanelProps(),
    tokens: [{ mint: MINT, ticker: 'JUP', name: 'Jupiter', addedAt: '2026-12-11T15:00:00.000Z' }],
    checks: { [MINT]: baseRecord },
    alerts: sellAlerts,
    lastCheckedAt: '2026-12-11T16:00:00.000Z',
    currentMint: MINT,
  }
  const listHtml = renderToStaticMarkup(<WatchlistPanel {...listProps} />)
  check('list shows the token ticker', listHtml.includes('JUP'))
  check('list shows the last price', listHtml.includes('$0.19'))
  check('list shows the check-all button', listHtml.includes('Re-check all'))
  check('alert history shows the sell kind label', listHtml.includes('Top-holder selling'))
  check('alert history shows the memo link', listHtml.includes('View memo'))
  check('watched token offers removal', listHtml.includes('Remove from Watchlist'))

  // --- [8] Live mode ------------------------------------------------------------
  if (LIVE) {
    console.log('\n[8] Live mode')
    clearDdCache()
    const liveRes = await handleDd({ query: 'JUP', lightweight: true })
    check('live lightweight handleDd returns ok for JUP', liveRes.ok === true)
    if (liveRes.ok) {
      check('live memo analysis is null (lightweight)', liveRes.memo.analysis === null)
      check(
        'live memo.watch price is a real positive number',
        liveRes.memo.watch.priceUsd !== null && liveRes.memo.watch.priceUsd > 0,
        String(liveRes.memo.watch.priceUsd),
      )
      console.log(`  live price: $${liveRes.memo.watch.priceUsd} reserve: $${liveRes.memo.watch.reserveUsd} redFlags: ${liveRes.memo.watch.redFlags}`)
      const liveAlerts = deriveAlerts(null, liveRes.memo)
      check(
        'live keyless first check raises no false alerts (Sell Watch unavailable without key)',
        liveAlerts.length === 0,
        JSON.stringify(liveAlerts.map((a) => a.kind)),
      )
    }
    const liveFull = await handleDd({ query: 'JUP' })
    check('live full handleDd returns ok for JUP', liveFull.ok === true)
    if (liveFull.ok) {
      check(
        'live full memo has template analysis without a key',
        liveFull.memo.analysis !== null && liveFull.memo.analysis.source === 'template',
      )
    }
  }

  console.log(`\n${passed} passed, ${failed} failed${failures.length > 0 ? ` — ${failures.join(', ')}` : ''}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('test-phase10 crashed:', err)
  process.exit(1)
})
