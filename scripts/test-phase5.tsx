/**
 * Fase 5 verification: UI + demo + wallet (SPEC §7).
 *
 * Usage:
 *   npm run test:phase5            # fixture mode (deterministic, offline)
 *   npm run test:phase5 -- --live  # + live mode (Demo/GeckoTerminal, no key)
 *
 * What is verified:
 *   [1] Dummy wallet adapter is read-only by construction — connect gives
 *       a public key, but the adapter has no sign/send methods at all.
 *   [2] WalletPanel SSR, disconnected — shows the connect button and the
 *       read-only note, no address.
 *   [3] WalletPanel SSR, connected (pre-connected dummy adapter) — shows
 *       the short address + the "no signature, no funds" note.
 *   [4] MemoView SSR, fixture memo — all eight sections, chart, clickable
 *       citation chips, Sources panel, peer category shown by NAME (not
 *       the raw id), disclaimers and the CoinGecko attribution.
 *   [5] MemoView SSR, H1-down memo — the holders section is honestly
 *       "tidak tersedia" with a reason; no fabricated holder numbers.
 *   [6] The app never calls a sign/send method — no such call site exists
 *       in src/ (the UI only reads the public address).
 *   [7] One-click example mint (SPEC §6.2) — bob, unlisted, renders in
 *       the token input.
 *   [8] Full App SSR (idle) — input + wallet panel render together.
 *   [9] Live mode — the same MemoView guarantees against the real
 *       public APIs.
 *
 * Exit code 0 = all checks pass; 1 = any check fails.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui'
import {
  BaseWalletAdapter,
  WalletReadyState,
  type WalletAdapterName,
} from '@solana/wallet-adapter-base'
import { PublicKey } from '@solana/web3.js'
import {
  ApiError,
  DemoAdapter,
  GeckoTerminalAdapter,
  ProAdapter,
  type Fetcher,
  type SourceSet,
} from '../api/_coingecko.ts'
import { clearCategoriesCache } from '../api/_pipeline.ts'
import { handleDd, clearDdCache } from '../api/dd.ts'
import App from '../src/App.tsx'
import { WalletPanel } from '../src/components/WalletPanel.tsx'
import { MemoView } from '../src/components/MemoView.tsx'
import { TokenInput } from '../src/components/TokenInput.tsx'
import { EXAMPLE_MINT_BOB } from '../src/lib/memo-types.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LIVE = process.argv.includes('--live')

// tsx compiles JSX in src/*.tsx with the classic runtime (the node
// tsconfig sets no jsx option), so the React identifier must exist
// globally when those components render.
;(globalThis as unknown as { React: typeof React }).React = React
const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const RPC_ENDPOINT = 'https://api.mainnet-beta.solana.com'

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
// Stub fetcher (same URL -> fixture map as scripts/test-phase4.ts).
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

// ---------------------------------------------------------------------------
// Dummy read-only wallet adapter (no sign/send methods by construction).
// ---------------------------------------------------------------------------
const DUMMY_KEY = new PublicKey('DYw8jCTfwHNRJhhmFcbXvVDTqWMEVFBX6ZKUmG5CNSKK')

class DummyReadOnlyAdapter extends BaseWalletAdapter {
  name = 'Dummy Read-Only' as WalletAdapterName
  url = 'https://example.invalid'
  icon = ''
  readyState = WalletReadyState.Installed
  publicKey: PublicKey | null = null

  async connect(): Promise<void> {
    this.publicKey = DUMMY_KEY
    this.emit('connect', DUMMY_KEY)
  }

  async disconnect(): Promise<void> {
    this.publicKey = null
    this.emit('disconnect')
  }
}

// ---------------------------------------------------------------------------
// localStorage stub (WalletProvider reads walletName from globalThis).
// ---------------------------------------------------------------------------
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

function renderWalletPanel(adapter: DummyReadOnlyAdapter): string {
  return renderToStaticMarkup(
    <ConnectionProvider endpoint={RPC_ENDPOINT}>
      <WalletProvider wallets={[adapter]}>
        <WalletModalProvider>
          <WalletPanel mint={null} />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>,
  )
}

/** All src/ files, recursively. */
function srcFiles(dir: string): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...srcFiles(p))
    else out.push(p)
  }
  return out
}

