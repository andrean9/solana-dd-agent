/**
 * Fase 4 verification: evidence & citations (SPEC §1.3.1).
 *
 * Usage:
 *   npm run test:phase4            # fixture mode (deterministic, offline)
 *   npm run test:phase4 -- --live  # + live mode (Demo/GeckoTerminal, no key)
 *
 * What is verified:
 *   [1] Sources panel completeness — every API call behind a memo is
 *       recorded (resolution R1/R2/R3, pipeline, trades), with sequential
 *       unique ids in call order.
 *   [2] Full §1.3.1 schema — sourceUpdatedAt / lastTradeTimestamp /
 *       rawSnippet are populated where the response carries them, and
 *       snippets stay small.
 *   [3] Citation resolution — every [S#] and [D#] reference in the memo
 *       resolves to a real entry; every fact/flag/sellWatch source id
 *       resolves.
 *   [4] Every number cited — every line in the memo body (and the
 *       summary) that contains a digit carries a citation, except the
 *       documented memo-internal flag counts.
 *   [5] Derived provenance — OHLCV high/low, pool age, and Sell Watch
 *       decrease percentages each have a formula + value + valid sources.
 *   [6] H1 failure simulation — one endpoint failing never kills the memo;
 *       the section says "tidak tersedia" with a reason, and no citation
 *       points at data that does not exist.
 *   [7] Live mode — the same guarantees against the real public APIs.
 *
 * Exit code 0 = all checks pass; 1 = any check fails.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ApiError,
  DemoAdapter,
  GeckoTerminalAdapter,
  ProAdapter,
  type Fetcher,
  type SourceSet,
} from '../api/_coingecko.ts'
import { SourceLog } from '../api/_evidence.ts'
import { resolveToken } from '../api/_resolve.ts'
import {
  clearCategoriesCache,
  fetchTokenBundle,
  type TokenBundle,
} from '../api/_pipeline.ts'
import { buildSnapshot, type HolderSnapshot } from '../api/_snapshot.ts'
import { diffSellWatch } from '../api/_sellwatch.ts'
import { computeFlags } from '../api/_flags.ts'
import { renderMemo, type MemoDocument } from '../api/_memo.ts'
import { handleDd, clearDdCache } from '../api/dd.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LIVE = process.argv.includes('--live')
const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'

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
// Stub fetcher (same URL -> fixture map as scripts/test-phase3.ts).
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

/** SourceSet whose top-holders call always fails (simulated H1 outage). */
function failingHoldersSources(): SourceSet {
  const base = fixtureSources()
  const failingPro = base.pro as unknown as Record<string, unknown>
  failingPro.topHolders = async (): Promise<never> => {
    throw new ApiError('not_available', 'top holders unavailable (simulated)', 403)
  }
  return base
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

// ---------------------------------------------------------------------------
// Citation helpers.
// ---------------------------------------------------------------------------

/** All [S#] / [D#] references in a text, as sets of ids. Handles combined
 * citations such as "[S6, S9]" produced by srcRef(). */
function refsOf(text: string, prefix: 'S' | 'D'): Set<string> {
  const out = new Set<string>()
  for (const m of text.matchAll(/\[([SD][^\]]*)\]/g)) {
    for (const token of m[1].split(/[\s,]+/)) {
      if (token.startsWith(prefix) && /^[SD]\d+$/.test(token)) {
        out.add(token)
      }
    }
  }
  return out
}

/** True when every [S#]/[D#] in the memo resolves to a real entry. */
function citationsResolve(memo: MemoDocument): { ok: boolean; missing: string[] } {
  const text = JSON.stringify(memo)
  const sourceIds = new Set(memo.sources.map((s) => s.id))
  const derivedIds = new Set(memo.derived.map((d) => d.id))
  const missing: string[] = []
  for (const id of refsOf(text, 'S')) {
    if (!sourceIds.has(id)) missing.push(id)
  }
  for (const id of refsOf(text, 'D')) {
    if (!derivedIds.has(id)) missing.push(id)
  }
  // Facts, flags and the Sell Watch block must also cite real sources.
  for (const f of Object.values(memo.facts)) {
    for (const id of f.sourceIds) {
      if (!sourceIds.has(id)) missing.push(`fact:${id}`)
    }
  }
  for (const f of memo.flags) {
    for (const id of f.sourceIds) {
      if (!sourceIds.has(id)) missing.push(`flag:${id}`)
    }
  }
  if (memo.sellWatch) {
    for (const id of memo.sellWatch.sourceIds) {
      if (!sourceIds.has(id)) missing.push(`sellwatch:${id}`)
    }
    for (const e of memo.sellWatch.events) {
      if (e.derivedId !== null && !derivedIds.has(e.derivedId)) {
        missing.push(`event:${e.derivedId}`)
      }
    }
  }
  return { ok: missing.length === 0, missing }
}

