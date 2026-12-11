/**
 * Watchlist — pemantauan token otonom (SPEC §2.5.2, Fase 10).
 *
 * The autonomy gap the rank-1 comparison found: the product was purely
 * on-demand — a memo only existed when the user asked for it, and Sell
 * Watch only diffed when the user refreshed. The watchlist closes that
 * gap on the client: the user saves tokens to watch, the app re-checks
 * them (on open, and on "Periksa ulang semua"), and every change worth
 * acting on lands in an alert history.
 *
 * HONEST SCOPE (SPEC §2.5.2): this is client-side autonomy. Checks run
 * while the app is open in this browser — there is no server-side
 * scheduled check in v1 (Vercel Cron on Hobby is once a day at most, and
 * there is no free persistent shared store for per-user watchlists on
 * the current stack). The UI says so plainly; nothing claims a server
 * cron that does not exist.
 *
 * Storage (all localStorage, all per-browser):
 *   - `dd-watchlist`            — WatchedToken[] (the list)
 *   - `dd-watch-checks`         — Record<mint, WatchCheckRecord> (last
 *                                 observed state per token, the baseline
 *                                 for the next diff)
 *   - `dd-watch-alerts`         — WatchAlert[], newest first, capped
 *   - `dd-watch-last-auto-check` — ISO timestamp of the last automatic
 *                                 check (guards the on-open check)
 *
 * The Sell Watch snapshot itself is NOT stored here — it already lives
 * under `dd-snapshot-<mint>` (SPEC §2.5.1, Fase 3) and is sent back as
 * `previousSnapshot` on every re-check, so sell events come from the
 * memo's own Sell Watch diff, not from a second implementation.
 */
import type { MemoDocument } from './memo-types.ts'

/** Maximum tokens on one browser's watchlist (product rule). */
export const MAX_WATCHED_TOKENS = 10
/** Price move since the last check that raises an alert (product rule). */
export const PRICE_ALERT_PCT = 5
/** Pool reserve move since the last check that raises an alert. */
export const RESERVE_ALERT_PCT = 10
/** Minimum gap between automatic on-open checks. */
export const AUTO_CHECK_MIN_INTERVAL_MS = 5 * 60_000
/** Alert history cap (newest kept). */
export const MAX_ALERTS = 100

export const WATCHLIST_KEY = 'dd-watchlist'
export const WATCH_CHECKS_KEY = 'dd-watch-checks'
export const WATCH_ALERTS_KEY = 'dd-watch-alerts'
export const WATCH_LAST_AUTO_CHECK_KEY = 'dd-watch-last-auto-check'

const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

export function isValidMint(mint: string): boolean {
  return BASE58_MINT.test(mint)
}

export interface WatchedToken {
  mint: string
  ticker: string | null
  name: string | null
  addedAt: string
}

/** Last observed state of one watched token — the baseline for diffs. */
export interface WatchCheckRecord {
  mint: string
  checkedAt: string
  priceUsd: number | null
  reserveUsd: number | null
  redFlags: number
}

export type WatchAlertKind = 'sell' | 'price' | 'reserve' | 'flags'
export type WatchAlertSeverity = 'red' | 'yellow' | 'info'

export interface WatchAlert {
  id: string
  mint: string
  ticker: string | null
  checkedAt: string
  kind: WatchAlertKind
  severity: WatchAlertSeverity
  message: string
  detail: string | null
}

// --- localStorage helpers (never throw; corrupt data → empty defaults) ------
// `globalThis.localStorage` (not `window.localStorage`) so the same code
// works in the browser and in Node tests that install a stub on globalThis.
function getStorage(): {
  getItem: (k: string) => string | null
  setItem: (k: string, v: string) => void
} | null {
  try {
    const ls = (globalThis as unknown as { localStorage?: unknown }).localStorage
    if (
      ls !== null &&
      typeof ls === 'object' &&
      typeof (ls as { getItem?: unknown }).getItem === 'function' &&
      typeof (ls as { setItem?: unknown }).setItem === 'function'
    ) {
      return ls as {
        getItem: (k: string) => string | null
        setItem: (k: string, v: string) => void
      }
    }
    return null
  } catch {
    return null
  }
}

function readJson<T>(key: string, fallback: T): T {
  try {
    const storage = getStorage()
    if (storage === null) return fallback
    const raw = storage.getItem(key)
    if (raw === null) return fallback
    return JSON.parse(raw) as T
  } catch {
    return fallback
  }
}

