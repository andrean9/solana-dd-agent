/**
 * App (SPEC §6.1, Phase 5).
 *
 * State machine: idle → loading → memo / picker / error. The Sell Watch
 * snapshot lives in localStorage under `dd-snapshot-<mint>` (SPEC §2.5.1):
 * it is sent back as `previousSnapshot` only when the query is the same
 * mint (or the same token being refreshed), and the fresh snapshot from
 * each memo is stored for the next refresh.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  DdResult,
  MemoDocument,
  ResolvedCandidate,
} from './lib/memo-types.ts'
import {
  addWatchedToken,
  appendAlerts,
  AUTO_CHECK_MIN_INTERVAL_MS,
  buildCheckRecord,
  clearAlerts,
  deriveAlerts,
  loadAlerts,
  loadCheckRecords,
  loadLastAutoCheck,
  loadWatchlist,
  parseScheduledAlertsFile,
  removeWatchedToken,
  saveCheckRecord,
  saveLastAutoCheck,
  saveWatchlist,
  type ScheduledAlertsFile,
  type WatchAlert,
  type WatchCheckRecord,
  type WatchedToken,
} from './lib/watchlist.ts'
import { CandidatePicker, TokenInput } from './components/TokenInput.tsx'
import { MemoView } from './components/MemoView.tsx'
import { WalletPanel } from './components/WalletPanel.tsx'
import WatchlistPanel, {
  type WatchCheckStatus,
} from './components/WatchlistPanel.tsx'

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'picker'; query: string; candidates: ResolvedCandidate[] }
  | { kind: 'error'; message: string }
  | { kind: 'memo'; memo: MemoDocument }

const BASE58_MINT = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

function snapshotKey(mint: string): string {
  return `dd-snapshot-${mint}`
}

function readStoredSnapshot(mint: string): unknown {
  try {
    const raw = window.localStorage.getItem(snapshotKey(mint))
    return raw ? (JSON.parse(raw) as unknown) : undefined
  } catch {
    return undefined
  }
}

function storeSnapshot(memo: MemoDocument): void {
  try {
    if (memo.snapshot) {
      window.localStorage.setItem(
        snapshotKey(memo.token.mint),
        JSON.stringify(memo.snapshot),
      )
    }
  } catch {
    // localStorage unavailable (private mode, quota) — Sell Watch simply
    // has no previous snapshot next time. Not a memo failure.
  }
}

function readTokenParam(): string {
  try {
    if (typeof window === 'undefined') return ''
    return new URLSearchParams(window.location.search).get('token') ?? ''
  } catch {
    return ''
  }
}

/**
 * One /api/dd call, without touching view state — shared by the manual
 * analysis flow and the watchlist re-checks. Network problems come back
 * as a DdResult-shaped error so callers handle them the same way.
 */
async function postDd(
  query: string,
  previousSnapshot: unknown,
  lightweight: boolean,
): Promise<DdResult> {
  let res: Response
  try {
    res = await fetch('/api/dd', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, previousSnapshot, lightweight }),
    })
  } catch {
    return {
      ok: false,
      error: 'network',
      reason: 'Could not reach the server. Check your connection and try again.',
    }
  }
  try {
    return (await res.json()) as DdResult
  } catch {
    return {
      ok: false,
      error: 'network',
      reason: 'The server returned an unreadable response.',
    }
  }
}

