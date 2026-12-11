/**
 * Deterministic memo renderer (SPEC §5.2, Fase 3).
 *
 * The memo is a JSON document rendered WITHOUT an LLM: fixed templates,
 * fixed wording, numbers straight from the bundle. The LLM (Fase 6) only
 * writes the "Analisis Agen" section later — nothing else.
 *
 * Structure (SPEC §5.2.1): 6 sections + summary + sources. The final
 * summary (§5.2.4) is a fixed template; ONLY the counts and the list of
 * triggered flags vary. A source [S#] is always attached to each key fact.
 * If a section's data is missing, the section is rendered as "tidak
 * tersedia" with the reason — never invented numbers.
 */
import type { TokenBundle } from './pipeline.ts'
import type { RiskFlag } from './flags.ts'
import type { SellWatchResult } from './sellwatch.ts'
import type { HolderSnapshot } from './snapshot.ts'

export interface MemoSource {
  id: string
  endpoint: string
  fetchedAt: string
  status: number | 'error'
}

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
  } | null
  sources: MemoSource[]
  /** Fresh snapshot the client stores (localStorage) for the next refresh. */
  snapshot: HolderSnapshot | null
  /** Facts referenced by the template: each has a source id. */
  facts: Record<string, { value: string; sourceIds: string[] }>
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

/** Map the bundle's source ids to memo sources. */
export function memoSources(bundle: TokenBundle): MemoSource[] {
  return bundle.sources.map((s) => ({
    id: s.id,
    endpoint: s.endpoint,
    fetchedAt: s.fetchedAt,
    status: s.status,
  }))
}

