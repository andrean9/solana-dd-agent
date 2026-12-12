/**
 * Category peers table (SPEC §2.6, Phase 5).
 *
 * Structured table from the memo's `peers` field. When the token is not
 * listed, the section is unavailable and the reason is shown instead —
 * never a fabricated row. The citation points at the real /coins/markets
 * call in the Sources panel (looked up by source key, never hardcoded).
 */
import type { MemoDocument } from '../lib/memo-types.ts'
import { formatUsd } from '../lib/format.ts'
import { highlightSource } from '../lib/scroll.ts'

export function PeersTable({
  peers,
  peerCategory,
  reason,
  marketsSourceId,
}: {
  peers: MemoDocument['peers']
  peerCategory: MemoDocument['peerCategory']
  reason: string | null
  marketsSourceId: string | null
}) {
  if (peers.length === 0) {
    return (
      <p className="muted">
        Category peers unavailable
        {reason ? ` — ${reason}` : '.'}
      </p>
    )
  }
  return (
    <div>
      <p className="muted small">
        Category: <strong>{peerCategory ?? 'unavailable'}</strong> · Data
        by CoinGecko API
      </p>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>Token</th>
              <th>Price</th>
              <th>Market cap</th>
              <th>24h</th>
            </tr>
          </thead>
          <tbody>
            {peers.map((p) => (
              <tr key={p.id}>
                <td>
                  {p.name} ({p.symbol})
                </td>
                <td>
                  {p.currentPriceUsd !== null
                    ? `$${p.currentPriceUsd.toLocaleString('en-US', { maximumFractionDigits: 6 })}`
                    : 'unavailable'}
                </td>
                <td>{formatUsd(p.marketCapUsd)}</td>
                <td>
                  {p.change24hPct !== null
                    ? `${p.change24hPct >= 0 ? '+' : ''}${p.change24hPct.toLocaleString('en-US', { maximumFractionDigits: 2 })}%`
                    : 'unavailable'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {marketsSourceId !== null && (
        <p className="muted small">
          Source:{' '}
          <button
            type="button"
            className="cite"
            onClick={() => highlightSource(marketsSourceId)}
            title={`View source ${marketsSourceId}`}
          >
            [{marketsSourceId}]
          </button>{' '}
          /coins/markets.
        </p>
      )}
    </div>
  )
}