function App() {
  // Deep link (Phase 8): `?token=JUP` pre-fills the input at render time
  // (lazy initializer — no setState-in-effect).
  const [input, setInput] = useState(readTokenParam)
  const [state, setState] = useState<ViewState>({ kind: 'idle' })
  const [lastQuery, setLastQuery] = useState('')

  const analyze = useCallback(
    async (query: string, currentMemo: MemoDocument | null) => {
      const q = query.trim()
      if (q === '') return
      // Deep link (Phase 8): the memo URL stays shareable — `?token=JUP`
      // opens that token's memo directly, useful for the demo video and
      // for judges. Best effort only; never blocks the memo.
      try {
        window.history.replaceState(
          null,
          '',
          `?token=${encodeURIComponent(q)}`,
        )
      } catch {
        // Non-browser render — ignore.
      }
      setLastQuery(q)
      setState({ kind: 'loading' })
      // Previous snapshot only when re-analysing the SAME token: by mint
      // address, or by the ticker/mint of the memo on screen.
      let previousSnapshot: unknown
      if (BASE58_MINT.test(q)) {
        previousSnapshot = readStoredSnapshot(q)
      } else if (
        currentMemo !== null &&
        (q.toUpperCase() === currentMemo.token.ticker?.toUpperCase() ||
          q === currentMemo.token.mint)
      ) {
        previousSnapshot = readStoredSnapshot(currentMemo.token.mint)
      }
      const data = await postDd(q, previousSnapshot, false)
      if (!data.ok) {
        if (data.error === 'ambiguous' && data.picker) {
          setState({ kind: 'picker', query: q, candidates: data.picker })
        } else {
          setState({ kind: 'error', message: data.reason })
        }
        return
      }
      storeSnapshot(data.memo)
      setState({ kind: 'memo', memo: data.memo })
    },
    [],
  )

  const currentMemo = state.kind === 'memo' ? state.memo : null

  // Watchlist (SPEC §2.5.2, Phase 10): lazy-loaded from localStorage.
  const [watchTokens, setWatchTokens] = useState<WatchedToken[]>(loadWatchlist)
  const [watchChecks, setWatchChecks] = useState<Record<string, WatchCheckRecord>>(loadCheckRecords)
  const [watchAlerts, setWatchAlerts] = useState<WatchAlert[]>(loadAlerts)
  const [watchChecking, setWatchChecking] = useState(false)
  const [watchStatus, setWatchStatus] = useState<Record<string, WatchCheckStatus>>({})
  const [watchError, setWatchError] = useState<string | null>(null)
  const [lastCheckedAt, setLastCheckedAt] = useState<string | null>(null)

  // Scheduled server alerts (SPEC §2.5.2, Phase 12): the hourly GitHub
  // Action writes public/watch-alerts.json; the app fetches it once on
  // load. Absent/corrupt → the section stays hidden (never a crash,
  // never fake data). Guarded against StrictMode's double effect.
  const [scheduledAlerts, setScheduledAlerts] = useState<ScheduledAlertsFile | null>(null)
  const scheduledRan = useRef(false)
  useEffect(() => {
    if (scheduledRan.current) return
    scheduledRan.current = true
    queueMicrotask(async () => {
      try {
        const res = await fetch('/watch-alerts.json')
        if (!res.ok) return
        const parsed = parseScheduledAlertsFile(await res.json())
        if (parsed !== null) setScheduledAlerts(parsed)
      } catch {
        // No scheduled alerts file yet (or unreadable) — the section
        // stays hidden. Not a memo failure.
      }
    })
  }, [])

  /**
   * Re-check every watched token: POST /api/dd per mint (lightweight —
   * no Gemini call, SPEC §2.5.2) with the stored snapshot, so the
   * memo's own Sell Watch diff runs. Alerts are derived against the
   * previous check record; the fresh snapshot + record are stored for
   * the next check. Sequential (≤10 tokens, rate limit 60/min/IP).
   * One token failing never aborts the rest.
   */
  const checkAll = useCallback(
    async (automatic: boolean) => {
      if (watchTokens.length === 0) return
      setWatchChecking(true)
      setWatchError(null)
      const status: Record<string, WatchCheckStatus> = {}
      for (const t of watchTokens) status[t.mint] = 'checking'
      setWatchStatus(status)
      // localStorage is the source of truth for previous records — read
      // it fresh here, not from a possibly stale closure.
      const prevRecords = loadCheckRecords()
      let anyError = false
      let lastAt: string | null = null
      for (const t of watchTokens) {
        const prev = prevRecords[t.mint] ?? null
        const data = await postDd(t.mint, readStoredSnapshot(t.mint), true)
        if (!data.ok) {
          status[t.mint] = 'error'
          setWatchStatus({ ...status })
          anyError = true
          continue
        }
        storeSnapshot(data.memo)
        const fresh = deriveAlerts(prev, data.memo)
        const record = buildCheckRecord(data.memo)
        saveCheckRecord(record)
        setWatchChecks((s) => ({ ...s, [t.mint]: record }))
        if (fresh.length > 0) {
          setWatchAlerts((s) => appendAlerts(s, fresh))
        }
        status[t.mint] = 'done'
        setWatchStatus({ ...status })
        lastAt = record.checkedAt
      }
      setWatchChecking(false)
      if (anyError) {
        setWatchError(
          'Some tokens failed to check — try "Re-check all" again later.',
        )
      }
      if (lastAt !== null) {
        setLastCheckedAt(lastAt)
        if (automatic) saveLastAutoCheck(new Date().toISOString())
      }
    },
    [watchTokens],
  )

  // Watchlist auto-check on open (SPEC §2.5.2): only when there is a
  // watchlist and the last automatic check is older than the minimum
  // interval — opening the app twice in 5 minutes does not re-fire.
  // Guarded against StrictMode's double effect in dev, like the
  // deep-link auto-run above.
  const autoCheckRan = useRef(false)
  useEffect(() => {
    if (autoCheckRan.current) return
    autoCheckRan.current = true
    if (watchTokens.length === 0) return
    const last = loadLastAutoCheck()
    if (
      last !== null &&
      Date.now() - Date.parse(last) < AUTO_CHECK_MIN_INTERVAL_MS
    ) {
      return
    }
    queueMicrotask(() => void checkAll(true))
  }, [checkAll, watchTokens])

  const addCurrentToWatchlist = useCallback(() => {
    if (!currentMemo) return
    const res = addWatchedToken(
      watchTokens,
      currentMemo.token.mint,
      currentMemo.token.ticker,
      currentMemo.token.name,
    )
    if (!res.ok) {
      setWatchError(res.reason)
      return
    }
    saveWatchlist(res.tokens)
    setWatchTokens(res.tokens)
    setWatchError(null)
  }, [currentMemo, watchTokens])

  const removeFromWatchlist = useCallback(
    (mint: string) => {
      const next = removeWatchedToken(watchTokens, mint)
      saveWatchlist(next)
      setWatchTokens(next)
    },
    [watchTokens],
  )

  const clearWatchAlerts = useCallback(() => {
    clearAlerts()
    setWatchAlerts([])
  }, [])
  const refresh = useCallback(() => {
    if (currentMemo) void analyze(currentMemo.token.mint, currentMemo)
  }, [analyze, currentMemo])

  // Deep link (Phase 8): `?token=JUP` (or a mint address) auto-runs the
  // analysis on load. Guarded so StrictMode's double effect in dev only
  // fires once; the memo cache + rate limit make a duplicate harmless
  // anyway. The input itself is pre-filled by the lazy initializer above,
  // so this effect only triggers the fetch.
  const autoRan = useRef(false)
  useEffect(() => {
    if (autoRan.current) return
    autoRan.current = true
    const token = readTokenParam()
    if (token.trim() !== '') {
      // Scheduled, not called synchronously: the fetch's setState must
      // not run inside the effect body (cascading render). The memo
      // fetch is async anyway; queueMicrotask only moves the trigger
      // past the commit phase.
      queueMicrotask(() => void analyze(token.trim(), null))
    }
  }, [analyze])

  return (
    <main className="page">
      <header className="header">
        <h1>Solana Token Due-Diligence Agent</h1>
        <p className="sub">
          Paste a ticker or mint. Get a verdict where every number links to
          the exact CoinGecko / onchain call behind it — missing data says
          "unavailable", never invented.
        </p>
        <div className="proof-strip" aria-label="Proof summary">
          <span><strong>8</strong> memo sections</span>
          <span><strong>0–100</strong> score, weights published</span>
          <span><strong>538</strong> fixture checks</span>
          <span><strong>0</strong> signatures — wallet read-only</span>
        </div>
        <p className="proof-flow">
          1 · Resolve token (never guesses an ambiguous ticker) → 2 · Fetch
          CoinGecko + Solana RPC → 3 · Score from cited flags → 4 · Click any
          [n] to audit the source
        </p>
      </header>

      <TokenInput
        value={input}
        onChange={setInput}
        onSubmit={(q) => void analyze(q, currentMemo)}
        loading={state.kind === 'loading'}
      />

      {state.kind === 'loading' && (
        <p className="loading" role="status">
          Analyzing "{lastQuery}" — fetching data from CoinGecko…
        </p>
      )}

      {state.kind === 'error' && (
        <div className="error-box" role="alert">
          <p>{state.message}</p>
          <button type="button" className="link-button" onClick={() => setState({ kind: 'idle' })}>
            Try again
          </button>
        </div>
      )}

      {state.kind === 'picker' && (
        <CandidatePicker
          query={state.query}
          candidates={state.candidates}
          onPick={(c) => {
            setInput(c.mint)
            void analyze(c.mint, currentMemo)
          }}
          onCancel={() => setState({ kind: 'idle' })}
        />
      )}

      {state.kind === 'memo' && (
        <MemoView memo={state.memo} onRefresh={refresh} />
      )}

      {state.kind === 'idle' && (
        <p className="note">
          Judge in 60 seconds: run JUP for the listed-token memo, then
          "bob" for a real token CoinGecko has not listed — onchain sections
          still work, coin sections honestly say unavailable. Click any [n]
          citation to see endpoint, fetch time, and raw value.
        </p>
      )}

      <details className="fold">
        <summary>Watchlist &amp; Sell Watch — scheduled checks, alerts</summary>
      <WatchlistPanel
        tokens={watchTokens}
        checks={watchChecks}
        alerts={watchAlerts}
        scheduled={scheduledAlerts}
        checking={watchChecking}
        checkStatus={watchStatus}
        checkError={watchError}
        lastCheckedAt={lastCheckedAt}
        currentMint={currentMemo?.token.mint ?? null}
        currentTicker={currentMemo?.token.ticker ?? null}
        currentName={currentMemo?.token.name ?? null}
        onAddCurrent={addCurrentToWatchlist}
        onRemove={removeFromWatchlist}
        onCheckAll={() => void checkAll(false)}
        onAnalyze={(mint) => void analyze(mint, currentMemo)}
        onClearAlerts={clearWatchAlerts}
      />

      </details>

      <details className="fold">
        <summary>Wallet (read-only) — holdings, 0 signatures</summary>
        <WalletPanel mint={currentMemo?.token.mint ?? null} />
      </details>

      <p className="disclaimer">
        This memo is information, not financial advice.
      </p>
    </main>
  )
}

export default App
