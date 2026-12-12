/**
 * Fase 12 verification target + scheduled runner: real autonomy via a
 * scheduled GitHub Action (SPEC §2.5.2).
 *
 * The Fase 10 watchlist was honest but client-side only: checks ran while
 * the app was open in the user's browser, so nothing watched while the
 * user slept — the owner rightly called it half a gimmick. This script
 * closes that gap for real: it checks the DEMO watchlist stored in the
 * repo (`data/watchlist.json` — JUP + bob, the tokens judges will see),
 * diffs against the committed state (`data/watch-state.json`), and writes
 * alerts to `public/watch-alerts.json`, which the app reads and shows as
 * "Peringatan terjadwal server".
 *
 * Why a repo-stored watchlist (and not per-user localStorage): the Action
 * runs on GitHub's servers, which cannot see any browser's localStorage.
 * A shared, committed watchlist is the only thing a scheduled job can
 * check without a new account, a new secret, or a paid store — and it is
 * exactly what the demo needs. Per-browser watchlists (Fase 10) keep
 * working client-side, unchanged.
 *
 * Cost: the repo is public, so GitHub Actions minutes are free. No new
 * account, no new secret. The script runs keyless by default
 * (Demo/GeckoTerminal, no key): scheduled alerts then cover price,
 * reserve and flags — holder/Sell Watch need the Analyst key, which is
 * why the script also reads COINGECKO_API_KEY from the environment when
 * present (in Actions: an optional repo secret of that name, added
 * manually in Fase 9 — never written here, never asked for in chat).
 * The memo built per token is the lightweight one (SPEC §2.5.2): full
 * deterministic memo, no Gemini call, so an hourly run never burns the
 * thin free-tier LLM quota.
 *
 * Behaviour on failure (never crash the run on one bad token):
 *   - A retryable upstream failure (HTTP 429 / timeout — keyless Demo
 *     budget is per-IP and GitHub runner IPs are shared) is retried up
 *     to twice with backoff (20s, then 40s) inside the same run, with
 *     a 10s pause between tokens.
 *   - One token still failing is recorded per-token (status 'failed' +
 *     the real error reason, truncated to 200 chars) and the run
 *     continues with the rest.
 *   - The run exits 0 when at least one token was checked OK; it exits
 *     1 only when ALL tokens failed or the watchlist itself is unusable.
 *   - A first check for a token only alerts on Sell Watch events (the
 *     deriveAlerts rule — price/reserve/flags have no baseline yet);
 *     keyless, Sell Watch is unavailable, so a first run correctly
 *     produces zero alerts and only writes baselines.
 *   - No change → NO alert. The state file's baseline moves every run,
 *     so a 5% move fires once, not every hour.
 *
 * Usage:
 *   npm run watch:check            # check data/watchlist.json, write
 *                                  # data/watch-state.json + public/watch-alerts.json
 *   WATCHLIST_PATH=... WATCH_STATE_PATH=... WATCH_ALERTS_PATH=... npm run watch:check
 *   WATCH_DRY_RUN=1 npm run watch:check   # compute, do not write files
 *
 * Exit code 0 = at least one token checked OK; 1 = all failed / bad input.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { resolveToken } from '../api/_resolve.ts'
import { fetchTokenBundle } from '../api/_pipeline.ts'
import { ApiError, createSources, type SourceSet } from '../api/_coingecko.ts'
import { SourceLog } from '../api/_evidence.ts'
import { knownSecrets, sanitizeErrorMessage } from '../api/_security.ts'
import { validateSnapshot, type HolderSnapshot } from '../api/_snapshot.ts'
import { diffSellWatch } from '../api/_sellwatch.ts'
import { computeFlags } from '../api/_flags.ts'
import { renderMemo } from '../api/_memo.ts'
import {
  checkMintOnChain,
  type RpcConnection,
  type RpcMintCheck,
} from '../api/_solana.ts'
import {
  buildCheckRecord,
  deriveAlerts,
  MAX_ALERTS,
  type WatchAlert,
  type WatchCheckRecord,
} from '../src/lib/watchlist.ts'
import type { Trade } from '../api/_types.ts'

// Minute :17, not :00 — GitHub drops/delays scheduled runs at the top
// of the hour under load (verified 12 Des 2026: 8+ hourly runs at :00
// never fired; the pipeline itself was green via workflow_dispatch).
// Keep in sync with .github/workflows/watch-check.yml.
export const WATCH_SCHEDULE_CRON = '17 * * * *'
export const WATCH_WORKFLOW_PATH = '.github/workflows/watch-check.yml'

/** One entry of the demo watchlist stored in the repo. */
export interface DemoWatchedToken {
  mint: string
  ticker: string | null
  name: string | null
}

