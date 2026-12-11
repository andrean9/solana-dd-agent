/**
 * Risk flags panel (SPEC §5.3, Fase 5).
 *
 * Every flag shows trigger condition (threshold), observed value, status
 * and the interpretation note — plus its source citations. Flags are the
 * agent's own product rules, labelled as such (never presented as a
 * CoinGecko score).
 */
import type { MemoDocument } from '../lib/memo-types.ts'
import { CitedText } from '../lib/citations.tsx'
import { highlightSource } from '../lib/scroll.ts'

type Flag = MemoDocument['flags'][number]

const STATUS_LABEL: Record<string, string> = {
  red: 'Merah',
  yellow: 'Kuning',
  green: 'Hijau',
  neutral: 'Netral',
  unknown: 'Tidak diketahui',
}

const STATUS_ORDER = ['red', 'yellow', 'green', 'neutral', 'unknown']

export function FlagsPanel({ flags }: { flags: Flag[] }) {
  if (flags.length === 0) {
    return <p className="muted">Tidak ada bendera untuk token ini.</p>
  }
  const counts = new Map<string, number>()
  for (const f of flags) counts.set(f.status, (counts.get(f.status) ?? 0) + 1)
  const sorted = [...flags].sort(
    (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status),
  )
  return (
    <div className="flags">
      <p className="flags-summary">
        {STATUS_ORDER.filter((s) => counts.has(s)).map((s) => (
          <span key={s} className={`flag-count flag-${s}`}>
            {counts.get(s)} {STATUS_LABEL[s]?.toLowerCase() ?? s}
          </span>
        ))}
      </p>
      <ul className="flag-list">
        {sorted.map((f) => (
          <li key={f.id} className={`flag flag-${f.status}`}>
            <p className="flag-name">
              <span className={`flag-dot flag-dot-${f.status}`} aria-hidden="true" />
              {f.name}{' '}
              <span className="flag-status">
                ({STATUS_LABEL[f.status] ?? f.status})
              </span>
            </p>
            <p className="flag-detail">
              Teramati: <strong>{f.observed}</strong> · Batas: {f.threshold}
            </p>
            <p className="flag-note">
              <CitedText text={f.note} />{' '}
              {f.sourceIds.map((id) => (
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
      </ul>
      <p className="muted small">
        Bendera risiko dihitung oleh agen ini dari data di atas, bukan skor
        dari CoinGecko.
      </p>
    </div>
  )
}
