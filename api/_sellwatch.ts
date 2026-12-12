/**
 * Top Holder Sell Watch (SPEC §2.5.1, Phase 3).
 *
 * Mechanism (v1, on-demand, inside the memo): compare each top-10 wallet's
 * balance in the CURRENT top-holders fetch with the PREVIOUS snapshot (the
 * snapshot the client sent back in the request body). A balance decrease is
 * a sell SIGNAL — never proof. Every event is labelled "indication of selling"
 * unless a matching sell trade confirms it ("confirmed via trades").
 *
 * Thresholds (product rules, approved by the owner before Phase 3):
 *   - BIG sale: decrease >= 25% of the wallet's own balance OR >= 5% of the
 *     top pool reserve (USD).
 *   - COORDINATED: >= 3 top-10 wallets selling in the same window.
 *   - TOTAL BIG: total top-10 decrease >= 10% of total top-10 holdings OR
 *     >= 5% of the pool reserve (USD).
 *
 * TRADE-MATCH DECISION (Phase 3, recorded in SPEC §2.5.1): a sell trade
 * confirms an event only when ALL of these hold:
 *   - kind = 'sell', tx_from_address = the holder, from_token_address = mint;
 *   - block_timestamp inside the snapshot window [prev.fetchedAt, curr.fetchedAt];
 *   - the SUM of matching trades' from_token_amount is within +/-10% of the
 *     balance decrease (a sale may be split across several trades; the
 *     fixture shows from_token_amount is already in normalized token units,
 *     so no decimals conversion is needed). Trades with a null amount are
 *     ignored — they cannot confirm by amount.
 * Rationale for 10%: it absorbs rounding and partial fills straddling the
 * window edge, while staying tight enough that an unrelated trade of a
 * different size cannot confirm an event.
 */
import type { TokenBundle } from './_pipeline.ts'
import type { Trade } from './_types.ts'
import { buildSnapshot, type HolderSnapshot } from './_snapshot.ts'

export const SELL_BIG_WALLET_PCT = 25
export const SELL_BIG_RESERVE_PCT = 5
export const SELL_COORDINATED_WALLETS = 3
export const SELL_TOTAL_TOP10_PCT = 10
export const SELL_TOTAL_RESERVE_PCT = 5
/** Relative tolerance between summed matching trades and the balance drop. */
export const TRADE_MATCH_TOLERANCE = 0.1

export type SellSize = 'large' | 'small'
export type SellLabel = 'indication of selling' | 'confirmed via trades'

export interface SellEvent {
  address: string
  label: string | null
  previousAmount: number
  currentAmount: number | null
  decrease: number
  decreasePctOfWallet: number
  decreaseUsd: number | null
  decreasePctOfReserve: number | null
  size: SellSize
  sellLabel: SellLabel
  detectedAt: string
  explorerUrl: string
  /** True when the wallet is no longer in the current top-40 at all. */
  leftTop40: boolean
  confirmingTxHash: string | null
  confirmingTxUrl: string | null
  note: string | null
}

export interface SellInflow {
  address: string
  label: string | null
  previousAmount: number | null
  currentAmount: number
  change: number
}

export type SellWatchStatus = 'ok' | 'no_previous' | 'unavailable' | 'no_change'

export interface SellWatchResult {
  status: SellWatchStatus
  reason?: string
  events: SellEvent[]
  inflows: SellInflow[]
  sellingWallets: number
  totalDecrease: number
  totalDecreaseUsd: number | null
  totalDecreasePctOfTop10: number | null
  totalDecreasePctOfReserve: number | null
  coordinated: boolean
  totalBig: boolean
  /** The fresh snapshot the client stores for the next refresh. */
  snapshot: HolderSnapshot | null
}

export function walletExplorerUrl(address: string): string {
  return `https://solscan.io/account/${address}`
}

export function txExplorerUrl(txHash: string): string {
  return `https://solscan.io/tx/${txHash}`
}