/** Per-token server state, committed in `data/watch-state.json`. */
export interface WatchStateEntry {
  check: WatchCheckRecord
  snapshot: HolderSnapshot | null
}

export interface WatchState {
  version: 1
  updatedAt: string
  tokens: Record<string, WatchStateEntry>
}

/** One token's outcome in a scheduled run. */
export interface WatchCheckTokenResult {
  mint: string
  ticker: string | null
  checkedAt: string
  status: 'ok' | 'failed'
  reason: string | null
}

/** The alerts file the app reads (`public/watch-alerts.json`). */
export interface ScheduledAlertsFile {
  version: 1
  generatedAt: string
  schedule: 'hourly'
  scheduleCron: string
  source: 'github-actions' | 'local'
  workflow: string
  runId: string | null
  runUrl: string | null
  keyMode: 'keyless' | 'pro'
  tokens: WatchCheckTokenResult[]
  alerts: WatchAlert[]
}

export interface WatchCheckRunResult {
  ok: boolean
  generatedAt: string
  source: 'github-actions' | 'local'
  keyMode: 'keyless' | 'pro'
  tokens: WatchCheckTokenResult[]
  freshAlerts: WatchAlert[]
  state: WatchState
}

export interface RunWatchCheckOptions {
  watchlistPath: string
  statePath: string
  alertsPath: string
  /** Injectable for tests: `undefined` (default) builds the real sources
   * from env (Pro when COINGECKO_API_KEY is set, else Demo + GT). */
  sources?: SourceSet
  /** Injectable for tests: `undefined` (default) uses the real public
   * Solana RPC; `null` skips the onchain check (offline tests). */
  rpc?: RpcConnection | null
  /** Delay between tokens (ms) — Demo rate-limit safety. Default 10000:
   * keyless Demo budget is per-IP and GitHub runner IPs are shared, so
   * back-to-back token checks can exhaust the minute budget (bob failed
   * consistently in Actions while JUP, checked first, passed). */
  delayMs?: number
  /** Base backoff (ms) before retrying a token whose check failed with
   * a retryable error (HTTP 429 / timeout). Retries wait backoff, then
   * 2×backoff. Default 20000 — an hourly run has time to spare. */
  retryBackoffMs?: number
  /** Compute everything but write no files. */
  dryRun?: boolean
  /** Clock override for tests. */
  now?: () => string
}

const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

/**
 * Short failure reason for the alerts file / UI: the real error message,
 * truncated to 200 chars — never replaced by a generic text, so a failed
 * scheduled check stays diagnosable from the committed alerts file.
 * Safe to surface: the CoinGecko key travels in a request header
 * (`x-cg-pro-api-key`, api/_coingecko.ts), never in a URL, and error
 * messages are built from status + upstream response body only. As
 * defense-in-depth the message still passes through
 * sanitizeErrorMessage with the process's known secrets before it is
 * truncated and committed to the alerts file.
 */
export function watchErrorReason(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.length > 0) {
    return sanitizeErrorMessage(err.message, knownSecrets()).slice(0, 200)
  }
  return fallback
}

/** Retryable upstream failure (HTTP 429 / timeout) — worth a backoff
 * retry inside the same hourly run; anything else fails the token. */
export function isRetryableWatchError(err: unknown): boolean {
  return err instanceof ApiError && err.retryable
}

function runSource(): 'github-actions' | 'local' {
  return process.env.GITHUB_ACTIONS === 'true' ? 'github-actions' : 'local'
}

function runUrl(): { runId: string | null; runUrl: string | null } {
  const repo = process.env.GITHUB_REPOSITORY
  const runId = process.env.GITHUB_RUN_ID
  if (repo && runId) {
    return { runId, runUrl: `https://github.com/${repo}/actions/runs/${runId}` }
  }
  return { runId: null, runUrl: null }
}

function readJsonFile(path: string): unknown {
  return JSON.parse(readFileSync(path, 'utf-8')) as unknown
}

function writeJsonFile(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf-8')
}

/** Validate the demo watchlist file. Returns the tokens, or throws with
 * a short reason when the file is unusable (the run must fail then). */