export function renderMemo(
  bundle: TokenBundle,
  flags: RiskFlag[],
  sellWatch: SellWatchResult | null,
): MemoDocument {
  const facts: MemoDocument['facts'] = {}
  const sources = memoSources(bundle)
  const srcIdsFor = (needle: string): string[] => {
    const s = bundle.sources.find((x) => x.endpoint.includes(needle))
    return s ? [s.id] : []
  }
  const fact = (key: string, value: string, ids: string[]) => {
    facts[key] = { value, sourceIds: ids }
  }

  const identity = bundle.identity
  const market = bundle.market
  const ticker = bundle.symbol
  const name = bundle.name
  const coinSrc = srcIdsFor('/info')
  const marketSrc = srcIdsFor(`/tokens/${bundle.mint}`)
  // M1's included top pools come from the token-data call, so when no
  // separate /pools call was made the pools data is sourced from it.
  const poolsSrc =
    srcIdsFor('/pools').length > 0 ? srcIdsFor('/pools') : marketSrc
  const ohlcvSrc = srcIdsFor('/ohlcv')
  const peersSrc = srcIdsFor('/categories')

  const fdvUsd = market?.fdvUsd ?? null
  const priceUsd = market?.priceUsd ?? null

  // --- Facts (each with a source id) ----------------------------------------
  fact('F1-price', priceUsd !== null ? `$${priceUsd.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })}` : 'tidak tersedia', marketSrc)
  fact('F2-fdv', fdvUsd !== null ? usd(fdvUsd) : 'tidak tersedia', marketSrc)
  fact('F3-gt-score', identity?.gtScore !== null && identity?.gtScore !== undefined ? num(identity.gtScore, 2) : 'tidak tersedia', coinSrc)
  fact('F4-holders', identity?.holdersCount !== null && identity?.holdersCount !== undefined ? num(identity.holdersCount) : 'tidak tersedia', coinSrc)
  fact('F5-top10', identity?.holdersDistribution.top10 !== null && identity?.holdersDistribution.top10 !== undefined ? pct(identity.holdersDistribution.top10) : 'tidak tersedia', coinSrc)
  fact('F6-reserve', bundle.pools[0]?.reserveUsd !== null && bundle.pools[0]?.reserveUsd !== undefined ? usd(bundle.pools[0].reserveUsd) : 'tidak tersedia', poolsSrc)
  fact('F7-volume24h', market?.volume24hUsd !== null && market?.volume24hUsd !== undefined ? usd(market.volume24hUsd) : 'tidak tersedia', marketSrc)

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
          `Harga: ${facts['F1-price'].value}`,
          `FDV: ${facts['F2-fdv'].value}`,
          `Market Cap Rank: ${bundle.coin?.marketCapRank ?? 'tidak tersedia'}`,
          `GT Score: ${facts['F3-gt-score'].value}`,
          `GT Verified: ${identity.gtVerified === null ? 'tidak tersedia' : identity.gtVerified ? 'ya' : 'tidak'}`,
          `Jumlah holder: ${facts['F4-holders'].value} (angka statistik netral, bukan bendera hijau)`,
          `Top-10 holder: ${facts['F5-top10'].value}`,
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
  // last candle is the current day, so its high/low are the 24h high/low.
  const ohlcvRows = bundle.ohlcv
  const lastCandle = ohlcvRows.length > 0 ? ohlcvRows[ohlcvRows.length - 1] : null
  const change24h =
    bundle.coin?.change24hPct ?? bundle.pools[0]?.priceChange24hPct ?? null
  const histSection: MemoSection = lastCandle
    ? {
        title: 'Harga & Riwayat',
        status: 'ok',
        reason: null,
        body: [
          `Harga saat ini: ${facts['F1-price'].value} ${srcRef(marketSrc)}`,
          `Harga tertinggi 24 jam: $${lastCandle[2].toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${srcRef(ohlcvSrc)}`,
          `Harga terendah 24 jam: $${lastCandle[3].toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 6 })} ${srcRef(ohlcvSrc)}`,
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
          `Reserve pool: ${facts['F6-reserve'].value}`,
          `Volume 24 jam: ${facts['F7-volume24h'].value}`,
          `Jumlah pool: ${bundle.pools.length}`,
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
          `Jumlah holder: ${facts['F4-holders'].value} (angka statistik netral, bukan bendera hijau)`,
          'Top-10 holder saat ini:',
          ...bundle.topHolders.holders.slice(0, 10).map((h) => {
            const pctText = h.percentage !== null ? pct(h.percentage) : 'tidak tersedia'
            const labelText = h.label ? ` (${h.label})` : ''
            return `- ${h.address.slice(0, 8)}…${labelText}: ${pctText}`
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
      ...flags.map((f) => `- [${f.status}] ${f.name}: ${f.observed} (batas: ${f.threshold}) — ${f.note} ${srcRef(f.sourceIds)}`),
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
            `Kategori: ${bundle.peerCategory ?? 'tidak tersedia'} ${srcRef(peersSrc)}`,
            'Pembanding:',
            ...bundle.peers.map((p) => {
              const change =
                p.change24hPct !== null
                  ? ` (${p.change24hPct >= 0 ? '+' : ''}${p.change24hPct.toLocaleString('id-ID', { maximumFractionDigits: 2 })}% 24j)`
                  : ''
              return `- ${p.name} (${p.symbol ?? '—'}): ${p.currentPriceUsd !== null ? `$${p.currentPriceUsd.toLocaleString('id-ID', { maximumFractionDigits: 6 })}` : 'harga tidak tersedia'}${change}`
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

  const sections = [
    idSection,
    histSection,
    liqSection,
    holdersSection,
    secSection,
    peersSection,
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
        })),
        inflows: sellWatch.inflows,
        coordinated: sellWatch.coordinated,
        totalBig: sellWatch.totalBig,
      }
    : null

  // --- Summary (SPEC §5.2.4, fixed template) ---------------------------------
  const redNames = reds.map((f) => f.name)
  const yellowNames = yellows.map((f) => f.name)
  const unknownNames = unknowns.map((f) => f.name)
  const sellLine =
    sellWatch && sellWatch.status === 'ok'
      ? `Sell Watch: ${sellWatch.sellingWallets} dompet top-10 terdeteksi menjual; ${sellWatch.events.filter((e) => e.size === 'besar').length} di antaranya besar.`
      : sellWatch && sellWatch.status === 'no_previous'
        ? 'Sell Watch: belum ada data pembanding — refresh memo lagi nanti.'
        : sellWatch && sellWatch.status === 'unavailable'
          ? 'Sell Watch: data top holder tidak tersedia, penjualan tidak dapat dipantau.'
          : 'Sell Watch: tidak ada penjualan terdeteksi.'
  const summary = [
    `Token ${name ?? ticker ?? bundle.mint} (${ticker ?? '—'}) seharga ${facts['F1-price'].value} dengan FDV ${facts['F2-fdv'].value} ${srcRef(marketSrc)}.`,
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
    snapshot: sellWatch?.snapshot ?? null,
    facts,
  }
}

