/**
 * Deterministic memo renderer (SPEC §5.2, Fase 3).
 *
 * The memo is a JSON document rendered WITHOUT an LLM: fixed templates,
 * fixed wording, numbers straight from the bundle. The LLM (Fase 6) only
 * writes the "Analisis Agen" section later — nothing else.
 *
 * Structure (SPEC §5.2.1): 8 sections + summary + sources. The final
 * summary (§5.2.4) is a fixed template; ONLY the counts and the list of
 * triggered flags vary. A source [S#] is always attached to each key fact.
 * If a section's data is missing, the section is rendered as "tidak
 * tersedia" with the reason — never invented numbers.
 */
import type { TokenBundle } from './_pipeline.ts'
import type { RiskFlag } from './_flags.ts'
import type { SellWatchResult } from './_sellwatch.ts'
import type { HolderSnapshot } from './_snapshot.ts'
import type { Peer, TopHolder } from './_types.ts'
import {
  sourceIdsForKey,
  type DerivedProvenance,
  type SourceEntry,
} from './_evidence.ts'
import { computeVerdict, type MemoVerdict } from './_verdict.ts'
import { explainMove, type MoveExplanation } from './_move.ts'
import type { RpcMintCheck } from './_solana.ts'

export interface MemoSource {
  id: string
  key: string
  endpoint: string
  fetchedAt: string
  status: number | 'error'
  /** When the provider last updated this data (null when not reported). */
  sourceUpdatedAt: string | null
  /** Latest trade timestamp seen (trades call only, else null). */
  lastTradeTimestamp: string | null
  /** Small excerpt of the raw values used (never a full payload). */
  rawSnippet: Record<string, unknown> | null
}

export type { DerivedProvenance }

export interface MemoSection {
  title: string
  status: 'ok' | 'unavailable' | 'failed'
  reason: string | null
  body: string
}

export interface MemoFlag {
  id: string
  name: string
  status: string
  observed: string
  threshold: string
  note: string
  sourceIds: string[]
}

/**
 * LLM synthesis result (SPEC §5.2, Fase 6). Filled by api/dd.ts via
 * synthesizeAnalysis (api/_llm.ts) — renderMemo leaves it null. `source`
 * is honest: 'llm' only when the Gemini text survived validation,
 * 'template' when the deterministic fallback was used. `model` names
 * the model that actually answered (null in template mode).
 * `removedSentences` counts LLM sentences deleted by post-LLM number
 * validation (each replaced by the marker in the text).
 */
export interface MemoAnalysis {
  narrative: string
  agentAnalysis: string
  source: 'llm' | 'template'
  model: string | null
  removedSentences: number
  /** Why the template was used (sanitised, never contains a key).
   * Null when source is 'llm'. Fase 9: a silent LLM failure on the live
   * deploy was undiagnosable — the reason now travels with the memo,
   * like every other unavailable section. */
  fallbackReason: string | null
}

export interface SellWatchEventOut {
  address: string
  label: string | null
  decreasePctOfWallet: number
  decreasePctOfReserve: number | null
  size: string
  sellLabel: string
  detectedAt: string
  explorerUrl: string
  confirmingTxUrl: string | null
  note: string | null
  /** Provenance entry for the computed decrease percentages (null when none). */
  derivedId: string | null
}