export function loadDemoWatchlist(path: string): DemoWatchedToken[] {
  let raw: unknown
  try {
    raw = readJsonFile(path)
  } catch {
    throw new Error(`Tidak dapat membaca watchlist demo: ${path}`)
  }
  if (!isRecord(raw) || !Array.isArray(raw.tokens) || raw.tokens.length === 0) {
    throw new Error('Watchlist demo tidak valid: butuh array "tokens" yang tidak kosong.')
  }
  const out: DemoWatchedToken[] = []
  const seen = new Set<string>()
  for (const entry of raw.tokens) {
    if (!isRecord(entry)) throw new Error('Watchlist demo tidak valid: entri token bukan objek.')
    if (typeof entry.mint !== 'string' || !BASE58_MINT.test(entry.mint)) {
      throw new Error('Watchlist demo tidak valid: ada alamat mint yang tidak valid.')
    }
    if (seen.has(entry.mint)) throw new Error('Watchlist demo tidak valid: mint ganda.')
    seen.add(entry.mint)
    out.push({
      mint: entry.mint,
      ticker: typeof entry.ticker === 'string' ? entry.ticker : null,
      name: typeof entry.name === 'string' ? entry.name : null,
    })
  }
  return out
}

/** Validate one stored check record. Corrupt → null (no baseline). */
export function validateCheckRecord(raw: unknown, mint: string): WatchCheckRecord | null {
  try {
    if (!isRecord(raw)) return null
    if (raw.mint !== mint) return null
    if (typeof raw.checkedAt !== 'string' || Number.isNaN(Date.parse(raw.checkedAt))) return null
    const priceUsd =
      raw.priceUsd === null
        ? null
        : typeof raw.priceUsd === 'number' && Number.isFinite(raw.priceUsd)
          ? raw.priceUsd
          : undefined
    const reserveUsd =
      raw.reserveUsd === null
        ? null
        : typeof raw.reserveUsd === 'number' && Number.isFinite(raw.reserveUsd)
          ? raw.reserveUsd
          : undefined
    if (priceUsd === undefined || reserveUsd === undefined) return null
    if (typeof raw.redFlags !== 'number' || !Number.isInteger(raw.redFlags) || raw.redFlags < 0) {
      return null
    }
    return { mint, checkedAt: raw.checkedAt, priceUsd, reserveUsd, redFlags: raw.redFlags }
  } catch {
    return null
  }
}

/** Load the committed state file. Missing/corrupt → empty state. */
export function loadWatchState(path: string): WatchState {
  const empty: WatchState = { version: 1, updatedAt: '', tokens: {} }
  let raw: unknown
  try {
    raw = readJsonFile(path)
  } catch {
    return empty
  }
  if (!isRecord(raw) || !isRecord(raw.tokens)) return empty
  const tokens: Record<string, WatchStateEntry> = {}
  for (const [mint, entry] of Object.entries(raw.tokens)) {
    if (!BASE58_MINT.test(mint) || !isRecord(entry)) continue
    const check = validateCheckRecord(entry.check, mint)
    if (check === null) continue
    const snapshot = validateSnapshot(entry.snapshot, mint)
    tokens[mint] = { check, snapshot }
  }
  return { version: 1, updatedAt: '', tokens }
}

/** Validate one stored alert (same field rules as the client's loadAlerts). */
export function validateScheduledAlert(entry: unknown): WatchAlert | null {
  if (!isRecord(entry)) return null
  if (typeof entry.id !== 'string' || typeof entry.mint !== 'string') return null
  if (!BASE58_MINT.test(entry.mint)) return null
  if (typeof entry.checkedAt !== 'string' || Number.isNaN(Date.parse(entry.checkedAt))) return null
  if (entry.kind !== 'sell' && entry.kind !== 'price' && entry.kind !== 'reserve' && entry.kind !== 'flags') {
    return null
  }
  if (entry.severity !== 'red' && entry.severity !== 'yellow' && entry.severity !== 'info') {
    return null
  }
  if (typeof entry.message !== 'string') return null
  return {
    id: entry.id,
    mint: entry.mint,
    ticker: typeof entry.ticker === 'string' ? entry.ticker : null,
    checkedAt: entry.checkedAt,
    kind: entry.kind,
    severity: entry.severity,
    message: entry.message,
    detail: typeof entry.detail === 'string' ? entry.detail : null,
  }
}

/** Load the existing alerts file. Missing/corrupt → empty alerts. */
export function loadScheduledAlertsFile(path: string): WatchAlert[] {
  let raw: unknown
  try {
    raw = readJsonFile(path)
  } catch {
    return []
  }
  if (!isRecord(raw) || !Array.isArray(raw.alerts)) return []
  const out: WatchAlert[] = []
  for (const entry of raw.alerts) {
    const a = validateScheduledAlert(entry)
    if (a !== null) out.push(a)
  }
  return out
}

