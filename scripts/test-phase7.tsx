/**
 * Fase 7 verification: wallet ownership panel W1 + PnL W2 (SPEC §7, §2.7).
 *
 * Usage:
 *   npm run test:phase7            # fixture mode (deterministic, offline)
 *   npm run test:phase7 -- --live  # + live mode (Pro key from env when
 *                                   # present; otherwise the Pro checks are
 *                                   # skipped with a note — the key lives in
 *                                   # the Secure Vault and is verified
 *                                   # manually via the helper, see SPEC §8.1)
 *
 * What is verified:
 *   [1] summarizeOwnership — held (JUP top-1 holder fixture): balance,
 *       value, share of Solana wallet value; PnL unavailable with reason.
 *   [2] summarizeOwnership — not_held (bob mint vs the same wallet).
 *   [3] summarizeOwnership — empty wallet: not_held, no division by zero.
 *   [4] summarizeOwnership — valueUsd null holding: held, "tidak dapat
 *       dinilai" path (percentage null, never $0).
 *   [5] summarizeOwnership — PnL available (docs-sample token_stats):
 *       realized/unrealized + average buy price + trade counts.
 *   [6] handleWallet — invalid wallet / mint / missing fields rejected.
 *   [7] handleWallet — no Pro key: honestly "unavailable", not an error.
 *   [8] handleWallet — fixture sources end-to-end (held / not_held).
 *   [9] OwnershipView SSR — held / not_held / unavailable / PnL states
 *       render the honest strings (never a fabricated $0 or "PnL" label
 *       on the 24h price change).
 *  [10] WalletPanel SSR — disconnected / connected+mint (loading) /
 *       connected+no-memo states.
 *  [11] The app never calls a sign/send method (same check as Fase 5).
 *  [12] Live mode — Pro W1/W2 for the top-1 JUP holder (env key only).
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
  ProAdapter,
  parseWalletBalances,
  parseWalletPnl,
  type Fetcher,
  type SourceSet,
} from '../api/_coingecko.ts'
import type { WalletBalances } from '../api/_types.ts'
import {
  handleWallet,
  summarizeOwnership,
  type OwnershipSummary,
} from '../api/wallet.ts'
import { WalletPanel } from '../src/components/WalletPanel.tsx'
import { OwnershipView } from '../src/components/OwnershipView.tsx'
import { EXAMPLE_MINT_BOB } from '../src/lib/memo-types.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LIVE = process.argv.includes('--live')

// tsx compiles JSX in src/*.tsx with the classic runtime (the node
// tsconfig sets no jsx option), so the React identifier must exist
// globally when those components render.
;(globalThis as unknown as { React: typeof React }).React = React

const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
// Top-1 JUP holder — a real public address from the Pro top_holders
// fixture (api/fixtures/pro/top-holders-jup.json), used for live W1/W2
// verification. Public onchain data, not a private wallet.
const TOP1_HOLDER = 'EXJHiMkj6NRFDfhWBMKccHNwdSpCT7tdvQeRf87yHm6T'
const EMPTY_WALLET = 'BzQSm5MAPKgmP69Pf5hWPkYefuawmSckyVCrJpbNjyxK'
const RPC_ENDPOINT = 'https://api.mainnet-beta.solana.com'
const FETCHED_AT = '2026-12-11T16:00:00Z'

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

function stubFetcher(): Fetcher {
  return async (url: string): Promise<unknown> => {
    if (url.startsWith(PRO) && url.includes('/wallets/')) {
      if (url.includes(`/wallets/${TOP1_HOLDER}/balances`))
        return fixture('pro/wallet-balances-jup-holder.json')
      if (url.includes(`/wallets/${TOP1_HOLDER}/pnl`))
        return fixture('pro/wallet-pnl-empty.json')
      if (url.includes('/balances')) return fixture('pro/wallet-balances-empty.json')
      if (url.includes('/pnl')) return fixture('pro/wallet-pnl-empty.json')
    }
    throw new Error(`stub fetcher: no fixture for ${url}`)
  }
}

function fixtureSources(): SourceSet {
  const stub = stubFetcher()
  return {
    pro: new ProAdapter('test-key', stub),
    demo: undefined as never,
    geckoterminal: undefined as never,
    hasProKey: true,
  }
}

function noKeySources(): SourceSet {
  return {
    pro: new ProAdapter(undefined),
    demo: undefined as never,
    geckoterminal: undefined as never,
    hasProKey: false,
  }
}

const holderBalances = parseWalletBalances(
  fixture('pro/wallet-balances-jup-holder.json'),
)
const emptyPnl = parseWalletPnl(fixture('pro/wallet-pnl-empty.json'))
const docsPnl = parseWalletPnl(fixture('pro/wallet-pnl-docs-sample.json'))

// ---------------------------------------------------------------------------
// Dummy read-only wallet adapter (same as test-phase5 — no sign/send).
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

function renderWalletPanel(
  adapter: DummyReadOnlyAdapter,
  mint: string | null,
): string {
  return renderToStaticMarkup(
    <ConnectionProvider endpoint={RPC_ENDPOINT}>
      <WalletProvider wallets={[adapter]}>
        <WalletModalProvider>
          <WalletPanel mint={mint} />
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

function renderOwnership(summary: OwnershipSummary): string {
  return renderToStaticMarkup(<OwnershipView summary={summary} />)
}

async function main() {
  // --- [1] summarizeOwnership — held -----------------------------------------
  console.log('\n[1] summarizeOwnership — held (JUP top-1 holder)')
  const held = summarizeOwnership(holderBalances, emptyPnl, TOP1_HOLDER, JUP, FETCHED_AT)
  check('held status', held.status === 'held', held.status)
  check('balance is 1.7e9 JUP', held.holding?.balance === 1700000000.10888)
  check('value is $318.981.527,61', held.holding?.valueUsd === 318981527.61043)
  check('price is $0,1876361927', held.holding?.priceUsd === 0.1876361927)
  check('24h change is -6,57%', held.holding?.change24hPct === -6.5741434190215)
  check('total Solana wallet value', held.totalValueUsdSolana === 318981884.294261)
  check(
    'percentage is ~99,9999% of Solana wallet',
    held.percentageOfSolanaWallet !== null &&
      Math.abs(held.percentageOfSolanaWallet - 99.999888) < 0.0001,
    String(held.percentageOfSolanaWallet),
  )
  check('PnL unavailable when token_stats is empty', held.pnl.status === 'unavailable')
  check(
    'PnL reason says no trade history',
    (held.pnl.reason ?? '').includes('tidak mengembalikan data PnL'),
    held.pnl.reason,
  )

  // --- [2] summarizeOwnership — not_held --------------------------------------
  console.log('\n[2] summarizeOwnership — not_held (bob mint)')
  const notHeld = summarizeOwnership(
    holderBalances,
    emptyPnl,
    TOP1_HOLDER,
    EXAMPLE_MINT_BOB,
    FETCHED_AT,
  )
  check('not_held status', notHeld.status === 'not_held', notHeld.status)
  check('holding is null', notHeld.holding === null)
  check('total value still shown', notHeld.totalValueUsdSolana === 318981884.294261)
  check('percentage null when not held', notHeld.percentageOfSolanaWallet === null)

  // --- [3] summarizeOwnership — empty wallet ----------------------------------
  console.log('\n[3] summarizeOwnership — empty wallet')
  const emptyBalances = parseWalletBalances(
    fixture('pro/wallet-balances-empty.json'),
  )
  const empty = summarizeOwnership(emptyBalances, emptyPnl, EMPTY_WALLET, JUP, FETCHED_AT)
  check('empty wallet is not_held', empty.status === 'not_held')
  check('total value is 0', empty.totalValueUsdSolana === 0)
  check('percentage null (no division by zero)', empty.percentageOfSolanaWallet === null)

  // --- [4] summarizeOwnership — valueUsd null ----------------------------------
  console.log('\n[4] summarizeOwnership — valueUsd null (tidak dapat dinilai)')
  const unvalued: WalletBalances = {
    walletAddress: TOP1_HOLDER,
    totalValueUsd: 1000,
    totalHoldings: 1,
    holdings: [
      {
        address: JUP,
        symbol: 'JUP',
        name: 'Jupiter',
        balance: 500,
        valueUsd: null,
        priceUsd: 0.1876,
        change24hPct: -6.57,
      },
    ],
  }
  const unvaluedSummary = summarizeOwnership(unvalued, emptyPnl, TOP1_HOLDER, JUP, FETCHED_AT)
  check('still held when value is null', unvaluedSummary.status === 'held')
  check('valueUsd stays null (never $0)', unvaluedSummary.holding?.valueUsd === null)
  check('percentage null when value is null', unvaluedSummary.percentageOfSolanaWallet === null)
  check(
    'SSR renders "tidak dapat dinilai"',
    renderOwnership(unvaluedSummary).includes('tidak dapat dinilai'),
  )

  // --- [5] summarizeOwnership — PnL available ----------------------------------
  console.log('\n[5] summarizeOwnership — PnL available (docs sample)')
  const wstMint = '0x7f39c581f595b53c5cb19bd0b3f8da6c935e2ca0'
  const pnlSummary = summarizeOwnership(
    holderBalances,
    docsPnl,
    TOP1_HOLDER,
    wstMint,
    FETCHED_AT,
  )
  check('PnL available when token_stats has the mint', pnlSummary.pnl.status === 'available')
  check('realized PnL matches docs', pnlSummary.pnl.realizedUsd === 4301337.150173959)
  check('unrealized null stays null', pnlSummary.pnl.unrealizedUsd === null)
  check(
    'average buy price matches docs',
    pnlSummary.pnl.averageBuyPriceUsd !== null &&
      Math.abs(pnlSummary.pnl.averageBuyPriceUsd - 3948.3712) < 0.001,
    String(pnlSummary.pnl.averageBuyPriceUsd),
  )
  check('trade counts match docs', pnlSummary.pnl.totalBuyCount === 13 && pnlSummary.pnl.totalSellCount === 15)

  // --- [6] handleWallet — validation -------------------------------------------
  console.log('\n[6] handleWallet — invalid input rejected')
  const badWallet = await handleWallet(
    { walletAddress: 'not-an-address', mint: JUP },
    fixtureSources(),
  )
  check('bad wallet address rejected', badWallet.ok === false && badWallet.error === 'invalid_input')
  const badMint = await handleWallet(
    { walletAddress: TOP1_HOLDER, mint: 'xyz' },
    fixtureSources(),
  )
  check('bad mint rejected', badMint.ok === false && badMint.error === 'invalid_input')
  // Fase 8 QA: a bad mint reports the mint, not the wallet address.
  check(
    'bad mint reason names the mint',
    badMint.ok === false && badMint.reason === 'Alamat mint Solana tidak valid.',
  )
  const missing = await handleWallet({}, fixtureSources())
  check('missing fields rejected', missing.ok === false && missing.error === 'invalid_input')

  // --- [7] handleWallet — no Pro key --------------------------------------------
  console.log('\n[7] handleWallet — no Pro key (honest unavailable)')
  const noKey = await handleWallet(
    { walletAddress: TOP1_HOLDER, mint: JUP },
    noKeySources(),
  )
  check('no-key returns ok:true with unavailable status', noKey.ok === true)
  if (noKey.ok) {
    check('ownership status is unavailable', noKey.ownership.status === 'unavailable')
    check(
      'reason mentions the Analyst key',
      (noKey.ownership.reason ?? '').includes('key Analyst'),
      noKey.ownership.reason,
    )
  }

  // --- [8] handleWallet — fixture sources end-to-end -----------------------------
  console.log('\n[8] handleWallet — fixture sources end-to-end')
  const heldRes = await handleWallet(
    { walletAddress: TOP1_HOLDER, mint: JUP },
    fixtureSources(),
  )
  check('fixture held returns ok', heldRes.ok === true)
  if (heldRes.ok) {
    check('fixture held status', heldRes.ownership.status === 'held')
    check('fixture held balance', heldRes.ownership.holding?.balance === 1700000000.10888)
  }
  const notHeldRes = await handleWallet(
    { walletAddress: TOP1_HOLDER, mint: EXAMPLE_MINT_BOB },
    fixtureSources(),
  )
  check('fixture not_held returns ok', notHeldRes.ok === true)
  if (notHeldRes.ok) {
    check('fixture not_held status', notHeldRes.ownership.status === 'not_held')
  }
  const emptyRes = await handleWallet(
    { walletAddress: EMPTY_WALLET, mint: JUP },
    fixtureSources(),
  )
  check('fixture empty wallet returns ok', emptyRes.ok === true)
  if (emptyRes.ok) {
    check('fixture empty wallet is not_held', emptyRes.ownership.status === 'not_held')
  }

  // --- [9] OwnershipView SSR ------------------------------------------------------
  console.log('\n[9] OwnershipView SSR')
  const heldHtml = renderOwnership(held)
  check('held view says "Anda memegang"', heldHtml.includes('Anda memegang'))
  check('held view shows the JUP amount', heldHtml.includes('1.700.000.000,10888'))
  check(
    'held view labels the percentage "dari total nilai wallet Solana"',
    heldHtml.includes('dari total nilai wallet Solana'),
  )
  check(
    'held view says PnL tidak dapat dihitung',
    heldHtml.includes('PnL tidak dapat dihitung'),
  )
  check(
    'held view never labels the 24h change as PnL',
    !/24 jam\)\s*·[^<]*PnL/.test(heldHtml) && heldHtml.includes('/ 24 jam'),
  )
  check('held view carries the CoinGecko attribution', heldHtml.includes('Data by CoinGecko API'))
  const notHeldHtml = renderOwnership(notHeld)
  check(
    'not_held view says token is not in the wallet',
    notHeldHtml.includes('Token ini tidak ada di wallet yang terhubung'),
  )
  const unavailableHtml = renderOwnership(
    noKey.ok
      ? noKey.ownership
      : {
          status: 'unavailable',
          reason: 'test',
          walletAddress: TOP1_HOLDER,
          mint: JUP,
          holding: null,
          totalValueUsdSolana: null,
          totalHoldings: null,
          percentageOfSolanaWallet: null,
          pnl: {
            status: 'unavailable',
            realizedUsd: null,
            unrealizedUsd: null,
            averageBuyPriceUsd: null,
            totalBuyCount: null,
            totalSellCount: null,
          },
          fetchedAt: FETCHED_AT,
        },
  )
  check(
    'unavailable view shows the reason',
    unavailableHtml.includes('Kepemilikan tidak dapat ditampilkan'),
  )
  const pnlHtml = renderOwnership(pnlSummary)
  check(
    'PnL-available view shows realized PnL',
    pnlHtml.includes('Realized (sepanjang waktu)'),
  )
  check(
    'PnL-available view shows the average buy price',
    pnlHtml.includes('Harga beli rata-rata'),
  )

  // --- [10] WalletPanel SSR --------------------------------------------------------
  console.log('\n[10] WalletPanel SSR')
  installLocalStorageStub({})
  const disconnectedHtml = renderWalletPanel(new DummyReadOnlyAdapter(), JUP)
  check(
    'disconnected panel offers the connect button',
    disconnectedHtml.includes('Select Wallet'),
  )
  check(
    'disconnected panel says read-only, no signature',
    disconnectedHtml.includes('read-only, tanpa tanda tangan'),
  )
  installLocalStorageStub({ walletName: JSON.stringify('Dummy Read-Only') })
  const connectedAdapter = new DummyReadOnlyAdapter()
  await connectedAdapter.connect()
  const loadingHtml = renderWalletPanel(connectedAdapter, JUP)
  check(
    'connected+mint panel shows the loading state',
    loadingHtml.includes('Memuat kepemilikan…'),
    loadingHtml.slice(0, 300),
  )
  const noMemoHtml = renderWalletPanel(connectedAdapter, null)
  check(
    'connected+no-memo panel asks to analyse a token first',
    noMemoHtml.includes('Analisis token dulu'),
    noMemoHtml.slice(0, 300),
  )

  // --- [11] No sign/send call sites in src -----------------------------------------
  console.log('\n[11] No sign/send call sites in src/')
  const callRe = /\.(signTransaction|signMessage|signAllTransactions|sendTransaction|signIn)\s*\(/
  const hits: string[] = []
  for (const f of srcFiles(join(__dirname, '..', 'src'))) {
    const text = readFileSync(f, 'utf-8')
    if (callRe.test(text)) hits.push(f)
  }
  check('no .sign*/.sendTransaction( call in src/', hits.length === 0, hits.join(', '))

  // --- [12] Live mode ---------------------------------------------------------------
  if (LIVE) {
    console.log('\n[12] Live mode')
    const key = process.env.COINGECKO_API_KEY
    if (key) {
      const pro = new ProAdapter(key)
      const liveBalances = await pro.walletBalances(TOP1_HOLDER)
      const jupHolding = liveBalances.holdings.find((h) => h.address === JUP)
      check('live W1 returns 200 + JUP holding', jupHolding !== undefined)
      check(
        'live JUP balance is ~1.7e9',
        jupHolding !== undefined && Math.abs((jupHolding.balance ?? 0) - 1700000000.10888) < 1,
        String(jupHolding?.balance),
      )
      check(
        'live JUP price parses from price_usd',
        jupHolding !== undefined && jupHolding.priceUsd !== null && jupHolding.priceUsd > 0,
        String(jupHolding?.priceUsd),
      )
      const livePnl = await pro.walletPnl(TOP1_HOLDER)
      check('live W2 returns 200', livePnl !== undefined)
      console.log(
        `  live pnl: realized=${livePnl.realizedUsd} unrealized=${livePnl.unrealizedUsd} token_stats=${livePnl.tokenStats.length}`,
      )
      const liveRes = await handleWallet(
        { walletAddress: TOP1_HOLDER, mint: JUP },
        {
          pro,
          demo: undefined as never,
          geckoterminal: undefined as never,
          hasProKey: true,
        },
      )
      check('live handleWallet returns ok + held', liveRes.ok === true)
      if (liveRes.ok) {
        check('live ownership status is held', liveRes.ownership.status === 'held')
      }
    } else {
      console.log(
        '  SKIP live Pro checks — COINGECKO_API_KEY not in env (key lives in the Secure Vault; W1/W2 verified manually via the helper, see SPEC §8.1 item 4).',
      )
      const keyless = await handleWallet(
        { walletAddress: TOP1_HOLDER, mint: JUP },
        noKeySources(),
      )
      check('keyless handleWallet is unavailable (no network needed)', keyless.ok === true)
      if (keyless.ok) {
        check('keyless ownership status is unavailable', keyless.ownership.status === 'unavailable')
      }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed${failures.length > 0 ? ` — ${failures.join(', ')}` : ''}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('test-phase7 crashed:', err)
  process.exit(1)
})