function writeJson(key: string, value: unknown): void {
  try {
    const storage = getStorage()
    if (storage === null) return
    storage.setItem(key, JSON.stringify(value))
  } catch {
    // localStorage unavailable (private mode, quota) — the watchlist
    // simply does not persist. Not a memo failure.
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function loadWatchlistRaw(): unknown {
  return readJson<unknown>(WATCHLIST_KEY, [])
}

export function loadWatchlist(): WatchedToken[] {
  const raw = loadWatchlistRaw()
  if (!Array.isArray(raw)) return []
  const out: WatchedToken[] = []
  for (const entry of raw) {
    if (!isRecord(entry)) continue
    if (typeof entry.mint !== 'string' || !isValidMint(entry.mint)) continue
    if (typeof entry.addedAt !== 'string' || Number.isNaN(Date.parse(entry.addedAt))) continue
    out.push({
      mint: entry.mint,
      ticker: typeof entry.ticker === 'string' ? entry.ticker : null,
      name: typeof entry.name === 'string' ? entry.name : null,
      addedAt: entry.addedAt,
    })
  }
  return out
}

export function saveWatchlist(tokens: WatchedToken[]): void {
  writeJson(WATCHLIST_KEY, tokens)
}

export type AddTokenResult =
  | { ok: true; tokens: WatchedToken[] }
  | { ok: false; reason: string }

export function addWatchedToken(
  tokens: WatchedToken[],
  mint: string,
  ticker: string | null,
  name: string | null,
): AddTokenResult {
  if (!isValidMint(mint)) {
    return { ok: false, reason: 'Alamat mint Solana tidak valid.' }
  }
  if (tokens.some((t) => t.mint === mint)) {
    return { ok: false, reason: 'Token ini sudah ada di Watchlist.' }
  }
  if (tokens.length >= MAX_WATCHED_TOKENS) {
    return {
      ok: false,
      reason: `Watchlist penuh — maksimal ${MAX_WATCHED_TOKENS} token.`,
    }
  }
  const next = [
    ...tokens,
    { mint, ticker, name, addedAt: new Date().toISOString() },
  ]
  return { ok: true, tokens: next }
}

export function removeWatchedToken(tokens: WatchedToken[], mint: string): WatchedToken[] {
  return tokens.filter((t) => t.mint !== mint)
}

export function loadCheckRecords(): Record<string, WatchCheckRecord> {
  const raw = readJson<unknown>(WATCH_CHECKS_KEY, {})
  if (!isRecord(raw)) return {}
  const out: Record<string, WatchCheckRecord> = {}
  for (const [mint, entry] of Object.entries(raw)) {
    if (!isValidMint(mint) || !isRecord(entry)) continue
    if (typeof entry.checkedAt !== 'string' || Number.isNaN(Date.parse(entry.checkedAt))) continue
    const priceUsd =
      entry.priceUsd === null ? null : typeof entry.priceUsd === 'number' && Number.isFinite(entry.priceUsd) ? entry.priceUsd : undefined
    const reserveUsd =
      entry.reserveUsd === null ? null : typeof entry.reserveUsd === 'number' && Number.isFinite(entry.reserveUsd) ? entry.reserveUsd : undefined
    if (priceUsd === undefined || reserveUsd === undefined) continue
    if (typeof entry.redFlags !== 'number' || !Number.isInteger(entry.redFlags) || entry.redFlags < 0) continue
    out[mint] = { mint, checkedAt: entry.checkedAt, priceUsd, reserveUsd, redFlags: entry.redFlags }
  }
  return out
}

export function saveCheckRecord(record: WatchCheckRecord): void {
  const records = loadCheckRecords()
  records[record.mint] = record
  writeJson(WATCH_CHECKS_KEY, records)
}

export function buildCheckRecord(memo: MemoDocument): WatchCheckRecord {
  return {
    mint: memo.token.mint,
    checkedAt: memo.fetchedAt,
    priceUsd: memo.watch.priceUsd,
    reserveUsd: memo.watch.reserveUsd,
    redFlags: memo.watch.redFlags,
  }
}

export function loadAlerts(): WatchAlert[] {
  const raw = readJson<unknown>(WATCH_ALERTS_KEY, [])
  if (!Array.isArray(raw)) return []
  const out: WatchAlert[] = []
  for (const entry of raw) {
    const a = parseWatchAlertEntry(entry)
    if (a !== null) out.push(a)
  }
  return out
}

/** Validate one alert entry (shared by loadAlerts and the scheduled
 * alerts file parser — same field rules, never throws). */
export function parseWatchAlertEntry(entry: unknown): WatchAlert | null {
  if (!isRecord(entry)) return null
  if (typeof entry.id !== 'string' || typeof entry.mint !== 'string') return null
  if (!isValidMint(entry.mint)) return null
  if (typeof entry.checkedAt !== 'string' || Number.isNaN(Date.parse(entry.checkedAt))) return null
  if (entry.kind !== 'sell' && entry.kind !== 'price' && entry.kind !== 'reserve' && entry.kind !== 'flags') return null
  if (entry.severity !== 'red' && entry.severity !== 'yellow' && entry.severity !== 'info') return null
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

/**
 * The scheduled alerts file (`public/watch-alerts.json`, written by the
 * hourly GitHub Action in Fase 12, SPEC §2.5.2). The app fetches it on
 * load and shows it as "Peringatan terjadwal server", distinct from the
 * client-side alert history above.
 */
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
  tokens: {
    mint: string
    ticker: string | null
    checkedAt: string
    status: 'ok' | 'failed'
    reason: string | null
  }[]
  alerts: WatchAlert[]
}

/** Validate a fetched scheduled-alerts file. Missing/corrupt → null
 * (the section simply stays hidden — never a crash, never fake data). */
export function parseScheduledAlertsFile(data: unknown): ScheduledAlertsFile | null {
  try {
    if (!isRecord(data)) return null
    if (data.version !== 1) return null
    if (typeof data.generatedAt !== 'string' || Number.isNaN(Date.parse(data.generatedAt))) return null
    if (data.schedule !== 'hourly' || typeof data.scheduleCron !== 'string') return null
    if (data.source !== 'github-actions' && data.source !== 'local') return null
    if (typeof data.workflow !== 'string') return null
    if (data.keyMode !== 'keyless' && data.keyMode !== 'pro') return null
    if (!Array.isArray(data.tokens)) return null
    const tokens: ScheduledAlertsFile['tokens'] = []
    for (const entry of data.tokens) {
      if (!isRecord(entry)) return null
      if (typeof entry.mint !== 'string' || !isValidMint(entry.mint)) return null
      if (typeof entry.checkedAt !== 'string' || Number.isNaN(Date.parse(entry.checkedAt))) return null
      if (entry.status !== 'ok' && entry.status !== 'failed') return null
      tokens.push({
        mint: entry.mint,
        ticker: typeof entry.ticker === 'string' ? entry.ticker : null,
        checkedAt: entry.checkedAt,
        status: entry.status,
        reason: typeof entry.reason === 'string' ? entry.reason : null,
      })
    }
    if (!Array.isArray(data.alerts)) return null
    const alerts: WatchAlert[] = []
    for (const entry of data.alerts) {
      const a = parseWatchAlertEntry(entry)
      if (a === null) return null
      alerts.push(a)
    }
    return {
      version: 1,
      generatedAt: data.generatedAt,
      schedule: 'hourly',
      scheduleCron: data.scheduleCron,
      source: data.source,
      workflow: data.workflow,
      runId: typeof data.runId === 'string' ? data.runId : null,
      runUrl: typeof data.runUrl === 'string' ? data.runUrl : null,
      keyMode: data.keyMode,
      tokens,
      alerts,
    }
  } catch {
    return null
  }
}

/** Prepend new alerts (newest first) and cap the history. */
export function appendAlerts(existing: WatchAlert[], fresh: WatchAlert[]): WatchAlert[] {
  const next = [...fresh, ...existing].slice(0, MAX_ALERTS)
  writeJson(WATCH_ALERTS_KEY, next)
  return next
}

export function clearAlerts(): void {
  writeJson(WATCH_ALERTS_KEY, [])
}

export function loadLastAutoCheck(): string | null {
  try {
    const storage = getStorage()
    if (storage === null) return null
    const raw = storage.getItem(WATCH_LAST_AUTO_CHECK_KEY)
    if (raw === null || Number.isNaN(Date.parse(raw))) return null
    return raw
  } catch {
    return null
  }
}

export function saveLastAutoCheck(iso: string): void {
  try {
    const storage = getStorage()
    if (storage === null) return
    storage.setItem(WATCH_LAST_AUTO_CHECK_KEY, iso)
  } catch {
    // Ignore — the guard just won't persist.
  }
}

// --- Alert derivation (pure: memo + previous check record → alerts) ---------

function pctChange(from: number, to: number): number | null {
  if (from === 0 || !Number.isFinite(from) || !Number.isFinite(to)) return null
  return ((to - from) / Math.abs(from)) * 100
}

function formatSignedPct(v: number): string {
  const sign = v >= 0 ? '+' : ''
  return `${sign}${v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}

let alertCounter = 0

function newAlert(
  memo: MemoDocument,
  kind: WatchAlertKind,
  severity: WatchAlertSeverity,
  message: string,
  detail: string | null,
): WatchAlert {
  alertCounter += 1
  return {
    id: `${memo.fetchedAt}-${memo.token.mint.slice(0, 8)}-${kind}-${alertCounter}`,
    mint: memo.token.mint,
    ticker: memo.token.ticker,
    checkedAt: memo.fetchedAt,
    kind,
    severity,
    message,
    detail,
  }
}

/**
 * Derive alerts from one re-check. Rules (product rules, SPEC §2.5.2):
 *   - Sell Watch events in the memo → one 'sell' alert per check (the
 *     memo's own diff vs the stored snapshot; labels stay "indikasi
 *     penjualan" unless trade-confirmed, exactly as in the memo).
 *   - Price move since the last check ≥ 5% either way → 'price' alert.
 *   - Pool reserve move since the last check ≥ 10% either way → alert.
 *   - Red-flag count increased since the last check → 'flags' alert.
 *   - No change → NO alert. A first check (no previous record) only
 *     alerts on Sell Watch events — price/reserve/flags have no baseline
 *     yet, so they are recorded, not alerted.
 */
export function deriveAlerts(
  prev: WatchCheckRecord | null,
  memo: MemoDocument,
): WatchAlert[] {
  const alerts: WatchAlert[] = []
  const label = memo.token.ticker ?? memo.token.mint.slice(0, 8)

  if (memo.sellWatch !== null && memo.sellWatch.status === 'ok' && memo.sellWatch.events.length > 0) {
    const big = memo.sellWatch.events.filter((e) => e.size === 'besar').length
    const coordinated = memo.sellWatch.coordinated || memo.sellWatch.totalBig
    const confirmed = memo.sellWatch.events.filter(
      (e) => e.sellLabel === 'terkonfirmasi via trade',
    ).length
    alerts.push(
      newAlert(
        memo,
        'sell',
        coordinated ? 'red' : 'yellow',
        `${label}: ${memo.sellWatch.sellingWallets} dompet top-10 terdeteksi menjual` +
          (big > 0 ? ` (${big} besar)` : '') +
          (confirmed > 0 ? `, ${confirmed} terkonfirmasi via trade` : ''),
        memo.sellWatch.events
          .map(
            (e) =>
              `${e.address.slice(0, 8)}…: -${e.decreasePctOfWallet.toLocaleString('id-ID', { maximumFractionDigits: 2 })}% saldo (${e.sellLabel})`,
          )
          .join('; '),
      ),
    )
  }

  if (prev !== null) {
    if (prev.priceUsd !== null && memo.watch.priceUsd !== null) {
      const change = pctChange(prev.priceUsd, memo.watch.priceUsd)
      if (change !== null && Math.abs(change) >= PRICE_ALERT_PCT) {
        alerts.push(
          newAlert(
            memo,
            'price',
            'yellow',
            `${label}: harga bergerak ${formatSignedPct(change)} sejak pemeriksaan terakhir`,
            `Harga sebelumnya $${prev.priceUsd.toLocaleString('id-ID', { maximumFractionDigits: 6 })} → sekarang $${memo.watch.priceUsd.toLocaleString('id-ID', { maximumFractionDigits: 6 })}.`,
          ),
        )
      }
    }
    if (prev.reserveUsd !== null && memo.watch.reserveUsd !== null) {
      const change = pctChange(prev.reserveUsd, memo.watch.reserveUsd)
      if (change !== null && Math.abs(change) >= RESERVE_ALERT_PCT) {
        alerts.push(
          newAlert(
            memo,
            'reserve',
            change < 0 ? 'red' : 'yellow',
            `${label}: pool reserve ${change < 0 ? 'berkurang' : 'bertambah'} ${formatSignedPct(change)} sejak pemeriksaan terakhir`,
            change < 0
              ? 'Reserve berkurang bisa berarti likuiditas ditarik — cek bagian Likuiditas di memo.'
              : 'Reserve bertambah — likuiditas masuk ke pool teratas.',
          ),
        )
      }
    }
    if (memo.watch.redFlags > prev.redFlags) {
      alerts.push(
        newAlert(
          memo,
          'flags',
          'red',
          `${label}: bendera merah bertambah dari ${prev.redFlags} menjadi ${memo.watch.redFlags}`,
          'Buka memo untuk melihat bendera yang baru muncul.',
        ),
      )
    }
  }

  return alerts
}