/** The RPC check, mirroring api/dd.ts: real public RPC by default, a
 * skip-check object when rpc === null, a 'failed' object on transport
 * failure. Never throws. */
async function checkMint(
  mint: string,
  rpc: RpcConnection | null | undefined,
): Promise<RpcMintCheck> {
  if (rpc === null) {
    return {
      status: 'unavailable',
      reason: 'Pemeriksaan onchain tidak dijalankan dalam mode ini.',
      program: null,
      mintAuthority: null,
      freezeAuthority: null,
      extensions: [],
      fetchedAt: new Date().toISOString(),
    }
  }
  try {
    return await checkMintOnChain(mint, rpc ?? undefined)
  } catch (err) {
    return {
      status: 'failed',
      reason: watchErrorReason(err, 'Pemeriksaan onchain gagal.'),
      program: null,
      mintAuthority: null,
      freezeAuthority: null,
      extensions: [],
      fetchedAt: new Date().toISOString(),
    }
  }
}

/** One token-check attempt's outcome; state/alerts apply only on success. */
interface TokenAttemptOutcome {
  result: WatchCheckTokenResult
  fresh: WatchAlert[]
  entry: WatchStateEntry | null
}

/**
 * Check one demo-watchlist token once. Throws on fetch/resolve transport
 * failure (the caller retries retryable errors with backoff); an
 * unresolved mint is a recorded failure, not a throw — retrying seconds
 * later cannot change ambiguity or indexing.
 */
async function checkOneToken(
  t: DemoWatchedToken,
  checkedAt: string,
  sources: SourceSet,
  state: WatchState,
  rpc: RpcConnection | null | undefined,
): Promise<TokenAttemptOutcome> {
  const sourceLog = new SourceLog()
  const resolved = await resolveToken(t.mint, sources, sourceLog)
  if (resolved.status !== 'resolved') {
    return {
      result: {
        mint: t.mint,
        ticker: t.ticker,
        checkedAt,
        status: 'failed',
        reason:
          resolved.status === 'ambiguous'
            ? 'Alamat mint cocok dengan beberapa token.'
            : 'Token tidak ditemukan atau belum terindeks.',
      },
      fresh: [],
      entry: null,
    }
  }
  const prevEntry = state.tokens[t.mint]
  const prevSnapshot =
    prevEntry?.snapshot != null ? validateSnapshot(prevEntry.snapshot, t.mint) : null
  const prevRecord = prevEntry?.check ?? null

  const bundle = await fetchTokenBundle(resolved, sources, sourceLog)

  // Sell Watch trade confirmation (SPEC §2.5.1): only when a previous
  // snapshot exists. Keyless the trades call fails (Demo/GT have no
  // trades) — events stay "indikasi penjualan", exactly as in the
  // on-demand memo.
  let trades: Trade[] = []
  if (prevSnapshot) {
    try {
      trades = await sources.pro.tokenTrades(t.mint)
    } catch {
      trades = []
    }
  }
  bundle.sources = sourceLog.entries
  const sellWatch = diffSellWatch(prevSnapshot, bundle, trades)

  const rpcCheck = await checkMint(t.mint, rpc)
  bundle.sources = sourceLog.entries

  const flags = computeFlags(bundle, sellWatch, rpcCheck)
  // Lightweight by construction: renderMemo is deterministic and the
  // LLM synthesis step (api/dd.ts) is simply never called — no Gemini
  // call per token, so an hourly run never burns the free-tier quota.
  const memo = renderMemo(bundle, flags, sellWatch, rpcCheck)

  return {
    result: { mint: t.mint, ticker: t.ticker, checkedAt, status: 'ok', reason: null },
    fresh: deriveAlerts(prevRecord, memo),
    entry: { check: buildCheckRecord(memo), snapshot: memo.snapshot },
  }
}

/**
 * One scheduled run: check every token in the demo watchlist, diff
 * against the committed state, return the fresh alerts + new state.
 * Writes the state + alerts files unless dryRun is set. Never throws
 * on a per-token failure — that is recorded in the token result.
 */