function decreaseUsdFor(
  prevValueUsd: number | null,
  currValueUsd: number | null,
  decrease: number,
  priceUsd: number | null,
): number | null {
  if (prevValueUsd !== null && currValueUsd !== null) {
    return Math.max(0, prevValueUsd - currValueUsd)
  }
  if (priceUsd !== null) return decrease * priceUsd
  return null
}

/**
 * Find the confirming sell trade(s) for one event. Returns the tx hash of
 * the largest matching trade, or null when no trade confirms the event.
 */
export function matchSellTrade(
  eventAddress: string,
  decrease: number,
  trades: Trade[],
  mint: string,
  windowStart: string,
  windowEnd: string,
): string | null {
  if (decrease <= 0) return null
  const start = Date.parse(windowStart)
  const end = Date.parse(windowEnd)
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  let sum = 0
  let largest: { amount: number; txHash: string } | null = null
  for (const t of trades) {
    if (t.kind !== 'sell') continue
    if (t.txFromAddress !== eventAddress) continue
    if (t.fromTokenAddress !== mint) continue
    if (t.fromTokenAmount === null) continue
    if (!t.blockTimestamp) continue
    const ts = Date.parse(t.blockTimestamp)
    if (Number.isNaN(ts) || ts < start || ts > end) continue
    sum += t.fromTokenAmount
    if (!largest || t.fromTokenAmount > largest.amount) {
      largest = { amount: t.fromTokenAmount, txHash: t.txHash }
    }
  }
  if (!largest) return null
  const diff = Math.abs(sum - decrease) / decrease
  return diff <= TRADE_MATCH_TOLERANCE ? largest.txHash : null
}

/**
 * Diff the previous snapshot against the current bundle. `trades` are the
 * recent trades for the mint (may be empty when the source cannot provide
 * them — then no event can be confirmed and every label stays "indication").
 */
