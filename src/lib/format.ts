/** Shared formatting helpers (WIB dates, truncated addresses). */

/** Format an ISO timestamp in Asia/Jakarta, e.g. "11 Des 2026, 22.47 WIB". */
export function formatWib(iso: string | null | undefined): string {
  if (!iso) return 'tidak tersedia'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'tidak tersedia'
  return (
    new Intl.DateTimeFormat('id-ID', {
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

/** Format a USD value the same way the memo does ($1,2 jt / $1,23 miliar). */
export function formatUsd(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'tidak tersedia'
  if (v >= 1_000_000_000) {
    return `$${(v / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} miliar`
  }
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`
  }
  return `$${v.toLocaleString('id-ID', { maximumFractionDigits: 2 })}`
}

export function formatPct(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'tidak tersedia'
  return `${v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}