export async function runWatchCheck(opts: RunWatchCheckOptions): Promise<WatchCheckRunResult> {
  const now = opts.now ?? (() => new Date().toISOString())
  const generatedAt = now()
  const sources = opts.sources ?? createSources()
  const keyMode = sources.hasProKey ? 'pro' : 'keyless'
  const tokens = loadDemoWatchlist(opts.watchlistPath)
  const state = loadWatchState(opts.statePath)
  const existingAlerts = loadScheduledAlertsFile(opts.alertsPath)

  const results: WatchCheckTokenResult[] = []
  const freshAlerts: WatchAlert[] = []

  const delayMs = opts.delayMs ?? 10000
  const retryBackoffMs = opts.retryBackoffMs ?? 20000
  const MAX_TOKEN_RETRIES = 2

  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i]
    if (i > 0 && delayMs > 0) {
      await sleep(delayMs)
    }
    const checkedAt = now()
    // One token, with backoff retries on retryable upstream failures
    // (429/timeout): keyless Demo budget is per-IP and runner IPs are
    // shared, so a token can fail purely on rate limit while the next
    // minute would pass. State/alerts are applied only on success, so
    // a retry never duplicates an alert.
    let outcome: TokenAttemptOutcome | null = null
    for (let attempt = 0; attempt <= MAX_TOKEN_RETRIES; attempt += 1) {
      try {
        outcome = await checkOneToken(t, checkedAt, sources, state, opts.rpc)
        break
      } catch (err) {
        if (!isRetryableWatchError(err) || attempt === MAX_TOKEN_RETRIES) {
          // One token failing never aborts the rest — the failure is
          // recorded in the alerts file so the next run (and the UI)
          // show it honestly, with the real (truncated) reason.
          outcome = {
            result: {
              mint: t.mint,
              ticker: t.ticker,
              checkedAt,
              status: 'failed',
              reason: watchErrorReason(err, 'Pemeriksaan gagal.'),
            },
            fresh: [],
            entry: null,
          }
          break
        }
        await sleep(retryBackoffMs * 2 ** attempt)
      }
    }
    if (outcome === null) continue // unreachable: loop always sets outcome
    freshAlerts.push(...outcome.fresh)
    if (outcome.entry !== null) state.tokens[t.mint] = outcome.entry
    results.push(outcome.result)
  }

  const ok = results.some((r) => r.status === 'ok')
  state.updatedAt = generatedAt
  const allAlerts = [...freshAlerts, ...existingAlerts].slice(0, MAX_ALERTS)
  const { runId, runUrl: url } = runUrl()
  const alertsFile: ScheduledAlertsFile = {
    version: 1,
    generatedAt,
    schedule: 'hourly',
    scheduleCron: WATCH_SCHEDULE_CRON,
    source: runSource(),
    workflow: WATCH_WORKFLOW_PATH,
    runId,
    runUrl: url,
    keyMode,
    tokens: results,
    alerts: allAlerts,
  }

  if (!opts.dryRun) {
    writeJsonFile(opts.statePath, state)
    writeJsonFile(opts.alertsPath, alertsFile)
  }

  return {
    ok,
    generatedAt,
    source: alertsFile.source,
    keyMode,
    tokens: results,
    freshAlerts,
    state,
  }
}

// --- CLI entry point ---------------------------------------------------------

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href

if (isMain) {
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const watchlistPath =
    process.env.WATCHLIST_PATH ?? join(root, 'data', 'watchlist.json')
  const statePath =
    process.env.WATCH_STATE_PATH ?? join(root, 'data', 'watch-state.json')
  const alertsPath =
    process.env.WATCH_ALERTS_PATH ?? join(root, 'public', 'watch-alerts.json')
  const dryRun = process.env.WATCH_DRY_RUN === '1'
  try {
    const result = await runWatchCheck({
      watchlistPath,
      statePath,
      alertsPath,
      dryRun,
    })
    for (const t of result.tokens) {
      console.log(
        `  ${t.status === 'ok' ? 'OK  ' : 'FAIL'} ${t.ticker ?? t.mint.slice(0, 8)} — ${t.status}${t.reason ? ` (${t.reason})` : ''}`,
      )
    }
    console.log(
      `  ${result.freshAlerts.length} peringatan baru · mode ${result.keyMode} · sumber ${result.source}${dryRun ? ' · dry-run (tidak menulis file)' : ''}`,
    )
    if (!result.ok) {
      console.error('Semua token gagal diperiksa — tidak ada yang bisa dicatat.')
      process.exit(1)
    }
  } catch (err) {
    console.error(
      `Pemeriksaan terjadwal gagal: ${err instanceof Error ? err.message : 'kesalahan tak terduga'}`,
    )
    process.exit(1)
  }
}