export interface MemoDocument {
  token: {
    mint: string
    ticker: string | null
    name: string | null
    marketCapRank: number | null
    fdvUsd: number | null
  }
  fetchedAt: string
  summary: string
  sections: MemoSection[]
  flags: MemoFlag[]
  sellWatch: {
    status: string
    reason: string | null
    sellingWallets: number
    events: SellWatchEventOut[]
    inflows: SellWatchResult['inflows']
    coordinated: boolean
    totalBig: boolean
    /** Source ids behind the Sell Watch diff (the top-holders call). */
    sourceIds: string[]
  } | null
  sources: MemoSource[]
  /**
   * Provenance for numbers the agent COMPUTED from API data (SPEC §1.3.1):
   * 24h high/low from the last OHLCV candle, pool age, Sell Watch decrease
   * percentages. Each entry names its formula, displayed value and the
   * source ids it was computed from — API numbers and agent-computed
   * numbers are never mixed up.
   */
  derived: DerivedProvenance[]
  /** Fresh snapshot the client stores (localStorage) for the next refresh. */
  snapshot: HolderSnapshot | null
  /**
   * Price series for the UI sparkline (Fase 5): 30-day market chart (C2)
   * when the token is listed, else the top pool's OHLCV closes (L2).
   * Null when neither series exists. Points are [timestamp_ms, price_usd].
   */
  chart: { label: string; points: Array<[number, number]> } | null
  /**
   * Structured top holders for the UI table (Fase 5): the section body
   * carries the same top-10 as text, but the table needs addresses, labels
   * and values as data (links to the explorer, "tanpa label" handling,
   * expand to all 40).
   */
  holders: { lastUpdatedAt: string | null; holders: TopHolder[] } | null
  /** Structured category peers for the UI table (Fase 5). */
  peers: Peer[]
  /** Human-readable peer category name (Fase 5 polish, see pipeline.ts). */
  peerCategory: string | null
  /** Facts referenced by the template: each has a source id. */
  facts: Record<string, { value: string; sourceIds: string[] }>
  /**
   * LLM synthesis (SPEC §5.2, Fase 6): narrative summary + "Analisis
   * Agen". Null until api/dd.ts fills it via synthesizeAnalysis.
   */
  analysis: MemoAnalysis | null
  /**
   * Watchlist state (SPEC §2.5.2, Fase 10): the numbers the watchlist
   * compares between checks — current price, top-pool reserve, and the
   * number of red flags. Plain numbers (not formatted strings) so the
   * client can diff them deterministically. Nulls mean "not available",
   * never 0.
   */
  watch: {
    priceUsd: number | null
    reserveUsd: number | null
    redFlags: number
  }
  /**
   * Verdict headline (SPEC §5.3.1, Fase 11): one 0–100 score computed
   * from the flags above (red −20, yellow −5, unknown −2). The weights
   * are published in SPEC + README; the deduction list makes the score
   * auditable against the Flags panel.
   */
  verdict: MemoVerdict
  /** "Why did it move?" explainer (SPEC §2.9, Fase 11). Null only when
   * renderMemo was called without it (never in production). */
  move: MoveExplanation | null
  /** Raw RPC cross-check result (SPEC §3.3, Fase 11) for the UI. */
  rpcCheck: RpcMintCheck | null
}

function pct(v: number): string {
  return `${v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}

function usd(v: number | null, digits = 2): string {
  if (v === null) return 'tidak tersedia'
  if (v >= 1_000_000_000) {
    return `$${(v / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} miliar`
  }
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`
  }
  return `$${v.toLocaleString('id-ID', { minimumFractionDigits: 0, maximumFractionDigits: digits })}`
}

function num(v: number | null, digits = 0): string {
  if (v === null) return 'tidak tersedia'
  return v.toLocaleString('id-ID', { maximumFractionDigits: digits })
}

function srcRef(ids: string[]): string {
  return ids.length > 0 ? `[${ids.join(', ')}]` : ''
}

/** Map the bundle's source log to memo sources (full §1.3.1 schema). */
export function memoSources(bundle: TokenBundle): MemoSource[] {
  return bundle.sources.map((s: SourceEntry) => ({
    id: s.id,
    key: s.key,
    endpoint: s.endpoint,
    fetchedAt: s.fetchedAt,
    status: s.status,
    sourceUpdatedAt: s.sourceUpdatedAt ?? null,
    lastTradeTimestamp: s.lastTradeTimestamp ?? null,
    rawSnippet: s.rawSnippet ?? null,
  }))
}

