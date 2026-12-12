/**
 * Phase 11 verification: rank-1 closer part 2 (COMPARISON-RANK1 items
 * 3–7) — Solana RPC cross-check + Token-2022 extension audit + "why did
 * it move?" + verdict headline + language polish.
 *
 * Usage:
 *   npm run test:phase11            # fixture mode (deterministic, offline)
 *   npm run test:phase11 -- --live  # + live mode (Demo/GeckoTerminal, no
 *                                   # key; Pro checks are skipped when the
 *                                   # key is not in env — it lives in the
 *                                   # Secure Vault, see SPEC §8.1).
 *                                   # Live RPC: the public Solana RPC did
 *                                   # not answer from this VM in 60 s on
 *                                   # 11 Dec 2026 — if it does not answer
 *                                   # here either, the live RPC checks are
 *                                   # SKIPPED with an honest warning (the
 *                                   # memo must still issue), NOT faked.
 *
 * What is verified:
 *   [1] parseMintAccountData — legacy mint (revoked/active), short data,
 *       malformed COption tag.
 *   [2] TLV extension parsing — TransferFeeConfig / TransferHook /
 *       PermanentDelegate / NonTransferable / DefaultAccountState /
 *       MintCloseAuthority, unknown type, truncated tail, zero padding.
 *   [3] compareAuthority — CG "no" vs chain null, match, mismatch,
 *       CG unknown (null) → no comparison.
 *   [4] checkMintOnChain with a stub connection — ok (legacy + Token-2022),
 *       account missing, wrong owner, short data, invalid mint, timeout.
 *   [5] computeFlags with rpcCheck — chain wins over CoinGecko (RPC
 *       resolves a CG "unknown" into controls-revoked), mismatch red,
 *       rpc-verified green, Token-2022 extension flags, failed RPC →
 *       unknown flag, skipped RPC → no RPC flags.
 *   [6] computeVerdict — weights (red −20, yellow −5, unknown −2),
 *       clamp at 0, labels, deduction list.
 *   [7] explainMove — fixture bundle (direction, turnover, honesty line),
 *       unavailable when no 24h change exists.
 *   [8] handleDd end-to-end — stub RPC ok (8 sections, verdict, RPC
 *       section ok, verdict score +6 vs skipped), RPC failure → memo
 *       still issues with the RPC section "failed", RPC skipped →
 *       section "unavailable" + unknown flag.
 *   [9] MemoView SSR — verdict band + the two new sections render;
 *       polish: "Alert History" / "No alerts yet" /
 *       "Market cap" (no Indonesian "Riwayat Peringatan" /
 *       "Kapitalisasi Pasar" left in display text).
 *   [10] Live mode — JUP + bob memos issue with 8 sections and a
 *       verdict; when the live RPC answers, the chain values are
 *       reported and the rpc-verified/mismatch flag is asserted
 *       (whichever the chain says — the chain wins).
 *
 * Exit code 0 = all checks pass; 1 = any check fails.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PublicKey } from '@solana/web3.js'
import {
  DemoAdapter,
  GeckoTerminalAdapter,
  ProAdapter,
  type Fetcher,
  type SourceSet,
} from '../api/_coingecko.ts'
import { handleDd, clearDdCache } from '../api/dd.ts'
import { resolveToken } from '../api/_resolve.ts'
import {
  fetchTokenBundle,
  clearCategoriesCache,
  type TokenBundle,
} from '../api/_pipeline.ts'
import { computeFlags } from '../api/_flags.ts'
import {
  base58Decode,
  base58Encode,
  checkMintOnChain,
  compareAuthority,
  isValidPubkey,
  parseMintAccountData,
  RpcError,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  type RpcAccountInfo,
  type RpcConnection,
  type RpcMintCheck,
} from '../api/_solana.ts'
import { computeVerdict, verdictLabel } from '../api/_verdict.ts'
import { explainMove } from '../api/_move.ts'
import { SourceLog, type SourceEntry } from '../api/_evidence.ts'
import { MemoView } from '../src/components/MemoView.tsx'
import WatchlistPanel from '../src/components/WatchlistPanel.tsx'
import { PeersTable } from '../src/components/PeersTable.tsx'
import type {
  WatchAlert,
  WatchCheckRecord,
  WatchedToken,
} from '../src/lib/watchlist.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LIVE = process.argv.includes('--live')

// tsx compiles JSX in src/*.tsx with the classic runtime (the node
// tsconfig sets no jsx option), so the React identifier must exist
// globally when those components render.
;(globalThis as unknown as { React: typeof React }).React = React

const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const BOB = 'A3H3i6NApqJhuW17dXV6jdfKcJPmrRdz9dyAufWBXqnD'
const SYS = '11111111111111111111111111111111'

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

// --- Mint account builders (SPEC §3.3 layout, verified 11 Dec 2026) --------
function writeCOption(buf: Buffer, off: number, authority: string | null) {
  if (authority === null) {
    buf.writeUInt32LE(0, off)
    return
  }
  buf.writeUInt32LE(1, off)
  new PublicKey(authority).toBuffer().copy(buf, off + 4)
}

interface TestExtension {
  type: number
  data: Buffer
}

function makeMintBytes(opts: {
  mintAuthority?: string | null
  freezeAuthority?: string | null
  supply?: bigint
  decimals?: number
  extensions?: TestExtension[]
}): Buffer {
  const exts = opts.extensions ?? []
  const extLen = exts.reduce((n, e) => n + 4 + e.data.length, 0)
  const buf = Buffer.alloc(82 + extLen)
  writeCOption(buf, 0, opts.mintAuthority ?? null)
  buf.writeBigUInt64LE(opts.supply ?? 10_000_000_000n, 36)
  buf[44] = opts.decimals ?? 6
  buf[45] = 1
  writeCOption(buf, 46, opts.freezeAuthority ?? null)
  let off = 82
  for (const e of exts) {
    buf.writeUInt16LE(e.type, off)
    buf.writeUInt16LE(e.data.length, off + 2)
    e.data.copy(buf, off + 4)
    off += 4 + e.data.length
  }
  return buf
}

function transferFeeConfigData(maxBps: number): Buffer {
  const buf = Buffer.alloc(108)
  new PublicKey(SYS).toBuffer().copy(buf, 0)
  new PublicKey(SYS).toBuffer().copy(buf, 32)
  buf.writeBigUInt64LE(0n, 64)
  // older fee: epoch 0, max fee 0, bps 0
  buf.writeBigUInt64LE(0n, 72)
  buf.writeBigUInt64LE(0n, 80)
  buf.writeUInt16LE(0, 88)
  // newer fee: epoch 1, max fee 1_000_000, bps = maxBps
  buf.writeBigUInt64LE(1n, 90)
  buf.writeBigUInt64LE(1_000_000n, 98)
  buf.writeUInt16LE(maxBps, 106)
  return buf
}

function transferHookData(programId: string): Buffer {
  const buf = Buffer.alloc(64)
  // authority = zero pubkey (no authority)
  new PublicKey(programId).toBuffer().copy(buf, 32)
  return buf
}

function mintAccount(data: Buffer, owner: string): RpcAccountInfo {
  return { data, owner }
}

function stubConnection(
  info: RpcAccountInfo | null,
  opts?: { throwErr?: Error; never?: boolean },
): RpcConnection {
  return {
    async getAccountInfo() {
      if (opts?.throwErr) throw opts.throwErr
      if (opts?.never) return new Promise<never>(() => undefined)
      return info
    },
  }
}

/** A fake 'rpc' source entry, so flags that cite the RPC call have a
 * source id when computeFlags is called directly (in production
 * api/dd.ts records the real call before computing flags). */
