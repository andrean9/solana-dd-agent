/**
 * App (SPEC §6.1, Fase 5).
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
import { CandidatePicker, TokenInput } from './components/TokenInput.tsx'
import { MemoView } from './components/MemoView.tsx'
import { WalletPanel } from './components/WalletPanel.tsx'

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

function App() {
  // Deep link (Fase 8): `?token=JUP` pre-fills the input at render time
  // (lazy initializer — no setState-in-effect).
  const [input, setInput] = useState(readTokenParam)
  const [state, setState] = useState<ViewState>({ kind: 'idle' })
  const [lastQuery, setLastQuery] = useState('')

  const analyze = useCallback(
    async (query: string, currentMemo: MemoDocument | null) => {
      const q = query.trim()
      if (q === '') return
      // Deep link (Fase 8): the memo URL stays shareable — `?token=JUP`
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
      let res: Response
      try {
        res = await fetch('/api/dd', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query: q, previousSnapshot }),
        })
      } catch {
        setState({
          kind: 'error',
          message: 'Tidak dapat menghubungi server. Periksa koneksi lalu coba lagi.',
        })
        return
      }
      let data: DdResult
      try {
        data = (await res.json()) as DdResult
      } catch {
        setState({
          kind: 'error',
          message: 'Server mengembalikan respons yang tidak dapat dibaca.',
        })
        return
      }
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
  const refresh = useCallback(() => {
    if (currentMemo) void analyze(currentMemo.token.mint, currentMemo)
  }, [analyze, currentMemo])

  // Deep link (Fase 8): `?token=JUP` (or a mint address) auto-runs the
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
        <h1>🔍 Solana Token Due-Diligence Agent</h1>
        <p className="sub">
          Memo berbasis data — tiap angka tertaut ke sumbernya · Data by
          CoinGecko API
        </p>
      </header>

      <TokenInput
        value={input}
        onChange={setInput}
        onSubmit={(q) => void analyze(q, currentMemo)}
        loading={state.kind === 'loading'}
      />

      <WalletPanel mint={currentMemo?.token.mint ?? null} />

      {state.kind === 'loading' && (
        <p className="loading" role="status">
          Menganalisis "{lastQuery}" — mengambil data dari CoinGecko…
        </p>
      )}

      {state.kind === 'error' && (
        <div className="error-box" role="alert">
          <p>{state.message}</p>
          <button type="button" className="link-button" onClick={() => setState({ kind: 'idle' })}>
            Coba lagi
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
          Masukkan ticker (mis. JUP) atau alamat mint Solana, lalu tekan
          Analisis. Memo menampilkan identitas, harga, likuiditas, holder,
          keamanan, pembanding, bendera risiko, dan panel Sumber — tiap angka
          berkutipan ke panggilan API di baliknya.
        </p>
      )}

      <p className="disclaimer">
        Memo ini berisi informasi, bukan nasihat finansial.
      </p>
    </main>
  )
}

export default App
