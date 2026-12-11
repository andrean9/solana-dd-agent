/**
 * Sources panel (SPEC §1.3.1, Fase 4+5).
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
    <section className="sources-panel" aria-label="Sumber">
      <h2>Sumber</h2>
      <p className="muted small">
        Tiap panggilan API di balik memo ini, sesuai urutan pemanggilan. Klik
        kutipan [n] di memo untuk melompat ke entri sumbernya. Data by
        CoinGecko API.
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
              Diambil: {formatWib(s.fetchedAt)}
              {s.sourceUpdatedAt !== null &&
                ` · Data diperbarui penyedia: ${formatWib(s.sourceUpdatedAt)}`}
              {s.lastTradeTimestamp !== null &&
                ` · Trade terakhir: ${formatWib(s.lastTradeTimestamp)}`}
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
          <h3>Angka turunan (dihitung agen, bukan angka mentah API)</h3>
          <ol className="source-list">
            {memo.derived.map((d) => (
              <li key={d.id} id={`source-${d.id}`} className="source-entry">
                <p className="source-head">
                  <strong>[{d.id}]</strong> {d.label}: <strong>{d.value}</strong>
                </p>
                <p className="source-meta">Rumus: {d.formula}</p>
                <p className="source-meta">
                  Dihitung dari:{' '}
                  {d.sourceIds.map((id) => (
                    <button
                      key={id}
                      type="button"
                      className="cite"
                      onClick={() => highlightSource(id)}
                      title={`Lihat sumber ${id}`}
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
