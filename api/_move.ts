/**
 * "Why did it move?" explainer (SPEC §2.9, Fase 11; Ide #2 resmi di
 * halaman track).
 *
 * Deterministic ONLY: every sentence is a template filled with numbers
 * the pipeline already fetched (24h price change, 24h volume, top-pool
 * buy/sell transactions, peer changes, 7d/30d changes). No LLM, no
 * news, no guessing. The honest limit is stated in the memo itself:
 * this is correlation from the available data, not a proven cause.
 *
 * Derived numbers (turnover, buy/sell imbalance, top-pool volume share,
 * peer median) are returned as raw values so renderMemo can register
 * them as derived provenance (D-entries) with their formulas.
 */
import type { TokenBundle } from './_pipeline.ts'
import { sourceIdsForKey } from './_evidence.ts'

export interface MoveLine {
  text: string
  sourceIds: string[]
}

export interface MoveExplanation {
  status: 'ok' | 'unavailable'
  reason: string | null
  change24hPct: number | null
  direction: 'naik' | 'turun' | 'datar' | null
  /** 24h volume / market cap (or FDV when market cap is null). */
  turnoverPct: number | null
  /** (buys − sells) / (buys + sells) in the top pool, in percent. */
  buySellImbalancePct: number | null
  /** Top pool 24h volume / token 24h volume, in percent. */
  topPoolSharePct: number | null
  /** Median 24h change across category peers, in percent. */
  peerMedianChangePct: number | null
  peerDirection: 'searah' | 'berlawanan' | 'campuran' | null
  trend7dPct: number | null
  trend30dPct: number | null
  lines: MoveLine[]
}

function pct(v: number): string {
  return `${v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}

function usd(v: number): string {
  if (v >= 1_000_000_000) {
    return `$${(v / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} miliar`
  }
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`
  }
  return `$${v.toLocaleString('id-ID', { maximumFractionDigits: 2 })}`
}

function median(values: number[]): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 1
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2
}