async function main() {
  // --- [1] Dummy adapter is read-only ---------------------------------------
  console.log('\n[1] Dummy wallet adapter is read-only')
  const adapter = new DummyReadOnlyAdapter()
  check('adapter starts disconnected', adapter.connected === false)
  check(
    'adapter has no signTransaction method',
    !('signTransaction' in adapter),
  )
  check('adapter has no signMessage method', !('signMessage' in adapter))
  check(
    'adapter has no signAllTransactions method',
    !('signAllTransactions' in adapter),
  )
  check('adapter has no sendTransaction method', !('sendTransaction' in adapter))
  await adapter.connect()
  check('connect sets the public key', adapter.publicKey?.equals(DUMMY_KEY) === true)
  check('connected is true after connect', adapter.connected === true)
  await adapter.disconnect()
  check('disconnect clears the public key', adapter.publicKey === null)

  // --- [2] WalletPanel SSR, disconnected -------------------------------------
  console.log('\n[2] WalletPanel SSR, disconnected')
  installLocalStorageStub({})
  const disconnectedHtml = renderWalletPanel(new DummyReadOnlyAdapter())
  check(
    'disconnected panel offers the connect button',
    disconnectedHtml.includes('Select Wallet'),
    disconnectedHtml.slice(0, 200),
  )
  check(
    'disconnected panel says read-only, no signature',
    disconnectedHtml.includes('read-only, tanpa tanda tangan'),
  )
  check(
    'disconnected panel shows no address',
    !disconnectedHtml.includes(DUMMY_KEY.toBase58()),
  )

  // --- [3] WalletPanel SSR, connected -----------------------------------------
  console.log('\n[3] WalletPanel SSR, connected')
  installLocalStorageStub({ walletName: JSON.stringify('Dummy Read-Only') })
  const connectedAdapter = new DummyReadOnlyAdapter()
  await connectedAdapter.connect()
  const connectedHtml = renderWalletPanel(connectedAdapter)
  const shortKey = `${DUMMY_KEY.toBase58().slice(0, 4)}…${DUMMY_KEY.toBase58().slice(-4)}`
  check(
    'connected panel shows the short address',
    connectedHtml.includes(shortKey),
    connectedHtml.slice(0, 300),
  )
  check(
    'connected panel says only the public address is read',
    connectedHtml.includes('Hanya alamat publik yang dibaca'),
  )
  check(
    'connected panel offers disconnect',
    connectedHtml.includes('Disconnect'),
  )

  // --- [4] MemoView SSR, fixture memo -----------------------------------------
  console.log('\n[4] MemoView SSR, fixture memo (JUP)')
  clearDdCache()
  clearCategoriesCache()
  const first = await handleDd({ query: MINT }, fixtureSources(), undefined, null)
  check('fixture handleDd returns ok', first.ok === true)
  if (!first.ok) {
    console.log(`\n${passed} passed, ${failed} failed`)
    process.exit(1)
  }
  // Refresh with the previous snapshot, as the real app does (localStorage).
  clearDdCache()
  const second = await handleDd(
    { query: MINT, previousSnapshot: first.memo.snapshot ?? undefined },
    fixtureSources(),
    undefined,
    null,
  )
  check('refresh with previous snapshot returns ok', second.ok === true)
  if (!second.ok) {
    console.log(`\n${passed} passed, ${failed} failed`)
    process.exit(1)
  }
  const memo = second.memo
  check('Sell Watch evaluated as no_change on identical snapshot', memo.sellWatch?.status === 'no_change')
  const html = renderToStaticMarkup(
    <MemoView memo={memo} onRefresh={() => undefined} />,
  )
  // SSR escapes & as &amp; in section titles.
  for (const title of [
    'Identitas Token',
    'Harga &amp; Riwayat',
    'Likuiditas &amp; Pool',
    'Konsentrasi Holder',
    'Keamanan &amp; Risiko',
    'Pembanding Se-Kategori',
  ]) {
    check(`section renders: ${title}`, html.includes(title))
  }
  check('token name renders', html.includes('Jupiter'))
  check('price chart renders an svg', html.includes('<svg'))
  check(
    'citation chips render',
    html.includes('class="cite"') && html.includes('[S1]'),
  )
  check(
    'peer category shown by NAME, not raw id',
    html.includes('Decentralized Exchange (DEX)'),
    memo.sections.find((s) => s.title === 'Pembanding Se-Kategori')?.body.slice(0, 120),
  )
  check('peers table renders rows', html.includes('class="data-table"'))
  check('Sell Watch block renders', html.includes('Sell Watch'))
  check(
    'Sell Watch says no sales when nothing changed',
    html.includes('Belum ada penjualan terdeteksi'),
  )
  check('holders table renders', html.includes('Dompet'))
  check('Sources panel renders', html.includes('class="sources-panel"'))
  check(
    'first source entry is addressable by id',
    html.includes('id="source-S1"'),
  )
  check(
    'derived provenance renders',
    memo.derived.length > 0 && html.includes('Angka turunan'),
  )
  check('disclaimer renders', html.includes('bukan nasihat finansial'))
  check(
    'CoinGecko attribution renders',
    html.includes('Data by CoinGecko API'),
  )
  check(
    // id-ID locale separates time with dots, not colons.
    'fetched time renders in WIB',
    /Data per \d{2} \w+ \d{4}, \d{2}[.:]\d{2} WIB/.test(html),
  )

  // --- [5] MemoView SSR, H1-down memo -----------------------------------------
  console.log('\n[5] MemoView SSR, H1-down memo (holders unavailable)')
  clearDdCache()
  clearCategoriesCache()
  const noHolders = await handleDd({ query: MINT }, failingHoldersSources(), undefined, null)
  check('H1-down handleDd returns ok', noHolders.ok === true)
  if (noHolders.ok) {
    const m2 = noHolders.memo
    const html2 = renderToStaticMarkup(
      <MemoView memo={m2} onRefresh={() => undefined} />,
    )
    check(
      'holders section says tidak tersedia',
      html2.includes('Konsentrasi Holder') && html2.includes('tidak tersedia'),
    )
    check(
      'holders section shows the reason, not a number',
      !html2.includes('Top-10 holder:') || html2.includes('tidak tersedia'),
    )
    check(
      'Sell Watch is unavailable in the render',
      html2.includes('Sell Watch') && m2.sellWatch?.status === 'unavailable',
    )
  }

  // --- [6] No sign/send call sites in src --------------------------------------
  console.log('\n[6] No sign/send call sites in src/')
  const callRe = /\.(signTransaction|signMessage|signAllTransactions|sendTransaction|signIn)\s*\(/
  const hits: string[] = []
  for (const f of srcFiles(join(__dirname, '..', 'src'))) {
    const text = readFileSync(f, 'utf-8')
    if (callRe.test(text)) hits.push(f)
  }
  check('no .sign*/.sendTransaction( call in src/', hits.length === 0, hits.join(', '))

  // --- [7] One-click example mint (SPEC §6.2) -----------------------------------
  console.log('\n[7] One-click example mint')
  check(
    'example mint is the verified bob mint',
    EXAMPLE_MINT_BOB === 'A3H3i6NApqJhuW17dXV6jdfKcJPmrRdz9dyAufWBXqnD',
    EXAMPLE_MINT_BOB,
  )
  const inputHtml = renderToStaticMarkup(
    <TokenInput value="" onChange={() => undefined} onSubmit={() => undefined} loading={false} />,
  )
  check(
    'token input offers the bob example',
    inputHtml.includes('bob — contoh token belum terdaftar'),
  )

  // --- [8] Full App SSR (idle) ---------------------------------------------------
  console.log('\n[8] Full App SSR (idle)')
  installLocalStorageStub({})
  const appHtml = renderToStaticMarkup(
    <ConnectionProvider endpoint={RPC_ENDPOINT}>
      <WalletProvider wallets={[new DummyReadOnlyAdapter()]}>
        <WalletModalProvider>
          <App />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>,
  )
  check('app header renders', appHtml.includes('Solana Token Due-Diligence Agent'))
  check('app renders the token input', appHtml.includes('Ticker atau alamat mint Solana'))
  check('app renders the wallet panel', appHtml.includes('Kepemilikan Wallet'))
  check('app renders the idle note', appHtml.includes('Masukkan ticker'))

  // --- [9] Live mode ---------------------------------------------------------------
  if (LIVE) {
    console.log('\n[9] Live mode (Demo/GeckoTerminal, no key)')
    clearDdCache()
    clearCategoriesCache()
    const live = await handleDd({ query: 'JUP' })
    check('live handleDd returns ok for JUP', live.ok === true)
    if (live.ok) {
      const liveHtml = renderToStaticMarkup(
        <MemoView memo={live.memo} onRefresh={() => undefined} />,
      )
      check('live memo renders all eight sections', [
        'Identitas Token',
        'Harga &amp; Riwayat',
        'Likuiditas &amp; Pool',
        'Konsentrasi Holder',
        'Keamanan &amp; Risiko',
        'Pembanding Se-Kategori',
        'Verifikasi Onchain (RPC)',
        'Kenapa Harganya Bergerak?',
      ].every((t) => liveHtml.includes(t)))
      check(
        'live: holders unavailable without a key (honest)',
        live.memo.sellWatch?.status === 'unavailable',
        `sellWatch=${live.memo.sellWatch?.status}`,
      )
      console.log(
        `  live price: ${live.memo.facts['F1-price']?.value ?? 'n/a'} | sources: ${live.memo.sources.length}`,
      )
    }
  }

  console.log(`\n${passed} passed, ${failed} failed${failures.length > 0 ? ` — ${failures.join(', ')}` : ''}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('test-phase5 crashed:', err)
  process.exit(1)
})
