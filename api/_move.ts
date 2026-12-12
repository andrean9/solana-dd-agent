/**
 * "Why did it move?" explainer (SPEC §2.9, Phase 11; official Idea #2
 * on the track page).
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
  direction: 'up' | 'down' | 'flat' | null
  /** 24h volume / market cap (or FDV when market cap is null). */
  turnoverPct: number | null
  /** (buys − sells) / (buys + sells) in the top pool, in percent. */
  buySellImbalancePct: number | null
  /** Top pool 24h volume / token 24h volume, in percent. */
  topPoolSharePct: number | null
  /** Median 24h change across category peers, in percent. */
  peerMedianChangePct: number | null
  peerDirection: 'same' | 'opposite' | 'mixed' | null
  trend7dPct: number | null
  trend30dPct: number | null
  lines: MoveLine[]
}

function pct(v: number): string {
  return `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}

function usd(v: number): string {
  if (v >= 1_000_000_000) {
    return `$${(v / 1_000_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })} billion`
  }
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`
  }
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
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
        '24h price change is unavailable — the move cannot be explained.',
    }
  }
  const direction: 'up' | 'down' | 'flat' =
    change24h > 0.5 ? 'up' : change24h < -0.5 ? 'down' : 'flat'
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
        ? 'same'
        : Math.abs(peerMedianChangePct) < 0.5 && Math.abs(change24h) < 0.5
          ? 'same'
          : peerMedianChangePct === 0 || change24h === 0
            ? 'mixed'
            : 'opposite'

  const trend7dPct = bundle.coin?.change7dPct ?? null
  const trend30dPct = bundle.coin?.change30dPct ?? null

  const lines: MoveLine[] = []
  const directionText =
    direction === 'up' ? 'rose' : direction === 'down' ? 'fell' : 'was flat'
  lines.push({
    text: `Price ${directionText} ${pct(Math.abs(change24h))} in the last 24 hours.`,
    sourceIds: changeSrc,
  })
  if (turnoverPct !== null && volume24h !== null) {
    const level =
      turnoverPct >= 20 ? 'high' : turnoverPct >= 5 ? 'moderate' : 'low'
    lines.push({
      text: `24h volume of ${usd(volume24h)} equals ${pct(turnoverPct)} of ${bundle.market?.marketCapUsd !== null && bundle.market?.marketCapUsd !== undefined ? 'market cap' : 'FDV'} — ${level} turnover.`,
      sourceIds: marketSrc,
    })
  }
  if (
    buySellImbalancePct !== null &&
    buys !== null &&
    sells !== null
  ) {
    const abs = Math.abs(buySellImbalancePct)
    const side = buySellImbalancePct >= 0 ? 'buy' : 'sell'
    const strength =
      abs >= 20
        ? `${side} pressure dominates`
        : abs >= 10
          ? `${side} pressure is stronger`
          : 'buying and selling are relatively balanced'
    lines.push({
      text: `In the top pool, ${buys.toLocaleString('en-US')} buy transactions vs ${sells.toLocaleString('en-US')} sells (${pct(abs)} imbalance toward the ${side} side) — ${strength}.`,
      sourceIds: poolsSrc,
    })
  }
  if (topPoolSharePct !== null) {
    lines.push({
      text: `The top pool accounts for ${pct(topPoolSharePct)} of this token's 24h volume.`,
      sourceIds: poolsSrc,
    })
  }
  if (peerMedianChangePct !== null && peerDirection !== null) {
    const peerDirectionText =
      peerDirection === 'same'
        ? 'in the same direction as its category'
        : peerDirection === 'opposite'
          ? 'against its category'
          : 'mixed versus its category'
    lines.push({
      text: `Category peers moved a median of ${peerMedianChangePct >= 0 ? '+' : ''}${pct(peerMedianChangePct)} in 24 hours — this token moved ${peerDirectionText}.`,
      sourceIds: marketsSrc,
    })
  }
  const trendParts: string[] = []
  if (trend7dPct !== null) {
    trendParts.push(`over 7 days the price moved ${trend7dPct >= 0 ? '+' : ''}${pct(trend7dPct)}`)
  }
  if (trend30dPct !== null) {
    trendParts.push(`over 30 days ${trend30dPct >= 0 ? '+' : ''}${pct(trend30dPct)}`)
  }
  if (trendParts.length > 0) {
    lines.push({
      text: `Longer trend: ${trendParts.join('; ')}.`,
      sourceIds: coinSrc,
    })
  }
  lines.push({
    text: 'This explanation is built from the available data — correlation, not a proven cause. News and sentiment were not checked.',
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