function withRpcSource(bundle: TokenBundle): TokenBundle {
  const rpcEntry: SourceEntry = {
    id: 'S99',
    key: 'rpc',
    endpoint: 'POST https://api.mainnet-beta.solana.com (getAccountInfo)',
    fetchedAt: new Date().toISOString(),
    status: 200,
    sourceUpdatedAt: null,
    lastTradeTimestamp: null,
    rawSnippet: null,
  }
  return { ...bundle, sources: [...bundle.sources, rpcEntry] }
}

async function fixtureBundle(): Promise<TokenBundle> {
  const log = new SourceLog()
  const resolved = await resolveToken(MINT, fixtureSources(), log)
  if (resolved.status !== 'resolved') throw new Error('fixture resolution failed')
  return fetchTokenBundle(resolved, fixtureSources(), log)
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
    onAdd: () => undefined,
    onRemove: () => undefined,
    onCheckAll: () => undefined,
    onCheckOne: () => undefined,
    onClearAlerts: () => undefined,
    onSelect: () => undefined,
  }
}

async function main() {
  // --- [1] parseMintAccountData --------------------------------------------
  console.log('\n[1] parseMintAccountData')
  const legacy = parseMintAccountData(
    makeMintBytes({ mintAuthority: SYS, freezeAuthority: null }),
  )
  check('legacy mint parses', legacy !== null)
  check(
    'legacy mint authority read',
    legacy?.mintAuthority === SYS,
    `got ${legacy?.mintAuthority}`,
  )
  check('legacy freeze authority revoked', legacy?.freezeAuthority === null)
  check('legacy supply read', legacy?.supply === 10_000_000_000n)
  check('legacy decimals read', legacy?.decimals === 6)
  check('legacy has no extensions', (legacy?.extensions.length ?? -1) === 0)
  const revoked = parseMintAccountData(
    makeMintBytes({ mintAuthority: null, freezeAuthority: null }),
  )
  check(
    'both authorities revoked parse to null',
    revoked?.mintAuthority === null && revoked?.freezeAuthority === null,
  )
  check('short data returns null', parseMintAccountData(Buffer.alloc(40)) === null)
  const badTag = makeMintBytes({ mintAuthority: null })
  badTag.writeUInt32LE(7, 0)
  check('malformed COption tag returns null', parseMintAccountData(badTag) === null)

  // --- [2] TLV extension parsing -------------------------------------------
  console.log('\n[2] TLV extension parsing')
  const withExts = parseMintAccountData(
    makeMintBytes({
      mintAuthority: null,
      freezeAuthority: null,
      extensions: [
        { type: 1, data: transferFeeConfigData(500) },
        { type: 14, data: transferHookData(SYS) },
        { type: 12, data: new PublicKey(SYS).toBuffer() },
        { type: 9, data: Buffer.alloc(0) },
        { type: 6, data: Buffer.from([2]) },
        { type: 3, data: new PublicKey(SYS).toBuffer() },
        { type: 99, data: Buffer.from([1, 2, 3]) },
      ],
    }),
  )
  check('extensions parse', withExts !== null && withExts.extensions.length === 7)
  const byType = new Map((withExts?.extensions ?? []).map((e) => [e.type, e]))
  check(
    'TransferFeeConfig detail (maxFeeBps 500)',
    byType.get(1)?.detail?.maxFeeBps === 500,
    `got ${JSON.stringify(byType.get(1)?.detail)}`,
  )
  check(
    'TransferHook detail (programId)',
    byType.get(14)?.detail?.programId === SYS,
  )
  check(
    'PermanentDelegate detail',
    byType.get(12)?.detail?.delegate === SYS,
  )
  check('NonTransferable detail is empty object', JSON.stringify(byType.get(9)?.detail) === '{}')
  check(
    'DefaultAccountState frozen',
    byType.get(6)?.detail?.state === 'frozen',
  )
  check(
    'MintCloseAuthority detail',
    byType.get(3)?.detail?.authority === SYS,
  )
  check(
    'unknown extension type kept with null detail',
    byType.get(99)?.name === 'Extension 99' && byType.get(99)?.detail === null,
  )
  // Truncated TLV tail: a declared 64-byte TransferHook with only 10 bytes
  // present must not break the parse (base fields still returned).
  const truncated = Buffer.concat([
    makeMintBytes({ mintAuthority: null, freezeAuthority: null }),
    Buffer.from([14, 0, 64, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]),
  ])
  const truncParsed = parseMintAccountData(truncated)
  check(
    'truncated TLV tail stops parsing, base fields kept',
    truncParsed !== null && truncParsed.extensions.length === 0,
  )
  // Zero padding after the last extension stops parsing cleanly.
  const padded = Buffer.concat([
    makeMintBytes({
      mintAuthority: null,
      extensions: [{ type: 12, data: new PublicKey(SYS).toBuffer() }],
    }),
    Buffer.alloc(16),
  ])
  const padParsed = parseMintAccountData(padded)
  check(
    'zero padding after extensions ignored',
    padParsed !== null && padParsed.extensions.length === 1,
  )

  // --- [3] compareAuthority --------------------------------------------------
  console.log('\n[3] compareAuthority')
  check('CG "no" + chain null matches', compareAuthority('no', null).match === true)
  check(
    'same address matches',
    compareAuthority(SYS, SYS).match === true,
  )
  check(
    'different addresses mismatch',
    compareAuthority('no', SYS).match === false,
  )
  check(
    'CG unknown (null) → no comparison',
    compareAuthority(null, SYS).match === null &&
      compareAuthority(null, null).match === null,
  )
  check(
    'CG "no" + chain address mismatches',
    compareAuthority('no', SYS).match === false,
  )

  // --- [4] checkMintOnChain with a stub connection ---------------------------
  console.log('\n[4] checkMintOnChain (stub connection)')
  const legacyOk = await checkMintOnChain(
    MINT,
    stubConnection(mintAccount(makeMintBytes({ mintAuthority: null, freezeAuthority: null }), TOKEN_PROGRAM_ID)),
  )
  check('stub legacy mint ok', legacyOk.status === 'ok' && legacyOk.program === 'spl-token')
  check(
    'stub legacy authorities revoked',
    legacyOk.mintAuthority === null && legacyOk.freezeAuthority === null,
  )
  const t2022Ok = await checkMintOnChain(
    MINT,
    stubConnection(
      mintAccount(
        makeMintBytes({
          mintAuthority: null,
          freezeAuthority: null,
          extensions: [{ type: 12, data: new PublicKey(SYS).toBuffer() }],
        }),
        TOKEN_2022_PROGRAM_ID,
      ),
    ),
  )
  check('stub Token-2022 mint ok', t2022Ok.status === 'ok' && t2022Ok.program === 'token-2022')
  check(
    'stub Token-2022 extension parsed',
    t2022Ok.extensions.length === 1 && t2022Ok.extensions[0].type === 12,
  )
  const missing = await checkMintOnChain(MINT, stubConnection(null))
  check(
    'missing account → unavailable',
    missing.status === 'unavailable' && (missing.reason ?? '').includes('not found on the Solana chain'),
    `reason=${missing.reason}`,
  )
  const wrongOwner = await checkMintOnChain(
    MINT,
    stubConnection(mintAccount(makeMintBytes({}), SYS)),
  )
  check(
    'non-token owner → unavailable',
    wrongOwner.status === 'unavailable' && (wrongOwner.reason ?? '').includes('is not a token account'),
  )
  const shortData = await checkMintOnChain(
    MINT,
    stubConnection(mintAccount(Buffer.alloc(10), TOKEN_PROGRAM_ID)),
  )
  check(
    'short account data → failed',
    shortData.status === 'failed' && (shortData.reason ?? '').includes('data is invalid'),
  )
  let invalidThrew = false
  try {
    await checkMintOnChain('not-a-mint-address', stubConnection(null))
  } catch (err) {
    invalidThrew = err instanceof RpcError
  }
  check('invalid mint address throws RpcError', invalidThrew)
  let timeoutThrew = false
  const t0 = Date.now()
  try {
    await checkMintOnChain(MINT, stubConnection(null, { never: true }), 50)
  } catch (err) {
    timeoutThrew =
      err instanceof RpcError && err.message.includes('did not answer')
  }
  check(
    'never-answering RPC times out (RpcError, fast)',
    timeoutThrew && Date.now() - t0 < 2000,
    `took ${Date.now() - t0} ms`,
  )

  // --- [4b] base58 codec + no web3.js on the server path ---------------------
  // Phase 9 regression: @solana/web3.js (CJS, dynamic require("buffer"))
  // crashed the Vercel ESM serverless function at invocation. _solana.ts
  // must stay dependency-free; the codec must match PublicKey exactly.
  console.log('\n[4b] base58 codec + server path free of web3.js')
  for (const addr of [TOKEN_PROGRAM_ID, TOKEN_2022_PROGRAM_ID, MINT, SYS]) {
    const decoded = base58Decode(addr)
    check(
      `base58 roundtrip ${addr.slice(0, 8)}…`,
      decoded !== null &&
        decoded.length === 32 &&
        base58Encode(decoded) === addr &&
        Buffer.from(decoded).equals(new PublicKey(addr).toBuffer()),
    )
  }
  check(
    'base58 all-zero pubkey encodes as 32 ones',
    base58Encode(new Uint8Array(32)) === '1'.repeat(32),
  )
  check('base58 rejects non-alphabet chars', base58Decode('0OIl') === null)
  check('isValidPubkey accepts JUP mint', isValidPubkey(MINT))
  check('isValidPubkey rejects short string', !isValidPubkey('abc'))
  const solanaSrc = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '..', 'api', '_solana.ts'),
    'utf8',
  )
  check(
    'api/_solana.ts does not import @solana/web3.js (Vercel ESM crash)',
    !/from\s+['"]@solana\/web3\.js['"]/.test(solanaSrc),
  )

  // --- [5] computeFlags with rpcCheck ----------------------------------------
  console.log('\n[5] computeFlags with rpcCheck')
  const bundle = withRpcSource(await fixtureBundle())
  // Fixture CoinGecko reports both authorities revoked ("no").
  check(
    'fixture CG authority is revoked ("no")',
    bundle.identity?.mintAuthority === 'no' &&
      bundle.identity?.freezeAuthority === 'no',
  )
  const rpcOkCheck: RpcMintCheck = {
    status: 'ok',
    reason: null,
    program: 'spl-token',
    mintAuthority: null,
    freezeAuthority: null,
    extensions: [],
    fetchedAt: new Date().toISOString(),
  }
  const flagsOk = computeFlags(bundle, null, rpcOkCheck)
  check(
    'chain agrees with CG → rpc-verified green',
    flagsOk.some((f) => f.id === 'rpc-verified' && f.status === 'green'),
  )
  check(
    'controls-revoked green present',
    flagsOk.some((f) => f.id === 'controls-revoked' && f.status === 'green'),
  )
  // The chain RESOLVES a CoinGecko "unknown": with identity authorities
  // null (unreported), the RPC answer (revoked) turns the two unknown
  // flags into the controls-revoked green flag.
  const bundleCgUnknown: TokenBundle = {
    ...bundle,
    identity: bundle.identity
      ? { ...bundle.identity, mintAuthority: null, freezeAuthority: null }
      : null,
  }
  const flagsResolved = computeFlags(bundleCgUnknown, null, rpcOkCheck)
  check(
    'RPC resolves CG unknown into controls-revoked green',
    flagsResolved.some((f) => f.id === 'controls-revoked' && f.status === 'green'),
  )
  check(
    'authority unknown flags gone once chain answers',
    !flagsResolved.some((f) => f.id === 'mint-authority') &&
      !flagsResolved.some((f) => f.id === 'freeze-authority'),
  )
  check(
    'no rpc-verified when CG reported nothing to compare',
    !flagsResolved.some((f) => f.id === 'rpc-verified'),
  )
  check(
    'RPC flags cite the rpc source',
    flagsOk
      .filter((f) => f.id.startsWith('rpc-') || f.id === 'controls-revoked')
      .every((f) => f.sourceIds.length > 0),
  )
  // Chain disagrees with CoinGecko: CG said revoked, chain says active.
  const bundleCgRevoked: TokenBundle = {
    ...bundle,
    identity: bundle.identity
      ? { ...bundle.identity, mintAuthority: 'no', freezeAuthority: 'no' }
      : null,
  }
  const rpcMismatch: RpcMintCheck = {
    ...rpcOkCheck,
    mintAuthority: SYS,
  }
  const flagsMismatch = computeFlags(bundleCgRevoked, null, rpcMismatch)
  check(
    'mismatch → rpc-mint-mismatch red',
    flagsMismatch.some((f) => f.id === 'rpc-mint-mismatch' && f.status === 'red'),
  )
  check(
    'chain wins: mint-authority flag shows the chain address',
    flagsMismatch.some(
      (f) => f.id === 'mint-authority' && f.status === 'red' && f.observed === SYS,
    ),
  )
  check(
    'mismatch → no controls-revoked, no rpc-verified',
    !flagsMismatch.some((f) => f.id === 'controls-revoked') &&
      !flagsMismatch.some((f) => f.id === 'rpc-verified'),
  )
  const rpcAgree: RpcMintCheck = { ...rpcOkCheck }
  const flagsAgree = computeFlags(bundleCgRevoked, null, rpcAgree)
  check(
    'agreement → rpc-verified green',
    flagsAgree.some((f) => f.id === 'rpc-verified' && f.status === 'green'),
  )
  // Token-2022 extensions.
  const rpcT2022: RpcMintCheck = {
    status: 'ok',
    reason: null,
    program: 'token-2022',
    mintAuthority: null,
    freezeAuthority: null,
    extensions: [
      { type: 12, name: 'PermanentDelegate', detail: { delegate: SYS } },
      { type: 14, name: 'TransferHook', detail: { authority: null, programId: SYS } },
      { type: 1, name: 'TransferFeeConfig', detail: { maxFeeBps: 500 } },
      { type: 9, name: 'NonTransferable', detail: {} },
      { type: 6, name: 'DefaultAccountState', detail: { state: 'frozen' } },
      { type: 3, name: 'MintCloseAuthority', detail: { authority: SYS } },
    ],
    fetchedAt: new Date().toISOString(),
  }
  const flagsT2022 = computeFlags(bundleCgRevoked, null, rpcT2022)
  check(
    'permanent delegate → red flag',
    flagsT2022.some((f) => f.id === 'token2022-permanent-delegate' && f.status === 'red'),
  )
  check(
    'transfer hook → yellow flag',
    flagsT2022.some((f) => f.id === 'token2022-transfer-hook' && f.status === 'yellow'),
  )
  check(
    'transfer fee → yellow flag showing 500 bps',
    flagsT2022.some(
      (f) =>
        f.id === 'token2022-transfer-fee' &&
        f.status === 'yellow' &&
        f.observed.includes('500'),
    ),
  )
  check(
    'non-transferable → red flag',
    flagsT2022.some((f) => f.id === 'token2022-non-transferable' && f.status === 'red'),
  )
  check(
    'default-frozen → red flag',
    flagsT2022.some((f) => f.id === 'token2022-default-frozen' && f.status === 'red'),
  )
  check(
    'mint close authority → yellow flag',
    flagsT2022.some((f) => f.id === 'token2022-mint-close' && f.status === 'yellow'),
  )
  // RPC failed / skipped.
  const rpcFailed: RpcMintCheck = {
    status: 'failed',
    reason: 'Solana RPC did not answer within 8 seconds.',
    program: null,
    mintAuthority: null,
    freezeAuthority: null,
    extensions: [],
    fetchedAt: new Date().toISOString(),
  }
  const flagsFailed = computeFlags(bundle, null, rpcFailed)
  check(
    'failed RPC → rpc-check unknown flag',
    flagsFailed.some((f) => f.id === 'rpc-check' && f.status === 'unknown'),
  )
  const flagsSkipped = computeFlags(bundle, null, null)
  check(
    'skipped RPC → no RPC/Token-2022 flags at all',
    !flagsSkipped.some(
      (f) => f.id.startsWith('rpc-') || f.id.startsWith('token2022-'),
    ),
  )

  // --- [6] computeVerdict ----------------------------------------------------
  console.log('\n[6] computeVerdict')
  const mkFlag = (id: string, status: 'red' | 'yellow' | 'unknown') => ({
    id,
    name: id,
    status,
    observed: 'x',
    threshold: 'y',
    note: 'z',
    sourceIds: ['S1'],
  })
  const vEmpty = computeVerdict([])
  check('no flags → score 100', vEmpty.score === 100)
  check('no flags → Low risk', vEmpty.label === 'Low risk')
  check('no flags → no deductions', vEmpty.deductions.length === 0)
  const vOneRed = computeVerdict([mkFlag('a', 'red')])
  check('1 red → 80', vOneRed.score === 80)
  const vMixed = computeVerdict([
    mkFlag('a', 'red'),
    mkFlag('b', 'red'),
    mkFlag('c', 'yellow'),
    mkFlag('d', 'unknown'),
  ])
  check('2 red + 1 yellow + 1 unknown → 53', vMixed.score === 53, `got ${vMixed.score}`)
  check('mixed → High risk', vMixed.label === 'High risk')
  check(
    'deductions list the four flags with weights',
    vMixed.deductions.length === 4 &&
      vMixed.deductions.map((d) => d.points).join(',') === '20,20,5,2',
    JSON.stringify(vMixed.deductions.map((d) => d.points)),
  )
  const vMany = computeVerdict(
    Array.from({ length: 6 }, (_, i) => mkFlag(`r${i}`, 'red')),
  )
  check('6 reds → clamped at 0', vMany.score === 0)
  check('label boundaries', [
    verdictLabel(80) === 'Low risk',
    verdictLabel(79) === 'Moderate risk',
    verdictLabel(60) === 'Moderate risk',
    verdictLabel(59) === 'High risk',
    verdictLabel(40) === 'High risk',
    verdictLabel(39) === 'Very high risk',
    verdictLabel(0) === 'Very high risk',
  ].every(Boolean))

  // --- [7] explainMove ---------------------------------------------------------
  console.log('\n[7] explainMove')
  const move = explainMove(bundle)
  check('fixture move is ok', move.status === 'ok')
  check(
    'fixture move direction down (change −7.01%)',
    move.direction === 'down' && move.change24hPct !== null && move.change24hPct < 0,
    `change=${move.change24hPct}`,
  )
  check(
    'fixture turnover ~0.37% (volume $2.34M / mcap $626.79M)',
    move.turnoverPct !== null && move.turnoverPct > 0.3 && move.turnoverPct < 0.5,
    `turnover=${move.turnoverPct}`,
  )
  check(
    'fixture peers move the same way (median −4.82%)',
    move.peerDirection === 'same' &&
      move.peerMedianChangePct !== null &&
      move.peerMedianChangePct < -4 &&
      move.peerMedianChangePct > -6,
    `median=${move.peerMedianChangePct}`,
  )
  check(
    'move lines end with the honesty note',
    move.lines.length >= 2 &&
      (move.lines[move.lines.length - 1]?.text ?? '').includes('correlation'),
  )
  const emptyBundle: TokenBundle = {
    mint: MINT,
    coinId: null,
    name: 'Test',
    symbol: 'TEST',
    resolvedVia: 'mint',
    identity: null,
    market: null,
    pools: [],
    ohlcv: [],
    topHolders: null,
    holdersChart: [],
    coin: null,
    marketChart: null,
    peers: [],
    peerCategory: null,
    peerCategoryName: null,
    sections: {},
    sources: [],
    fetchedAt: new Date().toISOString(),
  }
  const moveEmpty = explainMove(emptyBundle)
  check(
    'no 24h change → move unavailable',
    moveEmpty.status === 'unavailable' &&
      (moveEmpty.reason ?? '').includes('is unavailable'),
    `reason=${moveEmpty.reason}`,
  )

  // --- [8] handleDd end-to-end -------------------------------------------------
  console.log('\n[8] handleDd end-to-end (stub RPC)')
  const stubOkConn = stubConnection(
    mintAccount(makeMintBytes({ mintAuthority: null, freezeAuthority: null }), TOKEN_PROGRAM_ID),
  )
  clearDdCache()
  clearCategoriesCache()
  const ddOk = await handleDd({ query: MINT }, fixtureSources(), null, stubOkConn)
  check('stub-RPC handleDd returns ok', ddOk.ok === true)
  let okScore: number | null = null
  if (ddOk.ok) {
    const m = ddOk.memo
    okScore = m.verdict.score
    check('memo has 8 sections', m.sections.length === 8, `got ${m.sections.length}`)
    check('verdict present with a numeric score', typeof m.verdict.score === 'number')
    check(
      'RPC section ok',
      m.sections.find((s) => s.title.startsWith('Onchain Verification'))?.status === 'ok',
    )
    check(
      'move section ok',
      m.sections.find((s) => s.title.startsWith('Why Did'))?.status === 'ok',
    )
    check(
      'rpcCheck recorded as spl-token',
      m.rpcCheck?.status === 'ok' && m.rpcCheck?.program === 'spl-token',
    )
    check(
      'RPC call recorded in Sources',
      m.sources.some((s) => s.key === 'rpc' && s.status === 200),
    )
    check(
      'controls-revoked green present (chain resolved CG unknown)',
      m.flags.some((f) => f.id === 'controls-revoked' && f.status === 'green'),
    )
    check(
      'summary carries the verdict score',
      m.summary.includes(`Due-diligence score: ${m.verdict.score}/100`),
    )
    check(
      'facts include F8 verdict + F9 move',
      m.facts['F8-verdict'] !== undefined && m.facts['F9-move'] !== undefined,
    )
    console.log(`  stub-RPC memo verdict: ${m.verdict.score}/100 (${m.verdict.label})`)
  }
  clearDdCache()
  clearCategoriesCache()
  const ddSkip = await handleDd({ query: MINT }, fixtureSources(), null, null)
  check('skipped-RPC handleDd returns ok', ddSkip.ok === true)
  if (ddSkip.ok) {
    const m = ddSkip.memo
    check(
      'skipped RPC → section unavailable',
      m.sections.find((s) => s.title.startsWith('Onchain Verification'))?.status === 'unavailable',
    )
    check(
      'skipped RPC → rpc-check unknown flag',
      m.flags.some((f) => f.id === 'rpc-check' && f.status === 'unknown'),
    )
    check(
      'skipped RPC → 8 sections still',
      m.sections.length === 8,
    )
    if (okScore !== null) {
      // The fixture CG already reports both authorities revoked, so the
      // chain only confirms — the single difference is the rpc-check
      // unknown flag (−2) that the skipped run carries.
      check(
        'stub-RPC verdict is exactly 2 points higher than skipped (rpc-check unknown resolved)',
        m.verdict.score === okScore - 2,
        `ok=${okScore} skip=${m.verdict.score}`,
      )
    }
  }
  clearDdCache()
  clearCategoriesCache()
  const ddThrow = await handleDd(
    { query: MINT },
    fixtureSources(),
    null,
    stubConnection(null, { throwErr: new Error('boom') }),
  )
  check('throwing-RPC handleDd returns ok (memo still issues)', ddThrow.ok === true)
  if (ddThrow.ok) {
    check(
      'throwing RPC → section failed',
      ddThrow.memo.sections.find((s) => s.title.startsWith('Onchain Verification'))?.status === 'failed',
    )
    check(
      'throwing RPC → reason recorded',
      (ddThrow.memo.sections.find((s) => s.title.startsWith('Onchain Verification'))?.reason ?? '').includes('boom'),
    )
  }

  // --- [9] MemoView SSR + polish ----------------------------------------------
  console.log('\n[9] MemoView SSR + polish')
  clearDdCache()
  clearCategoriesCache()
  const ddView = await handleDd({ query: MINT }, fixtureSources(), null, stubOkConn)
  check('SSR fixture handleDd returns ok', ddView.ok === true)
  if (ddView.ok) {
    const html = renderToStaticMarkup(
      <MemoView memo={ddView.memo} onRefresh={() => undefined} />,
    )
    check('verdict band renders', html.includes('Due-diligence score'))
    check(
      'verdict band shows the score',
      html.includes(`${ddView.memo.verdict.score}`) &&
        html.includes(ddView.memo.verdict.label),
    )
    check('RPC section renders', html.includes('Onchain Verification (RPC)'))
    check('move section renders', html.includes('Why Did the Price Move?'))
    check(
      'footer states the verdict weights',
      html.includes('red flags −20'),
    )
    const peersHtml = renderToStaticMarkup(
      <PeersTable
        peers={ddView.memo.peers}
        peerCategory={ddView.memo.peerCategory}
        reason={null}
        marketsSourceId={null}
      />,
    )
    check('PeersTable says Market cap', peersHtml.includes('Market cap'))
    check('no Indonesian "Kapitalisasi Pasar" left in PeersTable', !peersHtml.includes('Kapitalisasi Pasar'))
    const panelHtml = renderToStaticMarkup(<WatchlistPanel {...emptyPanelProps()} />)
    check('WatchlistPanel says Alert History', panelHtml.includes('Alert History'))
    check('WatchlistPanel says No alerts yet', panelHtml.includes('No alerts yet'))
    check('no Indonesian "Riwayat Peringatan" left', !panelHtml.includes('Riwayat Peringatan'))
    check('no Indonesian "Belum ada peringatan" left', !panelHtml.includes('Belum ada peringatan'))
  }

  // --- [10] Live mode ------------------------------------------------------------
  if (LIVE) {
    console.log('\n[10] Live mode (JUP + bob, real RPC)')
    clearDdCache()
    clearCategoriesCache()
    const live = await handleDd({ query: 'JUP' })
    check('live handleDd returns ok for JUP', live.ok === true)
    if (live.ok) {
      const m = live.memo
      check('live memo has 8 sections', m.sections.length === 8, `got ${m.sections.length}`)
      check('live memo has a verdict', typeof m.verdict.score === 'number')
      console.log(`  live JUP verdict: ${m.verdict.score}/100 (${m.verdict.label})`)
      console.log(
        `  live JUP RPC: status=${m.rpcCheck?.status} program=${m.rpcCheck?.program} mint=${m.rpcCheck?.mintAuthority} freeze=${m.rpcCheck?.freezeAuthority} reason=${m.rpcCheck?.reason}`,
      )
      if (m.rpcCheck?.status === 'ok') {
        check(
          'live RPC answered: chain agrees or disagrees (one of the two flags present)',
          m.flags.some(
            (f) =>
              f.id === 'rpc-verified' ||
              f.id === 'rpc-mint-mismatch' ||
              f.id === 'rpc-freeze-mismatch',
          ),
        )
        check(
          'live RPC program is a token program',
          m.rpcCheck.program === 'spl-token' || m.rpcCheck.program === 'token-2022',
        )
      } else {
        console.log(
          '  SKIP (honest): live RPC did not answer from this VM — live RPC verification NOT PROVEN; the memo still issues with the RPC section "unavailable".',
        )
        check(
          'live RPC down → RPC section is failed/unavailable, memo still issues',
          ['failed', 'unavailable'].includes(
            m.sections.find((s) => s.title.startsWith('Onchain Verification'))?.status ?? '',
          ),
        )
      }
    }
    clearDdCache()
    clearCategoriesCache()
    const liveBob = await handleDd({ query: BOB })
    check('live handleDd returns ok for bob (by mint)', liveBob.ok === true)
    if (liveBob.ok) {
      check('live bob memo has 8 sections', liveBob.memo.sections.length === 8)
      console.log(
        `  live bob RPC: status=${liveBob.memo.rpcCheck?.status} program=${liveBob.memo.rpcCheck?.program} reason=${liveBob.memo.rpcCheck?.reason}`,
      )
    }
  }

  console.log(`\n${passed} passed, ${failed} failed${failures.length > 0 ? ` — ${failures.join(', ')}` : ''}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('test-phase11 crashed:', err)
  process.exit(1)
})
