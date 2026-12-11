/**
 * Token input + candidate picker (SPEC §2.1, Fase 5).
 *
 * Accepts a ticker or a Solana mint address. Quick examples include the
 * one-click unlisted-token demo (bob — SPEC §6.2). When the ticker is
 * ambiguous the server returns candidates and the picker is shown; the
 * agent never auto-picks.
 */
import type { FormEvent } from 'react'
import type { ResolvedCandidate } from '../lib/memo-types.ts'
import { EXAMPLE_MINT_BOB } from '../lib/memo-types.ts'

const EXAMPLES = [
  { label: 'JUP', value: 'JUP' },
  { label: 'BONK', value: 'BONK' },
  { label: 'RAY', value: 'RAY' },
  { label: 'bob — contoh token belum terdaftar', value: EXAMPLE_MINT_BOB },
]

export function TokenInput({
  value,
  onChange,
  onSubmit,
  loading,
}: {
  value: string
  onChange: (v: string) => void
  onSubmit: (query: string) => void
  loading: boolean
}) {
  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSubmit(value)
  }
  return (
    <div>
      <form className="input-row" onSubmit={submit}>
        <input
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Ticker atau alamat mint Solana (mis. JUP)"
          aria-label="Ticker atau alamat mint Solana"
          disabled={loading}
        />
        <button type="submit" disabled={loading || value.trim() === ''}>
          {loading ? 'Menganalisis…' : 'Analisis'}
        </button>
      </form>
      <p className="examples">
        Contoh cepat:{' '}
        {EXAMPLES.map((ex, i) => (
          <span key={ex.value}>
            {i > 0 && ' · '}
            <button
              type="button"
              className="link-button"
              disabled={loading}
              onClick={() => onSubmit(ex.value)}
            >
              {ex.label}
            </button>
          </span>
        ))}
      </p>
    </div>
  )
}

export function CandidatePicker({
  query,
  candidates,
  onPick,
  onCancel,
}: {
  query: string
  candidates: ResolvedCandidate[]
  onPick: (c: ResolvedCandidate) => void
  onCancel: () => void
}) {
  return (
    <div className="picker" role="dialog" aria-label="Pilih token">
      <h2>Beberapa token cocok dengan "{query}"</h2>
      <p className="muted">
        Pilih salah satu — agen tidak pernah menebak sendiri bila ticker
        ambigu.
      </p>
      <ul className="picker-list">
        {candidates.map((c) => (
          <li key={c.mint}>
            <button
              type="button"
              className="picker-item"
              onClick={() => onPick(c)}
            >
              <strong>
                {c.name} ({c.symbol})
              </strong>
              {c.marketCapRank !== null && (
                <span className="muted small"> · peringkat #{c.marketCapRank}</span>
              )}
              <br />
              <span className="muted small">{c.mint}</span>
            </button>
          </li>
        ))}
      </ul>
      <button type="button" className="link-button" onClick={onCancel}>
        Batal
      </button>
    </div>
  )
}
