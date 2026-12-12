/**
 * Evidence & citations layer (SPEC §1.3.1, Phase 4).
 *
 * One shared source log for every API call behind a memo: resolution
 * (R1/R2/R3), the fetch pipeline, and the Sell Watch trades call. The log
 * is created per memo in `api/dd.ts` and passed down, so the Sources panel
 * lists calls in the order they happened.
 *
 * Source schema (SPEC §1.3.1) — one object per API call:
 *   - id: "S1", "S2", ... in call order.
 *   - key: stable lookup key for citations ('info', 'market', 'holders',
 *     'coin', 'markets', 'trades', 'resolve-search', ...). The UI and the
 *     memo renderer cite by key, never by substring-matching endpoints.
 *   - endpoint: the call as written, e.g.
 *     "GET /onchain/networks/solana/tokens/{address}/info".
 *   - fetchedAt: when the agent fetched the data.
 *   - sourceUpdatedAt: when the DATA PROVIDER last updated that data, when
 *     the response carries it (holders `last_updated_at`, token-info
 *     `holders.last_updated`). Null when the response has no such field —
 *     the memo must never look more real-time than its data.
 *   - lastTradeTimestamp: timestamp of the latest trade seen, only for the
 *     trades call.
 *   - rawSnippet: a SMALL excerpt of the raw values the agent actually
 *     used (a few scalar fields). Never a full payload — top holders are
 *     summarised as a count + top-1 percentage, never 40 rows.
 *   - status: HTTP status, or 'error' when no status was reported.
 *
 * Derived provenance: numbers the agent COMPUTED from API data (24h
 * high/low from the last OHLCV candle, pool age, Sell Watch decrease
 * percentages) must name their formula + displayed value + the source ids
 * they were computed from, so a judge can tell an API number apart from
 * an agent-computed one.
 */

export interface SourceMeta {
  sourceUpdatedAt?: string | null
  lastTradeTimestamp?: string | null
  rawSnippet?: Record<string, unknown> | null
}

export interface SourceEntry {
  id: string
  key: string
  endpoint: string
  fetchedAt: string
  status: number | 'error'
  sourceUpdatedAt?: string | null
  lastTradeTimestamp?: string | null
  rawSnippet?: Record<string, unknown> | null
}

export interface DerivedProvenance {
  id: string
  label: string
  formula: string
  value: string
  sourceIds: string[]
}

export type RecordCallResult<T> =
  | { ok: true; value: T; id: string }
  | { ok: false; error: unknown; id: string }

function statusFromError(err: unknown): number | 'error' {
  // ApiError carries .status; anything else is reported as 'error'.
  const maybe = err as { status?: unknown } | null
  if (
    maybe &&
    typeof maybe === 'object' &&
    typeof maybe.status === 'number'
  ) {
    return maybe.status
  }
  return 'error'
}

/**
 * Per-memo log of API calls, in call order. One instance is created per
 * /api/dd request and shared by resolution, the pipeline and the trades
 * call, so ids are unique (S1, S2, ...) across the whole memo.
 */
export class SourceLog {
  private seq = 0
  private list: SourceEntry[] = []

  /** Record one call. Returns the assigned source id. */
  record(
    key: string,
    endpoint: string,
    status: number | 'error',
    meta: SourceMeta = {},
  ): string {
    const id = `S${++this.seq}`
    this.list.push({
      id,
      key,
      endpoint,
      fetchedAt: new Date().toISOString(),
      status,
      sourceUpdatedAt: meta.sourceUpdatedAt ?? null,
      lastTradeTimestamp: meta.lastTradeTimestamp ?? null,
      rawSnippet: meta.rawSnippet ?? null,
    })
    return id
  }

  /**
   * Run an API call and record it (success or failure). The error is
   * returned, not thrown, so callers keep their existing error handling.
   * `meta` is computed from the returned value on success only.
   */
  async recordCall<T>(
    key: string,
    endpoint: string,
    fn: () => Promise<T>,
    meta?: (value: T) => SourceMeta,
  ): Promise<RecordCallResult<T>> {
    try {
      const value = await fn()
      const id = this.record(key, endpoint, 200, meta ? meta(value) : {})
      return { ok: true, value, id }
    } catch (err) {
      const id = this.record(key, endpoint, statusFromError(err))
      return { ok: false, error: err, id }
    }
  }

  find(key: string): SourceEntry | undefined {
    return this.list.find((s) => s.key === key)
  }

  /** All entries, in call order. Returns a copy. */
  get entries(): SourceEntry[] {
    return [...this.list]
  }
}

/** Source ids for a key (usually exactly one); empty when never called. */
export function sourceIdsForKey(
  sources: SourceEntry[],
  key: string,
): string[] {
  const found = sources.find((s) => s.key === key)
  return found ? [found.id] : []
}
