/**
 * Sources panel (SPEC §1.3.1, Phase 4+5).
 *
 * Every API call behind the memo, in call order, with endpoint, fetch
 * time, status, provider update time and a small raw snippet — plus the
 * derived-provenance entries (agent-computed numbers with their formula),
 * so a judge can tell an API number apart from a computed one.
 */
import type { MemoDocument } from '../lib/memo-types.ts'
import { formatWib } from '../lib/format.ts'
import { highlightSource } from '../lib/scroll.ts'

export function SourcesPanel({ memo }: { memo: MemoDocument }) {
  return (
    <section className="sources-panel" aria-label="Sources">
      <h2>Sources</h2>
      <p className="muted small">
        Every API call behind this memo, in call order. Click a [n]
        citation in the memo to jump to its source entry. Data by CoinGecko
        API.
      </p>
      <ol className="source-list">
        {memo.sources.map((s) => (
          <li key={s.id} id={`source-${s.id}`} className="source-entry">
            <p className="source-head">
              <strong>[{s.id}]</strong>{' '}
              <code>{s.endpoint}</code>{' '}
              <span
                className={`status-badge ${s.status === 200 ? 'status-ok' : 'status-bad'}`}
              >
                {s.status === 'error' ? 'error' : s.status}
              </span>
            </p>
            <p className="source-meta">
              Fetched: {formatWib(s.fetchedAt)}
              {s.sourceUpdatedAt !== null &&
                ` · Provider data updated: ${formatWib(s.sourceUpdatedAt)}`}
              {s.lastTradeTimestamp !== null &&
                ` · Last trade: ${formatWib(s.lastTradeTimestamp)}`}
            </p>
            {s.rawSnippet !== null && (
              <p className="source-snippet">
                <code>{JSON.stringify(s.rawSnippet)}</code>
              </p>
            )}
          </li>
        ))}
      </ol>
      {memo.derived.length > 0 && (
        <div className="derived-block">
          <h3>Derived figures (computed by the agent, not raw API numbers)</h3>
          <ol className="source-list">
            {memo.derived.map((d) => (
              <li key={d.id} id={`source-${d.id}`} className="source-entry">
                <p className="source-head">
                  <strong>[{d.id}]</strong> {d.label}: <strong>{d.value}</strong>
                </p>
                <p className="source-meta">Formula: {d.formula}</p>
                <p className="source-meta">
                  Computed from:{' '}
                  {d.sourceIds.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="cite"
                      onClick={() => highlightSource(id)}
                      title={`View source ${id}`}
                    >
                      [{id}]
                    </button>
                  ))}
                </p>
              </li>
            ))}
          </ol>
        </div>
      )}
    </section>
  )
}
