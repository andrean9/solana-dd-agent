/** Shared formatting helpers (WIB dates, truncated addresses). */

/** Format an ISO timestamp in Asia/Jakarta, e.g. "Dec 11, 2026, 22:47 WIB". */
export function formatWib(iso: string | null | undefined): string {
  if (!iso) return 'unavailable'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'unavailable'
  return (
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Jakarta',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d) + ' WIB'
  )
}

/** Truncate a long address/hash: "A3H3…qnD". */
export function shortAddress(addr: string, head = 4, tail = 4): string {
  if (addr.length <= head + tail + 3) return addr
  return `${addr.slice(0, head)}…${addr.slice(-tail)}`
}

/** Format a USD value the same way the memo does ($1.2M / $1.23 billion). */
export function formatUsd(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'unavailable'
  if (v >= 1_000_000_000) {
    return `$${(v / 1_000_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })} billion`
  }
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`
  }
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
}

export function formatPct(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'unavailable'
  return `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}