export function explainMove(bundle: TokenBundle): MoveExplanation {
  const empty: MoveExplanation = {
    status: 'unavailable',
    reason: null,
    change24hPct: null,
    direction: null,
    turnoverPct: null,
    buySellImbalancePct: null,
    topPoolSharePct: null,
    peerMedianChangePct: null,
    peerDirection: null,
    trend7dPct: null,
    trend30dPct: null,
    lines: [],
  }
  const marketSrc = sourceIdsForKey(bundle.sources, 'market')
  const coinSrc = sourceIdsForKey(bundle.sources, 'coin')
  const poolsSrc =
    sourceIdsForKey(bundle.sources, 'pools').length > 0
      ? sourceIdsForKey(bundle.sources, 'pools')
      : marketSrc
  const marketsSrc = sourceIdsForKey(bundle.sources, 'markets')

  // 24h change: coin data first (all venues), else the top pool's.
  const change24h =
    bundle.coin?.change24hPct ?? bundle.pools[0]?.priceChange24hPct ?? null
  if (change24h === null) {
    return {
      ...empty,
      reason:
        'Perubahan harga 24 jam tidak tersedia — pergerakan tidak dapat dijelaskan.',
    }
  }
  const direction: 'naik' | 'turun' | 'datar' =
    change24h > 0.5 ? 'naik' : change24h < -0.5 ? 'turun' : 'datar'
  const changeSrc = bundle.coin?.change24hPct !== null && bundle.coin?.change24hPct !== undefined ? coinSrc : poolsSrc

  // Turnover: 24h volume against market cap, else FDV.
  const volume24h = bundle.market?.volume24hUsd ?? null
  const base =
    bundle.market?.marketCapUsd ?? bundle.market?.fdvUsd ?? null
  const turnoverPct =
    volume24h !== null && base !== null && base > 0
      ? (volume24h / base) * 100
      : null

  // Buy/sell imbalance in the top pool.
  const txns = bundle.pools[0]?.txns24h ?? null
  const buys = txns?.buys ?? null
  const sells = txns?.sells ?? null
  const buySellImbalancePct =
    buys !== null && sells !== null && buys + sells > 0
      ? ((buys - sells) / (buys + sells)) * 100
      : null

  // Top pool's share of the token's 24h volume.
  const poolVolume = bundle.pools[0]?.volume24hUsd ?? null
  const topPoolSharePct =
    poolVolume !== null && volume24h !== null && volume24h > 0
      ? (poolVolume / volume24h) * 100
      : null

  // Peer context: median 24h change of category peers.
  const peerChanges = bundle.peers
    .map((p) => p.change24hPct)
    .filter((v): v is number => v !== null)
  const peerMedianChangePct = median(peerChanges)
  const peerDirection: MoveExplanation['peerDirection'] =
    peerMedianChangePct === null
      ? null
      : Math.sign(peerMedianChangePct) === Math.sign(change24h)
        ? 'searah'
        : Math.abs(peerMedianChangePct) < 0.5 && Math.abs(change24h) < 0.5
          ? 'searah'
          : peerMedianChangePct === 0 || change24h === 0
            ? 'campuran'
            : 'berlawanan'

  const trend7dPct = bundle.coin?.change7dPct ?? null
  const trend30dPct = bundle.coin?.change30dPct ?? null

  const lines: MoveLine[] = []
  lines.push({
    text: `Harga ${direction} ${pct(Math.abs(change24h))} dalam 24 jam terakhir.`,
    sourceIds: changeSrc,
  })
  if (turnoverPct !== null && volume24h !== null) {
    const level =
      turnoverPct >= 20 ? 'tinggi' : turnoverPct >= 5 ? 'sedang' : 'rendah'
    lines.push({
      text: `Volume 24 jam ${usd(volume24h)} setara dengan ${pct(turnoverPct)} dari ${bundle.market?.marketCapUsd !== null && bundle.market?.marketCapUsd !== undefined ? 'market cap' : 'FDV'} — perputaran ${level}.`,
      sourceIds: marketSrc,
    })
  }
  if (
    buySellImbalancePct !== null &&
    buys !== null &&
    sells !== null
  ) {
    const abs = Math.abs(buySellImbalancePct)
    const side = buySellImbalancePct >= 0 ? 'beli' : 'jual'
    const strength =
      abs >= 20
        ? `tekanan ${side} mendominasi`
        : abs >= 10
          ? `tekanan ${side} lebih kuat`
          : 'beli dan jual relatif berimbang'
    lines.push({
      text: `Di pool teratas, ${buys.toLocaleString('id-ID')} transaksi beli vs ${sells.toLocaleString('id-ID')} jual (selisih ${pct(abs)} ke arah ${side}) — ${strength}.`,
      sourceIds: poolsSrc,
    })
  }
  if (topPoolSharePct !== null) {
    lines.push({
      text: `Pool teratas menyumbang ${pct(topPoolSharePct)} dari volume 24 jam token ini.`,
      sourceIds: poolsSrc,
    })
  }
  if (peerMedianChangePct !== null && peerDirection !== null) {
    lines.push({
      text: `Median pembanding se-kategori bergerak ${peerMedianChangePct >= 0 ? '+' : ''}${pct(peerMedianChangePct)} dalam 24 jam — token ini bergerak ${peerDirection} dari kategorinya.`,
      sourceIds: marketsSrc,
    })
  }
  const trendParts: string[] = []
  if (trend7dPct !== null) {
    trendParts.push(`dalam 7 hari harga ${trend7dPct >= 0 ? '+' : ''}${pct(trend7dPct)}`)
  }
  if (trend30dPct !== null) {
    trendParts.push(`dalam 30 hari ${trend30dPct >= 0 ? '+' : ''}${pct(trend30dPct)}`)
  }
  if (trendParts.length > 0) {
    lines.push({
      text: `Tren lebih panjang: ${trendParts.join('; ')}.`,
      sourceIds: coinSrc,
    })
  }
  lines.push({
    text: 'Penjelasan ini disusun dari data yang tersedia — korelasi, bukan penyebab pasti. Berita dan sentimen tidak diperiksa.',
    sourceIds: [],
  })

  return {
    status: 'ok',
    reason: null,
    change24hPct: change24h,
    direction,
    turnoverPct,
    buySellImbalancePct,
    topPoolSharePct,
    peerMedianChangePct,
    peerDirection,
    trend7dPct,
    trend30dPct,
    lines,
  }
}