export function diffSellWatch(
  prev: HolderSnapshot | null,
  bundle: TokenBundle,
  trades: Trade[],
): SellWatchResult {
  const snapshot = buildSnapshot(bundle)

  // No current top-holders data at all: Sell Watch cannot run, whatever the
  // snapshot state — the honest status is 'unavailable', not 'no_previous'.
  if (!bundle.topHolders) {
    return {
      status: 'unavailable',
      reason:
        bundle.sections.holders?.reason ??
        'Top holder data is unavailable for this token.',
      events: [],
      inflows: [],
      sellingWallets: 0,
      totalDecrease: 0,
      totalDecreaseUsd: null,
      totalDecreasePctOfTop10: null,
      totalDecreasePctOfReserve: null,
      coordinated: false,
      totalBig: false,
      snapshot: null,
    }
  }

  if (!prev) {
    return {
      status: 'no_previous',
      reason: 'No comparison data yet — refresh the memo again later.',
      events: [],
      inflows: [],
      sellingWallets: 0,
      totalDecrease: 0,
      totalDecreaseUsd: null,
      totalDecreasePctOfTop10: null,
      totalDecreasePctOfReserve: null,
      coordinated: false,
      totalBig: false,
      snapshot,
    }
  }

  const detectedAt = bundle.fetchedAt
  const poolReserveUsd = bundle.pools[0]?.reserveUsd ?? prev.poolReserveUsd ?? null
  const priceUsd = bundle.market?.priceUsd ?? bundle.coin?.currentPriceUsd ?? null
  const currentByAddress = new Map(
    bundle.topHolders.holders.map((h) => [h.address, h]),
  )
  const prevByAddress = new Map(prev.holders.map((h) => [h.address, h]))

  const events: SellEvent[] = []
  const inflows: SellInflow[] = []
  let totalDecrease = 0
  let totalDecreaseUsd = 0
  let hasDecreaseUsd = false
  const totalPrevTop10 = prev.holders.reduce((s, h) => s + h.amount, 0)

  for (const p of prev.holders) {
    if (p.amount <= 0) continue
    const curr = currentByAddress.get(p.address)
    const currentAmount = curr?.amount ?? null
    if (currentAmount !== null && currentAmount >= p.amount) {
      // Balance grew (or stayed): inflow context, not a sell event.
      if (currentAmount > p.amount) {
        inflows.push({
          address: p.address,
          label: curr?.label ?? p.label,
          previousAmount: p.amount,
          currentAmount,
          change: currentAmount - p.amount,
        })
      }
      continue
    }
    // Decrease: either a smaller balance in the current top-40, or the
    // wallet left the top-40 entirely (decrease = full previous balance).
    const leftTop40 = currentAmount === null
    const decrease = leftTop40 ? p.amount : p.amount - (currentAmount as number)
    if (decrease <= 0) continue
    const decreasePctOfWallet = (decrease / p.amount) * 100
    const decreaseUsd = decreaseUsdFor(
      p.valueUsd,
      curr?.valueUsd ?? null,
      decrease,
      priceUsd,
    )
    const decreasePctOfReserve =
      decreaseUsd !== null && poolReserveUsd !== null && poolReserveUsd > 0
        ? (decreaseUsd / poolReserveUsd) * 100
        : null
    const size: SellSize =
      decreasePctOfWallet >= SELL_BIG_WALLET_PCT ||
      (decreasePctOfReserve !== null && decreasePctOfReserve >= SELL_BIG_RESERVE_PCT)
        ? 'large'
        : 'small'
    const confirmingTxHash = matchSellTrade(
      p.address,
      decrease,
      trades,
      bundle.mint,
      prev.fetchedAt,
      detectedAt,
    )
    events.push({
      address: p.address,
      label: curr?.label ?? p.label,
      previousAmount: p.amount,
      currentAmount,
      decrease,
      decreasePctOfWallet,
      decreaseUsd,
      decreasePctOfReserve,
      size,
      sellLabel:
        confirmingTxHash !== null ? 'confirmed via trades' : 'indication of selling',
      detectedAt,
      explorerUrl: walletExplorerUrl(p.address),
      leftTop40,
      confirmingTxHash,
      confirmingTxUrl: confirmingTxHash ? txExplorerUrl(confirmingTxHash) : null,
      note: leftTop40
        ? 'Wallet left the top 40; the decrease is computed from the previous balance because the current balance is not visible in the top 40.'
        : null,
    })
    totalDecrease += decrease
    if (decreaseUsd !== null) {
      totalDecreaseUsd += decreaseUsd
      hasDecreaseUsd = true
    }
  }

  // Inflows: wallets in the current top-10 that were not in the previous one.
  for (const h of bundle.topHolders.holders.slice(0, 10)) {
    if (!prevByAddress.has(h.address) && h.amount !== null) {
      inflows.push({
        address: h.address,
        label: h.label,
        previousAmount: null,
        currentAmount: h.amount,
        change: h.amount,
      })
    }
  }

  const totalDecreasePctOfTop10 =
    totalPrevTop10 > 0 ? (totalDecrease / totalPrevTop10) * 100 : null
  const totalDecreasePctOfReserve =
    hasDecreaseUsd && poolReserveUsd !== null && poolReserveUsd > 0
      ? (totalDecreaseUsd / poolReserveUsd) * 100
      : null
  const sellingWallets = events.length
  const coordinated = sellingWallets >= SELL_COORDINATED_WALLETS
  const totalBig =
    (totalDecreasePctOfTop10 !== null && totalDecreasePctOfTop10 >= SELL_TOTAL_TOP10_PCT) ||
    (totalDecreasePctOfReserve !== null && totalDecreasePctOfReserve >= SELL_TOTAL_RESERVE_PCT)

  return {
    status: events.length > 0 ? 'ok' : 'no_change',
    reason:
      events.length > 0
        ? undefined
        : 'No selling detected yet — no top-10 wallet balance has decreased since the previous snapshot.',
    events,
    inflows,
    sellingWallets,
    totalDecrease,
    totalDecreaseUsd: hasDecreaseUsd ? totalDecreaseUsd : null,
    totalDecreasePctOfTop10,
    totalDecreasePctOfReserve,
    coordinated,
    totalBig,
    snapshot,
  }
}
