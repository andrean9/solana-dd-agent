/**
 * Fase 12 verification: real autonomy via a scheduled GitHub Action
 * (SPEC §2.5.2).
 *
 * Usage:
 *   npm run test:phase12            # fixture mode (deterministic, offline)
 *   npm run test:phase12 -- --live  # + live mode: runWatchCheck against
 *                                   # the real keyless APIs (Demo/GT) into
 *                                   # temp paths — no repo files touched
 *
 * What is verified:
 *   [1] Demo watchlist file — the committed data/watchlist.json is valid
 *       (JUP + bob, valid mints, no duplicates); corrupt variants throw.
 *   [2] Committed state file — load/save roundtrip; corrupt entries
 *       (bad mint, bad check record, bad snapshot) are dropped, never a
 *       throw; missing file → empty state.
 *   [3] Alerts file — validateScheduledAlert keeps good entries, drops
 *       bad ones; missing file → [].
 *   [4] deriveAlerts on server state — first check alerts only on Sell
 *       Watch; price ≥5% / reserve ≥10% / red-flags increase alert;
 *       below threshold and no-change raise NO alert; coordinated sell
 *       is red, a single big sell is yellow.
 *   [5] parseScheduledAlertsFile — a valid file parses; bad version,
 *       bad timestamp, bad alert entry → null.
 *   [6] Workflow file — .github/workflows/watch-check.yml has the
 *       hourly cron, workflow_dispatch, the watch:check step, contents:
 *       write, checkout + setup-node; it references the key only as
 *       ${{ secrets.COINGECKO_API_KEY }} (never a value).
 *   [7] WatchlistPanel SSR — the scheduled section renders with a
 *       fixture alerts file (generated time, run link, keyless note,
 *       alert list) and stays hidden when scheduled is null.
 *   [8] Live mode — runWatchCheck against the real APIs into temp
 *       paths: files are written, the alerts file parses, both tokens
 *       have a well-formed ok|failed status, and at least one token
 *       checks OK (the run's own exit rule).
 *
 * Exit code 0 = all checks pass; 1 = any check fails.
 */
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  isRetryableWatchError,
  loadDemoWatchlist,
  loadScheduledAlertsFile,
  loadWatchState,
  runWatchCheck,
  validateScheduledAlert,
  watchErrorReason,
  type ScheduledAlertsFile,
} from './watch-check.ts'
import { ApiError } from '../api/_coingecko.ts'
import {
  buildCheckRecord,
  deriveAlerts,
  parseScheduledAlertsFile,
  type MemoDocument,
  type WatchAlert,
  type WatchCheckRecord,
  type WatchedToken,
} from '../src/lib/watchlist.ts'
import WatchlistPanel from '../src/components/WatchlistPanel.tsx'

// tsx compiles JSX in src/*.tsx with the classic runtime (the node
// tsconfig sets no jsx option), so the React identifier must exist
// globally when those components render.
;(globalThis as unknown as { React: typeof React }).React = React

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const LIVE = process.argv.includes('--live')

const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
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

function writeTemp(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'phase12-'))
  const path = join(dir, name)
  writeFileSync(path, content, 'utf-8')
  return path
}

/** Minimal memo for deriveAlerts/buildCheckRecord (only the fields they
 * read — the full pipeline is covered by the phase 3/10 tests). */
function fixtureMemo(overrides: {
  mint?: string
  ticker?: string | null
  fetchedAt?: string
  priceUsd?: number | null
  reserveUsd?: number | null
  redFlags?: number
  sellWatch?: MemoDocument['sellWatch']
}): MemoDocument {
  return {
    token: { mint: overrides.mint ?? JUP, ticker: overrides.ticker ?? 'JUP' },
    fetchedAt: overrides.fetchedAt ?? '2026-12-12T01:00:00.000Z',
    watch: {
      priceUsd: overrides.priceUsd ?? 0.2,
      reserveUsd: overrides.reserveUsd ?? 1_000_000,
      redFlags: overrides.redFlags ?? 0,
    },
    sellWatch: overrides.sellWatch ?? null,
  } as unknown as MemoDocument
}