export function renderMemo(
  bundle: TokenBundle,
  flags: RiskFlag[],
  sellWatch: SellWatchResult | null,
  rpcCheck: RpcMintCheck | null = null,
): MemoDocument {
  const facts: MemoDocument['facts'] = {}
  const sources = memoSources(bundle)
  const derived: DerivedProvenance[] = []
  const srcIdsFor = (key: string): string[] =>
    sourceIdsForKey(bundle.sources, key)
  const fact = (key: string, value: string, ids: string[]) => {
    facts[key] = { value, sourceIds: ids }
  }
  /** Register one derived (agent-computed) number; returns its D-id. */
  const der = (
    label: string,
    formula: string,
    value: string,
    ids: string[],
  ): string => {
    const id = `D${derived.length + 1}`
    derived.push({ id, label, formula, value, sourceIds: ids })
    return id
  }
  const derRef = (id: string | null): string => (id ? ` [${id}]` : '')

  const identity = bundle.identity
  const market = bundle.market
  const ticker = bundle.symbol
  const name = bundle.name
  const coinSrc = srcIdsFor('info')
  const marketSrc = srcIdsFor('market')
  // M1's included top pools come from the token-data call, so when no
  // separate /pools call was made the pools data is sourced from it.
  const poolsSrc =
    srcIdsFor('pools').length > 0 ? srcIdsFor('pools') : marketSrc
  const ohlcvSrc = srcIdsFor('ohlcv')
  const holdersSrc = srcIdsFor('holders')
  const coinDataSrc = srcIdsFor('coin')
  const categoriesSrc = srcIdsFor('categories')
  const marketsSrc = srcIdsFor('markets')

  const fdvUsd = market?.fdvUsd ?? null
  const priceUsd = market?.priceUsd ?? null

  // --- Derived provenance, computed before the sections ----------------------
  // 24h high/low are read off the last (current-day) OHLCV candle — a
  // computation, not a raw API field, so they get a D-entry each.
  const ohlcvRows = bundle.ohlcv
  const lastCandle = ohlcvRows.length > 0 ? ohlcvRows[ohlcvRows.length - 1] : null
  const high24hDerId =
    lastCandle !== null
      ? der(
          'Harga tertinggi 24 jam',
          'high dari candle harian terakhir (hari berjalan) OHLCV pool teratas',
          `$${lastCandle[2].toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`,
          ohlcvSrc,
        )
      : null
  const low24hDerId =
    lastCandle !== null
      ? der(
          'Harga terendah 24 jam',
          'low dari candle harian terakhir (hari berjalan) OHLCV pool teratas',
          `$${lastCandle[3].toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`,
          ohlcvSrc,
        )
      : null
  // Pool age is only displayed through its flag (when < 7 days); its
  // observed value is the computed age, so it gets a D-entry then.
  const poolAgeFlag = flags.find(
    (f) => f.id === 'pool-age' && f.status === 'yellow',
  )
  const poolAgeDerId = poolAgeFlag
    ? der(
        'Umur pool',
        'waktu sekarang − pool_created_at pool teratas',
        poolAgeFlag.observed,
        poolsSrc,
      )
    : null
  // Sell Watch decrease percentages are computed from the snapshot diff.
  const sellEventDerIds = new Map<string, string>()
  if (sellWatch && sellWatch.status === 'ok') {
    for (const e of sellWatch.events) {
      const value =
        e.decreasePctOfReserve !== null
          ? `${pct(e.decreasePctOfWallet)} dari saldo dompet; ${pct(e.decreasePctOfReserve)} dari pool reserve`
          : `${pct(e.decreasePctOfWallet)} dari saldo dompet`
      sellEventDerIds.set(
        e.address,
        der(
          `Penurunan saldo ${e.address.slice(0, 8)}…`,
          '(saldo sebelum − saldo sesudah) / saldo sebelum × 100% dari saldo dompet; % reserve = penurunan USD / pool reserve × 100%',
          value,
          holdersSrc,
        ),
      )
    }
    if (sellWatch.totalBig) {
      const totalValue =
        sellWatch.totalDecreasePctOfTop10 !== null
          ? `${pct(sellWatch.totalDecreasePctOfTop10)} dari kepemilikan top-10`
          : sellWatch.totalDecreasePctOfReserve !== null
            ? `${pct(sellWatch.totalDecreasePctOfReserve)} dari pool reserve`
            : 'total penurunan besar'
      der(
        'Total penurunan top-10',
        'total penurunan / total kepemilikan top-10 sebelumnya × 100% (atau total penurunan USD / pool reserve × 100%)',
        totalValue,
        holdersSrc,
      )
    }
  }

  // --- Verdict + move (Fase 11) --------------------------------------------
  // Computed from the flags/bundle above so the facts and sections below
  // can cite them. The verdict derives from the flags; the move explainer
  // derives from the fetched market/pool/peer data — both deterministic.
  const verdict = computeVerdict(flags)
  const move = explainMove(bundle)
  if (move.turnoverPct !== null) {
    der(
      'Perputaran volume 24 jam',
      'volume 24j ÷ market cap (atau FDV bila market cap tidak ada) × 100%',
      `${pct(move.turnoverPct)}`,
      marketSrc,
    )
  }
  if (move.buySellImbalancePct !== null) {
    der(
      'Selisih beli/jual pool teratas',
      '|beli − jual| ÷ (beli + jual) × 100% (transaksi 24j pool teratas)',
      `${pct(Math.abs(move.buySellImbalancePct))}`,
      poolsSrc,
    )
  }
  if (move.topPoolSharePct !== null) {
    der(
      'Pangsa volume pool teratas',
      'volume 24j pool teratas ÷ volume 24j token × 100%',
      `${pct(move.topPoolSharePct)}`,
      poolsSrc,
    )
  }
  if (move.peerMedianChangePct !== null) {
    der(
      'Median perubahan 24j pembanding',
      'median perubahan 24j pembanding se-kategori',
      `${move.peerMedianChangePct >= 0 ? '+' : ''}${pct(move.peerMedianChangePct)}`,
      marketsSrc,
    )
  }

  // --- Facts (each with a source id) ----------------------------------------
  fact('F1-price', priceUsd !== null ? `$${priceUsd.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}` : 'tidak tersedia', marketSrc)
  fact('F2-fdv', fdvUsd !== null ? usd(fdvUsd) : 'tidak tersedia', marketSrc)
  fact('F3-gt-score', identity?.gtScore !== null && identity?.gtScore !== undefined ? num(identity.gtScore, 2) : 'tidak tersedia', coinSrc)
  fact('F4-holders', identity?.holdersCount !== null && identity?.holdersCount !== undefined ? num(identity.holdersCount) : 'tidak tersedia', coinSrc)
  fact('F5-top10', identity?.holdersDistribution.top10 !== null && identity?.holdersDistribution.top10 !== undefined ? pct(identity.holdersDistribution.top10) : 'tidak tersedia', coinSrc)
  fact('F6-reserve', bundle.pools[0]?.reserveUsd !== null && bundle.pools[0]?.reserveUsd !== undefined ? usd(bundle.pools[0].reserveUsd) : 'tidak tersedia', poolsSrc)
  fact('F7-volume24h', market?.volume24hUsd !== null && market?.volume24hUsd !== undefined ? usd(market.volume24hUsd) : 'tidak tersedia', marketSrc)
  // F8 verdict: a computed number, so its sources are the sources of the
  // flags it is computed from (the deduction list in the verdict).
  fact(
    'F8-verdict',
    `Skor due-diligence ${verdict.score}/100 (${verdict.label})`,
    [...new Set(flags.flatMap((f) => f.sourceIds))],
  )
  // F9 move: the 24h change the explainer is built on.
  fact(
    'F9-move',
    move.change24hPct !== null
      ? `Harga ${move.direction ?? 'datar'} ${pct(Math.abs(move.change24hPct))} dalam 24 jam`
      : 'tidak tersedia',
    move.change24hPct !== null
      ? (bundle.coin?.change24hPct !== null && bundle.coin?.change24hPct !== undefined ? coinDataSrc : poolsSrc)
      : [],
  )

  // --- Section 1: Identitas -------------------------------------------------
  const idSection: MemoSection = identity
    ? {
        title: 'Identitas Token',
        status: 'ok',
        reason: null,
        body: [
          `Nama: ${name ?? 'tidak tersedia'}`,
          `Ticker: ${ticker ?? 'tidak tersedia'}`,
          `Mint address: ${bundle.mint} ${srcRef(coinSrc)}`,
          `Harga: ${facts['F1-price'].value} ${srcRef(facts['F1-price'].sourceIds)}`,
          `FDV: ${facts['F2-fdv'].value} ${srcRef(facts['F2-fdv'].sourceIds)}`,
          `Market Cap Rank: ${bundle.coin?.marketCapRank ?? 'tidak tersedia'} ${srcRef(coinDataSrc)}`,
          `GT Score: ${facts['F3-gt-score'].value} ${srcRef(facts['F3-gt-score'].sourceIds)}`,
          `GT Verified: ${identity.gtVerified === null ? 'tidak tersedia' : identity.gtVerified ? 'ya' : 'tidak'}`,
          `Jumlah holder: ${facts['F4-holders'].value} ${srcRef(facts['F4-holders'].sourceIds)} (angka statistik netral, bukan bendera hijau)`,
          `Top-10 holder: ${facts['F5-top10'].value} ${srcRef(facts['F5-top10'].sourceIds)}`,
          `Mint authority: ${identity.mintAuthority ?? 'tidak tersedia'}`,
          `Freeze authority: ${identity.freezeAuthority ?? 'tidak tersedia'}`,
        ].join('\n'),
      }
    : {
        title: 'Identitas Token',
        status: bundle.sections.coin?.state ?? 'unavailable',
        reason:
          bundle.sections.coin?.reason ??
          'Data identitas token tidak tersedia.',
        body: 'Data identitas token tidak tersedia — informasi nama, harga, dan keamanan tidak dapat ditampilkan.',
      }

  // --- Section 2: Harga & Riwayat -------------------------------------------
  // OHLCV rows are daily candles [ts, open, high, low, close, volume]; the
  // last candle is the current day, so its high/low are the 24h high/low
  // (derived numbers — see the D-entries built above).
  const change24h =
    bundle.coin?.change24hPct ?? bundle.pools[0]?.priceChange24hPct ?? null
  const histSection: MemoSection = lastCandle
    ? {
        title: 'Harga & Riwayat',
        status: 'ok',
        reason: null,
        body: [
          `Harga saat ini: ${facts['F1-price'].value} ${srcRef(marketSrc)}`,
          `Harga tertinggi 24 jam: $${lastCandle[2].toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${srcRef(ohlcvSrc)}${derRef(high24hDerId)}`,
          `Harga terendah 24 jam: $${lastCandle[3].toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${srcRef(ohlcvSrc)}${derRef(low24hDerId)}`,
          `Perubahan 24 jam: ${change24h !== null ? `${change24h >= 0 ? '+' : ''}${change24h.toLocaleString('id-ID', { maximumFractionDigits: 2 })}%` : 'tidak tersedia'} ${srcRef(marketSrc)}`,
        ].join('\n'),
      }
    : {
        title: 'Harga & Riwayat',
        status: bundle.sections.ohlcv?.state ?? 'unavailable',
        reason:
          bundle.sections.ohlcv?.reason ??
          'Data riwayat harga tidak tersedia.',
        body: 'Data riwayat harga tidak tersedia.',
      }

  // --- Section 3: Likuiditas & Pool -----------------------------------------
  const pool = bundle.pools[0]
  const liqSection: MemoSection = pool
    ? {
        title: 'Likuiditas & Pool',
        status: 'ok',
        reason: null,
        body: [
          `Pool teratas: ${pool.name} (${pool.dex ?? 'dex tidak diketahui'}) ${srcRef(poolsSrc)}`,
          `Reserve pool: ${facts['F6-reserve'].value} ${srcRef(facts['F6-reserve'].sourceIds)}`,
          `Volume 24 jam: ${facts['F7-volume24h'].value} ${srcRef(facts['F7-volume24h'].sourceIds)}`,
          `Jumlah pool: ${bundle.pools.length} ${srcRef(poolsSrc)}`,
        ].join('\n'),
      }
    : {
        title: 'Likuiditas & Pool',
        status: bundle.sections.pools?.state ?? 'unavailable',
        reason:
          bundle.sections.pools?.reason ??
          'Data pool tidak tersedia.',
        body: 'Data pool tidak tersedia — likuiditas tidak dapat dinilai.',
      }

  // --- Section 4: Konsentrasi Holder ----------------------------------------
  const holdersSection: MemoSection = bundle.topHolders
    ? {
        title: 'Konsentrasi Holder',
        status: 'ok',
        reason: null,
        body: [
          `Top-10 holder: ${facts['F5-top10'].value} ${srcRef(coinSrc)}`,
          `Jumlah holder: ${facts['F4-holders'].value} ${srcRef(facts['F4-holders'].sourceIds)} (angka statistik netral, bukan bendera hijau)`,
          `Top-10 holder saat ini: ${srcRef(holdersSrc)}`,
          ...bundle.topHolders.holders.slice(0, 10).map((h) => {
            const pctText = h.percentage !== null ? pct(h.percentage) : 'tidak tersedia'
            const labelText = h.label ? ` (${h.label})` : ''
            return `- ${h.address.slice(0, 8)}…${labelText}: ${pctText} ${srcRef(holdersSrc)}`
          }),
        ].join('\n'),
      }
    : {
        title: 'Konsentrasi Holder',
        status: bundle.sections.holders?.state ?? 'unavailable',
        reason:
          bundle.sections.holders?.reason ??
          'Data top holder tidak tersedia.',
        body: 'Data top holder tidak tersedia — konsentrasi holder tidak dapat dinilai.',
      }

  // --- Section 5: Keamanan & Risiko -----------------------------------------
  const reds = flags.filter((f) => f.status === 'red')
  const yellows = flags.filter((f) => f.status === 'yellow')
  const unknowns = flags.filter((f) => f.status === 'unknown')
  const secSection: MemoSection = {
    title: 'Keamanan & Risiko',
    status: 'ok',
    reason: null,
    body: [
      `Bendera merah: ${reds.length}, kuning: ${yellows.length}, tidak diketahui: ${unknowns.length}`,
      ...flags.map(
        (f) =>
          `- [${f.status}] ${f.name}: ${f.observed} (batas: ${f.threshold}) — ${f.note} ${srcRef(f.sourceIds)}${f.id === 'pool-age' ? derRef(poolAgeDerId) : ''}`,
      ),
    ].join('\n'),
  }

  // --- Section 6: Pembanding --------------------------------------------------
  const peersSection: MemoSection =
    bundle.peers.length > 0
      ? {
          title: 'Pembanding Se-Kategori',
          status: 'ok',
          reason: null,
          body: [
            `Kategori: ${bundle.peerCategoryName ?? bundle.peerCategory ?? 'tidak tersedia'} ${srcRef([...coinDataSrc, ...categoriesSrc])}`,
            'Pembanding:',
            ...bundle.peers.map((p) => {
              const change =
                p.change24hPct !== null
                  ? ` (${p.change24hPct >= 0 ? '+' : ''}${p.change24hPct.toLocaleString('id-ID', { maximumFractionDigits: 2 })}% 24j)`
                  : ''
              return `- ${p.name} (${p.symbol ?? '—'}): ${p.currentPriceUsd !== null ? `$${p.currentPriceUsd.toLocaleString('id-ID', { maximumFractionDigits: 6 })}` : 'harga tidak tersedia'}${change} ${srcRef(marketsSrc)}`
            }),
          ].join('\n'),
        }
      : {
          title: 'Pembanding Se-Kategori',
          status: bundle.sections.peers?.state ?? 'unavailable',
          reason:
            bundle.sections.peers?.reason ??
            'Tidak ada pembanding se-kategori yang tersedia.',
          body: 'Pembanding se-kategori tidak tersedia.',
        }

  // --- Section 7: Verifikasi Onchain (RPC) (Fase 11) ------------------------
  const rpcSrc = srcIdsFor('rpc')
  const fmtCgAuth = (v: string | null | undefined): string =>
    v === undefined || v === null
      ? 'tidak dilaporkan'
      : v === 'no'
        ? 'dicabut'
        : v
  const fmtChainAuth = (v: string | null): string =>
    v === null ? 'dicabut' : v
  const extSummary = (ext: {
    type: number
    name: string
    detail: Record<string, unknown> | null
  }): string => {
    if (ext.type === 1 && typeof ext.detail?.maxFeeBps === 'number') {
      return `${ext.name}: fee maks ${ext.detail.maxFeeBps.toLocaleString('id-ID')} bps (${(ext.detail.maxFeeBps / 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}%)`
    }
    if (ext.type === 14 && typeof ext.detail?.programId === 'string') {
      return `${ext.name}: program ${ext.detail.programId}`
    }
    if (ext.type === 12 && typeof ext.detail?.delegate === 'string') {
      return `${ext.name}: delegate ${ext.detail.delegate}`
    }
    if (ext.type === 3 && typeof ext.detail?.authority === 'string') {
      return `${ext.name}: authority ${ext.detail.authority}`
    }
    if (ext.type === 6 && typeof ext.detail?.state === 'string') {
      return `${ext.name}: state ${ext.detail.state}`
    }
    if (ext.type === 9) return `${ext.name}: token tidak dapat ditransfer`
    return `${ext.name}: terdeteksi`
  }
  const rpcSection: MemoSection =
    rpcCheck === null
      ? {
          title: 'Verifikasi Onchain (RPC)',
          status: 'unavailable',
          reason: 'Pemeriksaan onchain tidak dijalankan.',
          body: 'Verifikasi onchain tidak dijalankan.',
        }
      : rpcCheck.status === 'ok'
        ? {
            title: 'Verifikasi Onchain (RPC)',
            status: 'ok',
            reason: null,
            body: [
              `Program token: ${rpcCheck.program === 'token-2022' ? 'Token-2022' : 'SPL Token'} ${srcRef(rpcSrc)}`,
              `Mint authority — CoinGecko: ${fmtCgAuth(identity?.mintAuthority ?? null)}; chain: ${fmtChainAuth(rpcCheck.mintAuthority)} ${srcRef(rpcSrc)}`,
              `Freeze authority — CoinGecko: ${fmtCgAuth(identity?.freezeAuthority ?? null)}; chain: ${fmtChainAuth(rpcCheck.freezeAuthority)} ${srcRef(rpcSrc)}`,
              rpcCheck.extensions.length > 0
                ? `Ekstensi Token-2022:\n${rpcCheck.extensions.map((e) => `- ${extSummary(e)} ${srcRef(rpcSrc)}`).join('\n')}`
                : `Ekstensi Token-2022: tidak ada yang terdeteksi. ${srcRef(rpcSrc)}`,
            ].join('\n'),
          }
        : {
            title: 'Verifikasi Onchain (RPC)',
            status: rpcCheck.status,
            reason: rpcCheck.reason ?? 'Verifikasi onchain tidak tersedia.',
            body: `Verifikasi onchain tidak tersedia — ${rpcCheck.reason ?? 'alasan tidak diketahui.'} Otoritas yang ditampilkan berasal dari CoinGecko saja, tanpa cross-check chain.`,
          }

  // --- Section 8: Kenapa Harganya Bergerak? (Fase 11) ------------------------
  const moveSection: MemoSection =
    move.status === 'ok'
      ? {
          title: 'Kenapa Harganya Bergerak?',
          status: 'ok',
          reason: null,
          body: move.lines
            .map((l) => `${l.text}${srcRef(l.sourceIds)}`)
            .join('\n'),
        }
      : {
          title: 'Kenapa Harganya Bergerak?',
          status: 'unavailable',
          reason:
            move.reason ?? 'Pergerakan harga tidak dapat dijelaskan.',
          body: 'Pergerakan harga tidak dapat dijelaskan — perubahan harga 24 jam tidak tersedia.',
        }

  const sections = [
    idSection,
    histSection,
    liqSection,
    holdersSection,
    secSection,
    peersSection,
    rpcSection,
    moveSection,
  ]

  // --- Sell Watch block ------------------------------------------------------
  const sellWatchOut = sellWatch
    ? {
        status: sellWatch.status,
        reason: sellWatch.reason ?? null,
        sellingWallets: sellWatch.sellingWallets,
        events: sellWatch.events.map((e) => ({
          address: e.address,
          label: e.label,
          decreasePctOfWallet: e.decreasePctOfWallet,
          decreasePctOfReserve: e.decreasePctOfReserve,
          size: e.size,
          sellLabel: e.sellLabel,
          detectedAt: e.detectedAt,
          explorerUrl: e.explorerUrl,
          confirmingTxUrl: e.confirmingTxUrl,
          note: e.note,
          derivedId: sellEventDerIds.get(e.address) ?? null,
        })),
        inflows: sellWatch.inflows,
        coordinated: sellWatch.coordinated,
        totalBig: sellWatch.totalBig,
        sourceIds: holdersSrc,
      }
    : null

  // --- Summary (SPEC §5.2.4, fixed template) ---------------------------------
  const redNames = reds.map((f) => f.name)
  const yellowNames = yellows.map((f) => f.name)
  const unknownNames = unknowns.map((f) => f.name)
  const sellLine =
    sellWatch && sellWatch.status === 'ok'
      ? `Sell Watch: ${sellWatch.sellingWallets} dompet top-10 terdeteksi menjual; ${sellWatch.events.filter((e) => e.size === 'besar').length} di antaranya besar. ${srcRef(holdersSrc)}`
      : sellWatch && sellWatch.status === 'no_previous'
        ? 'Sell Watch: belum ada data pembanding — refresh memo lagi nanti.'
        : sellWatch && sellWatch.status === 'unavailable'
          ? 'Sell Watch: data top holder tidak tersedia, penjualan tidak dapat dipantau.'
          : 'Sell Watch: tidak ada penjualan terdeteksi.'
  // The verdict is computed from the flags, so its summary sentence cites
  // the union of the flag sources (keeps the "every numbered sentence
  // carries a citation" rule from Fase 4).
  const verdictSrc = [...new Set(flags.flatMap((f) => f.sourceIds))]
  const summary = [
    `Token ${name ?? ticker ?? bundle.mint} (${ticker ?? '—'}) seharga ${facts['F1-price'].value} dengan FDV ${facts['F2-fdv'].value} ${srcRef(marketSrc)}.`,
    `Skor due-diligence: ${verdict.score}/100 (${verdict.label})${verdictSrc.length > 0 ? ` ${srcRef(verdictSrc)}` : ''}. ${verdict.verdict}`,
    `Ditemukan ${reds.length} bendera merah${redNames.length > 0 ? `: ${redNames.join('; ')}` : ''}.`,
    `Ditemukan ${yellows.length} bendera kuning${yellowNames.length > 0 ? `: ${yellowNames.join('; ')}` : ''}.`,
    unknownNames.length > 0
      ? `${unknownNames.length} hal tidak diketahui: ${unknownNames.join('; ')}.`
      : 'Tidak ada hal yang tidak diketahui.',
    sellLine,
  ].join(' ')

  return {
    token: {
      mint: bundle.mint,
      ticker,
      name,
      marketCapRank: bundle.coin?.marketCapRank ?? null,
      fdvUsd,
    },
    fetchedAt: bundle.fetchedAt,
    summary,
    sections,
    flags: flags.map((f) => ({
      id: f.id,
      name: f.name,
      status: f.status,
      observed: f.observed,
      threshold: f.threshold,
      note: f.note,
      sourceIds: f.sourceIds,
    })),
    sellWatch: sellWatchOut,
    sources,
    derived,
    snapshot: sellWatch?.snapshot ?? null,
    // Sparkline series (Fase 5): prefer the 30-day market chart (C2); fall
    // back to the top pool's OHLCV closes (L2) for unlisted tokens.
    chart:
      bundle.marketChart && bundle.marketChart.prices.length > 1
        ? { label: 'Harga 30 hari (CoinGecko)', points: bundle.marketChart.prices }
        : ohlcvRows.length > 1
          ? {
              label: 'Harga pool 30 hari (OHLCV)',
              points: ohlcvRows.map((r) => [r[0] * 1000, r[4]] as [number, number]),
            }
          : null,
    holders: bundle.topHolders
      ? {
          lastUpdatedAt: bundle.topHolders.lastUpdatedAt,
          holders: bundle.topHolders.holders,
        }
      : null,
    peers: bundle.peers,
    peerCategory: bundle.peerCategoryName ?? bundle.peerCategory,
    facts,
    // LLM synthesis is filled by api/dd.ts (synthesizeAnalysis) — the
    // deterministic renderer never calls the LLM itself.
    analysis: null,
    // Watchlist comparison state (SPEC §2.5.2, Fase 10).
    watch: {
      priceUsd,
      reserveUsd: bundle.pools[0]?.reserveUsd ?? null,
      redFlags: reds.length,
    },
    // Verdict headline + move explainer + raw RPC check (Fase 11).
    verdict,
    move,
    rpcCheck,
  }
}

