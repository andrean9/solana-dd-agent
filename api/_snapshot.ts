/**
 * Sell Watch snapshot (SPEC §2.5.1, Phase 3 decision).
 *
 * STORAGE DECISION (Phase 3, recorded in SPEC §2.5.1): localStorage in
 * the browser. After each memo is issued, the client stores the snapshot
 * in localStorage under the key `dd-snapshot-<mint>`; on the next analysis
 * the client sends that snapshot back as `previousSnapshot` in the
 * /api/dd request body. The server does NOT store snapshots between
 * invocations — serverless in-memory storage is not persistent, and a
 * shared server-side store (Vercel KV / Upstash, key = mint address) is
 * the documented follow-up path, not v1. Consequence: another
 * browser/device sees "no comparison data yet" — that is the correct
 * answer, not a failure.
 *
 * The snapshot comes from the client, so it is ALWAYS validated here: a
 * malformed snapshot is treated as "no previous snapshot" — never trusted
 * raw, never allowed to crash the server. The mint in the snapshot must
 * match the token being analysed.
 */
import type { TokenBundle } from './_pipeline.ts'

export interface SnapshotHolder {
  address: string
  label: string | null
  amount: number
  percentage: number | null
  valueUsd: number | null
}

/** Top-10 holders at one fetch time, plus the top pool reserve (USD). */
export interface HolderSnapshot {
  mint: string
  fetchedAt: string
  poolReserveUsd: number | null
  holders: SnapshotHolder[]
}

/** localStorage key the client (Phase 5) uses for one mint's snapshot. */
export function snapshotStorageKey(mint: string): string {
  return `dd-snapshot-${mint}`
}

const BASE58 = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

function finiteNumber(v: unknown): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null
}

function nonNegative(v: unknown): number | null {
  const n = finiteNumber(v)
  return n !== null && n >= 0 ? n : null
}

/**
 * Build the snapshot for the CURRENT bundle (top-10 by rank). Returns null
 * when the bundle has no top-holders data — there is nothing to snapshot.
 */
export function buildSnapshot(bundle: TokenBundle): HolderSnapshot | null {
  if (!bundle.topHolders) return null
  const holders = [...bundle.topHolders.holders]
    .filter((h) => h.amount !== null && h.amount >= 0 && BASE58.test(h.address))
    .sort((a, b) => (a.rank || 0) - (b.rank || 0))
    .slice(0, 10)
    .map((h) => ({
      address: h.address,
      label: h.label,
      amount: h.amount as number,
      percentage: h.percentage,
      valueUsd: h.valueUsd,
    }))
  if (holders.length === 0) return null
  return {
    mint: bundle.mint,
    fetchedAt: bundle.fetchedAt,
    poolReserveUsd: bundle.pools[0]?.reserveUsd ?? null,
    holders,
  }
}

/**
 * Validate a client-supplied snapshot for the given mint. Returns the
 * snapshot when it is well-formed, otherwise null (treated as "no previous
 * snapshot"). Never throws.
 */
export function validateSnapshot(raw: unknown, mint: string): HolderSnapshot | null {
  try {
    if (!isRecord(raw)) return null
    if (raw.mint !== mint) return null
    const fetchedAt = raw.fetchedAt
    if (typeof fetchedAt !== 'string' || Number.isNaN(Date.parse(fetchedAt))) return null
    const poolReserveUsd =
      raw.poolReserveUsd === null ? null : nonNegative(raw.poolReserveUsd)
    if (raw.poolReserveUsd !== null && poolReserveUsd === null) return null
    if (!Array.isArray(raw.holders) || raw.holders.length === 0 || raw.holders.length > 40) {
      return null
    }
    const seen = new Set<string>()
    const holders: SnapshotHolder[] = []
    for (const entry of raw.holders) {
      if (!isRecord(entry)) return null
      const address = entry.address
      if (typeof address !== 'string' || !BASE58.test(address) || seen.has(address)) {
        return null
      }
      seen.add(address)
      const amount = nonNegative(entry.amount)
      if (amount === null) return null
      const percentage =
        entry.percentage === null || entry.percentage === undefined
          ? null
          : finiteNumber(entry.percentage)
      if (percentage !== null && (percentage < 0 || percentage > 100)) return null
      if (
        entry.percentage !== null &&
        entry.percentage !== undefined &&
        percentage === null
      ) {
        return null
      }
      const valueUsd =
        entry.valueUsd === null || entry.valueUsd === undefined
          ? null
          : nonNegative(entry.valueUsd)
      if (
        entry.valueUsd !== null &&
        entry.valueUsd !== undefined &&
        valueUsd === null
      ) {
        return null
      }
      const label =
        entry.label === null || entry.label === undefined
          ? null
          : typeof entry.label === 'string'
            ? entry.label
            : null
      if (entry.label !== null && entry.label !== undefined && typeof entry.label !== 'string') {
        return null
      }
      holders.push({ address, label, amount, percentage, valueUsd })
    }
    // Deterministic order: largest amount first.
    holders.sort((a, b) => b.amount - a.amount)
    return { mint, fetchedAt, poolReserveUsd, holders }
  } catch {
    return null
  }
}