function fixtureSellWatch(coordinated: boolean): MemoDocument['sellWatch'] {
  return {
    status: 'ok',
    events: [
      {
        address: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        label: null,
        previousAmount: 1000,
        currentAmount: 600,
        decrease: 400,
        decreasePctOfWallet: 40,
        decreaseUsd: 80,
        decreasePctOfReserve: 0.01,
        size: 'besar',
        sellLabel: 'indikasi penjualan',
        detectedAt: '2026-12-12T01:00:00.000Z',
        explorerUrl: 'https://solscan.io/account/7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU',
        leftTop40: false,
        confirmingTxHash: null,
        confirmingTxUrl: null,
        note: null,
      },
    ],
    inflows: [],
    sellingWallets: 1,
    totalDecrease: 400,
    totalDecreaseUsd: 80,
    totalDecreasePctOfTop10: 1,
    totalDecreasePctOfReserve: 0.01,
    coordinated,
    totalBig: coordinated,
    snapshot: null,
  } as unknown as MemoDocument['sellWatch']
}

function emptyPanelProps() {
  return {
    tokens: [] as WatchedToken[],
    checks: {} as Record<string, WatchCheckRecord>,
    alerts: [] as WatchAlert[],
    scheduled: null as ScheduledAlertsFile | null,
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

function fixtureScheduledFile(): ScheduledAlertsFile {
  return {
    version: 1,
    generatedAt: '2026-12-12T01:00:00.000Z',
    schedule: 'hourly',
    scheduleCron: '17 * * * *',
    source: 'github-actions',
    workflow: '.github/workflows/watch-check.yml',
    runId: '123456789',
    runUrl: 'https://github.com/andrean9/solana-dd-agent/actions/runs/123456789',
    keyMode: 'keyless',
    tokens: [
      { mint: JUP, ticker: 'JUP', checkedAt: '2026-12-12T01:00:00.000Z', status: 'ok', reason: null },
      { mint: BOB, ticker: 'bob', checkedAt: '2026-12-12T01:00:00.000Z', status: 'ok', reason: null },
    ],
    alerts: [
      {
        id: '2026-12-12T01:00:00.000Z-JUPyiwrY-price-1',
        mint: JUP,
        ticker: 'JUP',
        checkedAt: '2026-12-12T01:00:00.000Z',
        kind: 'price',
        severity: 'yellow',
        message: 'JUP: harga bergerak +6,00% sejak pemeriksaan terakhir',
        detail: null,
      },
    ],
  }
}

async function main() {
  // --- [1] Demo watchlist file ------------------------------------------------
  console.log('\n[1] Demo watchlist file')
  const watchlist = loadDemoWatchlist(join(ROOT, 'data', 'watchlist.json'))
  check('watchlist has 2 tokens', watchlist.length === 2)
  check('watchlist includes JUP', watchlist.some((t) => t.mint === JUP && t.ticker === 'JUP'))
  check('watchlist includes bob', watchlist.some((t) => t.mint === BOB && t.ticker === 'bob'))
  let threw = false
  try {
    loadDemoWatchlist(writeTemp('bad.json', JSON.stringify({ tokens: [] })))
  } catch {
    threw = true
  }
  check('empty tokens array throws', threw)
  threw = false
  try {
    loadDemoWatchlist(
      writeTemp('bad2.json', JSON.stringify({ tokens: [{ mint: 'not-base58!!', ticker: 'X' }] })),
    )
  } catch {
    threw = true
  }
  check('invalid mint throws', threw)
  threw = false
  try {
    loadDemoWatchlist(
      writeTemp(
        'bad3.json',
        JSON.stringify({ tokens: [{ mint: JUP }, { mint: JUP }] }),
      ),
    )
  } catch {
    threw = true
  }
  check('duplicate mint throws', threw)
  threw = false
  try {
    loadDemoWatchlist(join(ROOT, 'data', 'no-such-file.json'))
  } catch {
    threw = true
  }
  check('missing file throws', threw)

  // --- [2] Committed state file ----------------------------------------------
  console.log('\n[2] Committed state file')
  const goodState = {
    version: 1,
    updatedAt: '2026-12-12T00:00:00.000Z',
    tokens: {
      [JUP]: {
        check: {
          mint: JUP,
          checkedAt: '2026-12-12T00:00:00.000Z',
          priceUsd: 0.19,
          reserveUsd: 1_300_000,
          redFlags: 0,
        },
        snapshot: null,
      },
      // Corrupt entries must be dropped, never throw.
      [BOB]: {
        check: { mint: BOB, checkedAt: 'not-a-date', priceUsd: 0.1, reserveUsd: 1, redFlags: 0 },
        snapshot: null,
      },
      'not-a-mint': {
        check: { mint: 'not-a-mint', checkedAt: '2026-12-12T00:00:00.000Z', priceUsd: 1, reserveUsd: 1, redFlags: 0 },
        snapshot: null,
      },
    },
  }
  const statePath = writeTemp('state.json', JSON.stringify(goodState))
  const loaded = loadWatchState(statePath)
  check('valid entry survives', loaded.tokens[JUP]?.check.priceUsd === 0.19)
  check('bad check record is dropped', loaded.tokens[BOB] === undefined)
  check('bad mint key is dropped', loaded.tokens['not-a-mint'] === undefined)
  const missing = loadWatchState(join(ROOT, 'data', 'no-such-state.json'))
  check('missing state file → empty state', Object.keys(missing.tokens).length === 0)
  let stateThrew = false
  try {
    loadWatchState(writeTemp('corrupt.json', '{not json'))
  } catch {
    stateThrew = true
  }
  check('corrupt state file never throws', !stateThrew)

  // --- [3] Alerts file ---------------------------------------------------------
  console.log('\n[3] Alerts file validation')
  const goodAlert = {
    id: '2026-12-12T01:00:00.000Z-JUPyiwrY-price-1',
    mint: JUP,
    ticker: 'JUP',
    checkedAt: '2026-12-12T01:00:00.000Z',
    kind: 'price',
    severity: 'yellow',
    message: 'JUP: harga bergerak +6,00% sejak pemeriksaan terakhir',
    detail: null,
  }
  check('valid alert parses', validateScheduledAlert(goodAlert) !== null)
  check('alert with bad kind is dropped', validateScheduledAlert({ ...goodAlert, kind: 'explode' }) === null)
  check('alert with bad mint is dropped', validateScheduledAlert({ ...goodAlert, mint: 'xx' }) === null)
  const alertsPath = writeTemp(
    'alerts.json',
    JSON.stringify({ version: 1, alerts: [goodAlert, { ...goodAlert, id: 42 }] }),
  )
  check('alerts file keeps only valid entries', loadScheduledAlertsFile(alertsPath).length === 1)
  check('missing alerts file → []', loadScheduledAlertsFile(join(ROOT, 'public', 'no-such.json')).length === 0)

  // --- [4] deriveAlerts on server state ---------------------------------------
  console.log('\n[4] deriveAlerts on server state')
  const prevRecord: WatchCheckRecord = {
    mint: JUP,
    checkedAt: '2026-12-12T00:00:00.000Z',
    priceUsd: 0.2,
    reserveUsd: 1_000_000,
    redFlags: 0,
  }
  // First check (no baseline): price move alone raises NO alert.
  check(
    'first check: price move alone raises no alert',
    deriveAlerts(null, fixtureMemo({ priceUsd: 0.22 })).length === 0,
  )
  // First check WITH a sell event: the sell alert fires.
  const firstSell = deriveAlerts(null, fixtureMemo({ sellWatch: fixtureSellWatch(false) }))
  check('first check: sell event raises one alert', firstSell.length === 1 && firstSell[0].kind === 'sell')
  check('single big sell is yellow, not red', firstSell[0].severity === 'yellow')
  const coordinated = deriveAlerts(null, fixtureMemo({ sellWatch: fixtureSellWatch(true) }))
  check('coordinated sell is red', coordinated.length === 1 && coordinated[0].severity === 'red')
  // Price thresholds.
  check(
    'price +6% raises a price alert',
    deriveAlerts(prevRecord, fixtureMemo({ priceUsd: 0.212 })).some((a) => a.kind === 'price'),
  )
  check(
    'price +3% raises no alert',
    deriveAlerts(prevRecord, fixtureMemo({ priceUsd: 0.206 })).length === 0,
  )
  // Reserve thresholds.
  const reserveDown = deriveAlerts(prevRecord, fixtureMemo({ reserveUsd: 880_000 }))
  check(
    'reserve -12% raises a red reserve alert',
    reserveDown.some((a) => a.kind === 'reserve' && a.severity === 'red'),
  )
  const reserveUp = deriveAlerts(prevRecord, fixtureMemo({ reserveUsd: 1_120_000 }))
  check(
    'reserve +12% raises a yellow reserve alert',
    reserveUp.some((a) => a.kind === 'reserve' && a.severity === 'yellow'),
  )
  check(
    'reserve -5% raises no alert',
    deriveAlerts(prevRecord, fixtureMemo({ reserveUsd: 950_000 })).length === 0,
  )
  // Red flags.
  check(
    'red flags 0 → 1 raises a flags alert',
    deriveAlerts(prevRecord, fixtureMemo({ redFlags: 1 })).some((a) => a.kind === 'flags'),
  )
  // No change → no alerts.
  check(
    'identical memo raises no alerts',
    deriveAlerts(prevRecord, fixtureMemo({})).length === 0,
  )
  // buildCheckRecord roundtrip through the state validator is covered in [2];
  // here the record itself must carry the memo's numbers.
  const record = buildCheckRecord(fixtureMemo({ priceUsd: 0.21, reserveUsd: 900_000, redFlags: 2 }))
  check(
    'buildCheckRecord carries price/reserve/redFlags',
    record.priceUsd === 0.21 && record.reserveUsd === 900_000 && record.redFlags === 2,
  )

  // --- [5] parseScheduledAlertsFile --------------------------------------------
  console.log('\n[5] parseScheduledAlertsFile')
  const parsed = parseScheduledAlertsFile(fixtureScheduledFile())
  check('valid scheduled file parses', parsed !== null)
  check('parsed file keeps runUrl', parsed?.runUrl?.includes('actions/runs/123456789') === true)
  check('parsed file keeps the alert', parsed?.alerts.length === 1)
  check(
    'bad version → null',
    parseScheduledAlertsFile({ ...fixtureScheduledFile(), version: 2 }) === null,
  )
  check(
    'bad generatedAt → null',
    parseScheduledAlertsFile({ ...fixtureScheduledFile(), generatedAt: 'junk' }) === null,
  )
  check(
    'bad alert entry → null',
    parseScheduledAlertsFile({
      ...fixtureScheduledFile(),
      alerts: [{ ...fixtureScheduledFile().alerts[0], kind: 'explode' }],
    }) === null,
  )
  check('null input → null', parseScheduledAlertsFile(null) === null)
  check('corrupt JSON-shaped input → null', parseScheduledAlertsFile('not an object') === null)

  // --- [5b] Failure reason + retry classification ------------------------------
  // Regression (12 Des 2026): bob failed in Actions with the generic
  // "Pemeriksaan gagal." because a >200-char error message was replaced
  // wholesale. The reason must keep the real message, truncated.
  console.log('\n[5b] Failure reason + retry classification')
  const longReason = watchErrorReason(new Error('x'.repeat(300)), 'fallback')
  check('long error message is truncated to 200 chars', longReason.length === 200)
  check(
    'short error message is kept verbatim',
    watchErrorReason(new Error('Batas rate CoinGecko tercapai (HTTP 429)'), 'fallback') ===
      'Batas rate CoinGecko tercapai (HTTP 429)',
  )
  check('non-Error falls back', watchErrorReason('nope', 'fallback') === 'fallback')
  check(
    'key header pattern is redacted from the reason',
    !watchErrorReason(new Error('x-cg-pro-api-key: abc123secret failed'), 'fallback').includes(
      'abc123secret',
    ),
  )
  check('empty message falls back', watchErrorReason(new Error(''), 'fallback') === 'fallback')
  check(
    '429 is retryable',
    isRetryableWatchError(new ApiError('rate_limited', 'HTTP 429', 429)) === true,
  )
  check(
    'timeout is retryable',
    isRetryableWatchError(new ApiError('timeout', 'timeout')) === true,
  )
  check(
    '404 is not retryable',
    isRetryableWatchError(new ApiError('not_found', 'HTTP 404', 404)) === false,
  )
  check('plain Error is not retryable', isRetryableWatchError(new Error('boom')) === false)

  // --- [6] Workflow file --------------------------------------------------------
  console.log('\n[6] Workflow file')
  const workflowPath = join(ROOT, '.github', 'workflows', 'watch-check.yml')
  check('workflow file exists', existsSync(workflowPath))
  const workflow = existsSync(workflowPath) ? readFileSync(workflowPath, 'utf-8') : ''
  check('workflow has the hourly cron', workflow.includes("cron: '17 * * * *'"))
  check('workflow has workflow_dispatch', workflow.includes('workflow_dispatch'))
  check('workflow runs npm run watch:check', workflow.includes('npm run watch:check'))
  check('workflow has contents: write', workflow.includes('contents: write'))
  check('workflow checks out the repo', workflow.includes('actions/checkout@v4'))
  check('workflow sets up Node 24', workflow.includes("node-version: '24'"))
  check('workflow installs with npm ci', workflow.includes('npm ci'))
  check('workflow serializes runs (concurrency)', workflow.includes('concurrency:'))
  check(
    'key is referenced only as a secret, never a value',
    workflow.includes('${{ secrets.COINGECKO_API_KEY }}') &&
      !/COINGECKO_API_KEY:\s*[^$\s{]/.test(workflow),
  )
  check('workflow contains no key-like value', !/x-cg-pro-api-key/i.test(workflow))

  // --- [7] WatchlistPanel SSR with scheduled alerts -----------------------------
  console.log('\n[7] WatchlistPanel SSR — scheduled section')
  const withScheduled = renderToStaticMarkup(
    <WatchlistPanel {...emptyPanelProps()} scheduled={fixtureScheduledFile()} />,
  )
  check('scheduled section has its heading', withScheduled.includes('<h3>Peringatan terjadwal server</h3>'))
  check('scheduled section says hourly', withScheduled.includes('Diperiksa setiap jam'))
  check('scheduled section shows the alert message', withScheduled.includes('harga bergerak +6,00%'))
  check('scheduled section links the run', withScheduled.includes('Lihat run'))
  check('scheduled section notes the keyless scope', withScheduled.includes('Tanpa key API'))
  check('scheduled section shows token status', withScheduled.includes('sudah diperiksa'))
  const withoutScheduled = renderToStaticMarkup(
    <WatchlistPanel {...emptyPanelProps()} scheduled={null} />,
  )
  check(
    'scheduled section stays hidden when scheduled is null',
    !withoutScheduled.includes('<h3>Peringatan terjadwal server</h3>'),
  )

  // --- [8] Live mode -------------------------------------------------------------
  if (LIVE) {
    console.log('\n[8] Live mode — runWatchCheck against the real keyless APIs')
    const dir = mkdtempSync(join(tmpdir(), 'phase12-live-'))
    const liveWatchlist = join(dir, 'watchlist.json')
    const liveState = join(dir, 'watch-state.json')
    const liveAlerts = join(dir, 'watch-alerts.json')
    writeFileSync(
      liveWatchlist,
      JSON.stringify({
        version: 1,
        tokens: [
          { mint: JUP, ticker: 'JUP', name: 'Jupiter' },
          { mint: BOB, ticker: 'bob', name: 'bob' },
        ],
      }),
      'utf-8',
    )
    const result = await runWatchCheck({
      watchlistPath: liveWatchlist,
      statePath: liveState,
      alertsPath: liveAlerts,
      delayMs: 3000,
    })
    check('live run completes with at least one token OK', result.ok === true)
    check('live run is keyless (no key in env)', result.keyMode === 'keyless')
    check('live run covers both demo tokens', result.tokens.length === 2)
    for (const t of result.tokens) {
      check(
        `live token ${t.ticker ?? t.mint.slice(0, 8)} has a well-formed status`,
        (t.status === 'ok' || t.status === 'failed') &&
          (t.status === 'ok' ? t.reason === null : typeof t.reason === 'string'),
      )
    }
    check('live run writes the state file', existsSync(liveState))
    check('live run writes the alerts file', existsSync(liveAlerts))
    const parsedLive = parseScheduledAlertsFile(
      JSON.parse(readFileSync(liveAlerts, 'utf-8')) as unknown,
    )
    check('live alerts file parses', parsedLive !== null)
    check('live alerts file lists both tokens', parsedLive?.tokens.length === 2)
    const liveStateLoaded = loadWatchState(liveState)
    const okMints = result.tokens.filter((t) => t.status === 'ok').map((t) => t.mint)
    check(
      'live state file has a check record per OK token',
      okMints.every((m) => liveStateLoaded.tokens[m]?.check !== undefined),
    )
    check('live run produces an array of fresh alerts', Array.isArray(result.freshAlerts))
    console.log(
      `  live: ${result.tokens.map((t) => `${t.ticker}:${t.status}`).join(', ')} · ${result.freshAlerts.length} fresh alerts`,
    )
  }

  console.log(`\nphase12: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    console.log(`failures: ${failures.join(', ')}`)
    process.exit(1)
  }
}

await main()