// Lines that contain a number but are memo-internal counts, not API data:
// the flag-count line in section 5, and the flag-count sentences in the
// summary. Everything else with a digit must carry a citation.
const NUMBER_LINE_EXCEPTIONS: RegExp[] = [
  /^Bendera merah: \d+, kuning: \d+, tidak diketahui: \d+$/,
  /Ditemukan \d+ bendera (merah|kuning)/,
  /\d+ hal tidak diketahui/,
]

function linesWithUncitedNumbers(text: string): string[] {
  const bad: string[] = []
  for (const line of text.split('\n')) {
    if (!/\d/.test(line)) continue
    // A citation may be single ([S3]) or combined ([S6, S9]).
    if (/\[[SD]\d+(?:\s*,\s*[SD]?\d+)*\]/.test(line)) continue
    if (NUMBER_LINE_EXCEPTIONS.some((re) => re.test(line))) continue
    bad.push(line)
  }
  return bad
}

function summaryUncitedNumbers(summary: string): string[] {
  // The summary is one string of sentences; split on ". " boundaries.
  const bad: string[] = []
  for (const sentence of summary.split(/(?<=\.)\s+/)) {
    if (!/\d/.test(sentence)) continue
    if (/\[[SD]\d+(?:\s*,\s*[SD]?\d+)*\]/.test(sentence)) continue
    if (NUMBER_LINE_EXCEPTIONS.some((re) => re.test(sentence))) continue
    bad.push(sentence)
  }
  return bad
}

