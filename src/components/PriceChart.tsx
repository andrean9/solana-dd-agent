/**
 * Sparkline (SVG hand-rolled, SPEC §4.2): price series from the memo's
 * `chart` field — 30-day market chart (C2) for listed tokens, else the top
 * pool's OHLCV closes (L2). No chart library.
 */
import type { MemoDocument } from '../lib/memo-types.ts'

export function PriceChart({ chart }: { chart: MemoDocument['chart'] }) {
  if (!chart || chart.points.length < 2) {
    return <p className="muted">Grafik harga tidak tersedia.</p>
  }
  const pts = chart.points
  const values = pts.map((p) => p[1])
  const min = Math.min(...values)
  const max = Math.max(...values)
  const w = 300
  const h = 80
  const pad = 4
  const span = max - min || 1
  const coords = pts.map((p, i) => {
    const v = p[1]
    const x = pad + (i / (pts.length - 1)) * (w - pad * 2)
    const y = pad + (1 - (v - min) / span) * (h - pad * 2)
    return [x, y] as const
  })
  const line = coords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  const area = `${pad},${h - pad} ${line} ${w - pad},${h - pad}`
  const up = pts[pts.length - 1][1] >= pts[0][1]
  const color = up ? '#16a34a' : '#dc2626'
  return (
    <figure className="chart">
      <svg
        viewBox={`0 0 ${w} ${h}`}
        role="img"
        aria-label={`${chart.label} — ${pts.length} titik`}
        preserveAspectRatio="none"
        className="chart-svg"
      >
        <polygon points={area} fill={color} opacity="0.12" />
        <polyline points={line} fill="none" stroke={color} strokeWidth="2" />
      </svg>
      <figcaption>
        {chart.label} · {pts.length} titik
      </figcaption>
    </figure>
  )
}