async function main() {
  const sources = fixtureSources()

  // --- [1] Sources panel completeness (direct pipeline, shared log) -------
  console.log('\n[1] Sources panel completeness (fixture bundle)')
  const log = new SourceLog()
  const resolved = await resolveToken(MINT, sources, log)
  check('fixture resolution resolves the JUP mint', resolved.status === 'resolved')
  if (resolved.status !== 'resolved') {
    console.log(`\n${passed} passed, ${failed} failed`)
    process.exit(1)
  }
  const bundle = await fetchTokenBundle(resolved, sources, log)
  const keys = bundle.sources.map((s) => s.key)
  const keySet = new Set(keys)
  for (const k of [
    'resolve-info',
    'info',
    'market',
    'holders',
    'holdersChart',
    'coin',
    'marketChart',
    'ohlcv',
    'categories',
    'markets',
  ]) {
    check(`source key present: ${k}`, keySet.has(k), `keys=${keys.join(',')}`)
  }
  const ids = bundle.sources.map((s) => s.id)
  check(
    'source ids are sequential S1..Sn in call order',
    ids.every((id, i) => id === `S${i + 1}`),
    `ids=${ids.join(',')}`,
  )
  check(
    'source ids are unique',
    new Set(ids).size === ids.length,
  )
  check(
    'every source has endpoint + fetchedAt + status',
    bundle.sources.every(
      (s) => typeof s.endpoint === 'string' && s.endpoint.length > 0 &&
        typeof s.fetchedAt === 'string' && s.fetchedAt.length > 0 &&
        (typeof s.status === 'number' || s.status === 'error'),
    ),
  )

  // --- [2] Full §1.3.1 schema ----------------------------------------------
  console.log('\n[2] Source schema (§1.3.1)')
  const byKey = (k: string) => bundle.sources.find((s) => s.key === k)
  const infoSrc = byKey('info')
  const holdersSrc = byKey('holders')
  check(
    'info sourceUpdatedAt is populated (holders.last_updated)',
    infoSrc?.sourceUpdatedAt === '2026-12-11T14:36:39Z',
    `got=${infoSrc?.sourceUpdatedAt}`,
  )
  check(
    'holders sourceUpdatedAt is populated (last_updated_at)',
    holdersSrc?.sourceUpdatedAt === '2026-12-11T14:36:39.490Z',
    `got=${holdersSrc?.sourceUpdatedAt}`,
  )
  check(
    'every 200 source has a raw snippet',
    bundle.sources
      .filter((s) => s.status === 200)
      .every((s) => s.rawSnippet !== null && typeof s.rawSnippet === 'object'),
  )
  check(
    'raw snippets stay small (<= 5 fields)',
    bundle.sources.every(
      (s) => s.rawSnippet === null || Object.keys(s.rawSnippet).length <= 5,
    ),
  )
  check(
    'info snippet carries gt_score + holders count',
    (infoSrc?.rawSnippet as Record<string, unknown> | null)?.gt_score !== undefined &&
      (infoSrc?.rawSnippet as Record<string, unknown> | null)?.holders_count === 824532,
  )

  // --- [1b] End-to-end with a previous snapshot (trades recorded) ----------
  console.log('\n[1b] End-to-end with previous snapshot (trades call recorded)')
  clearDdCache()
  clearCategoriesCache()
  const snapshot = buildSnapshot(bundle)
  const ddOk = await handleDd(
    { query: MINT, previousSnapshot: snapshot },
    fixtureSources(),
    undefined,
    null,
  )
  check('handleDd returns ok with a previous snapshot', ddOk.ok === true)
  if (!ddOk.ok) {
    console.log(`\n${passed} passed, ${failed} failed`)
    process.exit(1)
  }
  const memo = ddOk.memo
  const memoKeys = new Set(memo.sources.map((s) => s.key))
  check('trades call is recorded in the memo sources', memoKeys.has('trades'), `keys=${[...memoKeys].join(',')}`)
  const tradesSrc = memo.sources.find((s) => s.key === 'trades')
  check('trades entry has a lastTradeTimestamp', tradesSrc?.lastTradeTimestamp === '2026-12-11T14:39:09Z', `got=${tradesSrc?.lastTradeTimestamp}`)
  check('trades entry status is 200', tradesSrc?.status === 200)

  // --- [3] Citation resolution ----------------------------------------------
  console.log('\n[3] Citation resolution')
  const res = citationsResolve(memo)
  check('every [S#]/[D#] reference resolves', res.ok, `missing=${res.missing.join(',')}`)
  check(
    'every derived entry cites real sources',
    memo.derived.every((d) =>
      d.sourceIds.every((id) => memo.sources.some((s) => s.id === id)),
    ),
  )
  check(
    'every derived entry has a formula and a value',
    memo.derived.every((d) => d.formula.length > 0 && d.value.length > 0),
  )

  // --- [4] Every number cited ------------------------------------------------
  console.log('\n[4] Every number cited')
  const badSectionLines: string[] = []
  for (const section of memo.sections) {
    badSectionLines.push(...linesWithUncitedNumbers(section.body))
  }
  check(
    'every numbered line in memo sections carries a citation',
    badSectionLines.length === 0,
    `uncited: ${badSectionLines.slice(0, 3).join(' | ')}`,
  )
  const badSummary = summaryUncitedNumbers(memo.summary)
  check(
    'every numbered sentence in the summary carries a citation',
    badSummary.length === 0,
    `uncited: ${badSummary.join(' | ')}`,
  )

  // --- [5] Derived provenance -------------------------------------------------
  console.log('\n[5] Derived provenance')
  const derivedLabels = memo.derived.map((d) => d.label)
  check('24h high has a derived entry', derivedLabels.includes('Harga tertinggi 24 jam'))
  check('24h low has a derived entry', derivedLabels.includes('Harga terendah 24 jam'))
  const highDer = memo.derived.find((d) => d.label === 'Harga tertinggi 24 jam')
  check(
    '24h high formula names the OHLCV candle',
    highDer !== undefined && highDer.formula.includes('candle harian terakhir'),
  )
  check(
    '24h high cites the OHLCV source',
    highDer !== undefined &&
      highDer.sourceIds.some(
        (id) => memo.sources.find((s) => s.id === id)?.key === 'ohlcv',
      ),
  )

  // Pool age: synthetic young pool (created 2 days ago) → flag + D-entry.
  const youngBundle: TokenBundle = {
    ...bundle,
    pools: bundle.pools.map((p, i) =>
      i === 0
        ? { ...p, poolCreatedAt: new Date(Date.now() - 2 * 86_400_000).toISOString() }
        : p,
    ),
  }
  const youngMemo = renderMemo(
    youngBundle,
    computeFlags(youngBundle, null),
    null,
  )
  const poolAgeDer = youngMemo.derived.find((d) => d.label === 'Umur pool')
  check('pool age has a derived entry when the flag fires', poolAgeDer !== undefined)
  check(
    'pool age formula is now minus pool_created_at',
    poolAgeDer !== undefined && poolAgeDer.formula.includes('pool_created_at'),
  )
  const poolAgeFlagLine = youngMemo.sections
    .find((s) => s.title === 'Keamanan & Risiko')
    ?.body.split('\n')
    .find((l) => l.includes('Pool masih sangat baru'))
  check(
    'pool age flag line cites its derived entry',
    poolAgeFlagLine !== undefined &&
      poolAgeDer !== undefined &&
      poolAgeFlagLine.includes(`[${poolAgeDer.id}]`),
  )

  // Sell Watch: a 30% decrease on top-1 (scaled snapshot) → event D-entries.
  const bigPrev = scaledPrev(snapshot, 1 / 0.7)
  const bigSw = diffSellWatch(bigPrev, bundle, [])
  const bigMemo = renderMemo(bundle, computeFlags(bundle, bigSw), bigSw)
  const eventDerIds = bigMemo.sellWatch?.events
    .map((e) => e.derivedId)
    .filter((id): id is string => id !== null) ?? []
  check('sell events carry derived ids', eventDerIds.length > 0)
  check(
    'sell event derived entries exist in the memo',
    eventDerIds.every((id) => bigMemo.derived.some((d) => d.id === id)),
  )
  const eventDer = bigMemo.derived.find((d) => d.id === eventDerIds[0])
  check(
    'sell decrease formula names the wallet-percentage computation',
    eventDer !== undefined && eventDer.formula.includes('saldo sebelum'),
  )
  check(
    'sell event derived entry cites the holders source',
    eventDer !== undefined &&
      eventDer.sourceIds.some(
        (id) => bigMemo.sources.find((s) => s.id === id)?.key === 'holders',
      ),
  )
  check(
    'sellWatch block cites its source',
    (bigMemo.sellWatch?.sourceIds.length ?? 0) > 0,
  )

  // --- [6] H1 failure simulation ---------------------------------------------
  console.log('\n[6] H1 failure simulation (one endpoint down)')
  clearDdCache()
  clearCategoriesCache()
  const ddNoHolders = await handleDd({ query: MINT }, failingHoldersSources(), undefined, null)
  check('memo still issues when H1 fails', ddNoHolders.ok === true)
  if (ddNoHolders.ok) {
    const m2 = ddNoHolders.memo
    const holdersSection = m2.sections.find((s) => s.title === 'Konsentrasi Holder')
    check(
      'holders section is unavailable with a reason',
      holdersSection?.status === 'unavailable' &&
        (holdersSection.reason?.length ?? 0) > 0,
      `status=${holdersSection?.status}`,
    )
    check('Sell Watch is unavailable when H1 fails', m2.sellWatch?.status === 'unavailable')
    const failedHolders = m2.sources.find((s) => s.key === 'holders')
    check(
      'failed H1 call is recorded with a non-200 status',
      failedHolders !== undefined && failedHolders.status !== 200,
      `status=${failedHolders?.status}`,
    )
    check(
      'unavailable holders section carries no citations',
      holdersSection !== undefined && !/\[[SD]\d+\]/.test(holdersSection.body),
    )
    check(
      'unavailable holders section says tidak tersedia',
      holdersSection?.body.includes('tidak tersedia') === true,
    )
    const res2 = citationsResolve(m2)
    check('citations still resolve with H1 down', res2.ok, `missing=${res2.missing.join(',')}`)
    const bad2 = m2.sections.flatMap((s) => linesWithUncitedNumbers(s.body))
    check('no uncited numbers with H1 down', bad2.length === 0, `uncited: ${bad2.slice(0, 2).join(' | ')}`)
  }

  // --- [7] Live mode -----------------------------------------------------------
  if (LIVE) {
    console.log('\n[7] Live mode (Demo/GeckoTerminal, no key)')
    clearDdCache()
    clearCategoriesCache()
    const live = await handleDd({ query: 'JUP' })
    check('live handleDd returns ok for JUP', live.ok === true)
    if (live.ok) {
      console.log(
        `  live price: ${live.memo.facts['F1-price']?.value ?? 'n/a'} | holders: ${live.memo.facts['F4-holders']?.value ?? 'n/a'} | sellWatch: ${live.memo.sellWatch?.status ?? 'n/a'}`,
      )
      const resLive = citationsResolve(live.memo)
      check('live citations resolve', resLive.ok, `missing=${resLive.missing.join(',')}`)
      const badLive = live.memo.sections.flatMap((s) =>
        linesWithUncitedNumbers(s.body),
      )
      check('live: no uncited numbers', badLive.length === 0, `uncited: ${badLive.slice(0, 2).join(' | ')}`)
      check(
        'live: at least one source is non-200 (H1 needs a key)',
        live.memo.sources.some((s) => s.status !== 200),
        `statuses=${live.memo.sources.map((s) => `${s.key}:${s.status}`).join(',')}`,
      )
      check(
        'live: sources include the resolve call',
        live.memo.sources.some((s) => s.key.startsWith('resolve-')),
      )
      // Live with a previous snapshot: the trades call is attempted and
      // recorded even though it fails without a key.
      clearDdCache()
      const livePrev = await handleDd({
        query: 'JUP',
        previousSnapshot: snapshot,
      })
      check('live handleDd ok with a previous snapshot', livePrev.ok === true)
      if (livePrev.ok) {
        const liveTrades = livePrev.memo.sources.find((s) => s.key === 'trades')
        check(
          'live: trades call is recorded even when it fails',
          liveTrades !== undefined && liveTrades.status !== 200,
          `status=${liveTrades?.status}`,
        )
      }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed${failures.length > 0 ? ` — ${failures.join(', ')}` : ''}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('test-phase4 crashed:', err)
  process.exit(1)
})
