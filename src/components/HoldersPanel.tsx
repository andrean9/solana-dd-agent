/**
 * Holders + Sell Watch panel (SPEC §2.5, §2.5.1, Phase 5).
 *
 * Structured top-holders table (address, label, %, value) with an expand
 * toggle to all 40, plus the Sell Watch block: events are labelled
 * "sell indication" unless a matching sell trade confirmed them
 * ("confirmed via trades"). The honesty note is always shown — a
 * balance decrease is never presented as certain proof of a sale.
 */
import { useState } from 'react'
import type { MemoDocument } from '../lib/memo-types.ts'
import { formatPct, formatUsd, formatWib, shortAddress } from '../lib/format.ts'
import { highlightSource } from '../lib/scroll.ts'

type Holders = NonNullable<MemoDocument['holders']>
type SellWatch = NonNullable<MemoDocument['sellWatch']>

function HolderRow({ h }: { h: Holders['holders'][number] }) {
  return (
    <tr>
      <td>{h.rank}</td>
      <td>
        <a
          href={`https://solscan.io/account/${h.address}`}
          target="_blank"
          rel="noreferrer"
          title={h.address}
        >
          {shortAddress(h.address)}
        </a>
      </td>
      <td>{h.label ?? 'unlabeled'}</td>
      <td>{formatPct(h.percentage)}</td>
      <td>{formatUsd(h.valueUsd)}</td>
    </tr>
  )
}

function SellWatchBlock({ sw }: { sw: SellWatch }) {
  if (sw.status === 'no_previous') {
    return (
      <div className="sellwatch">
        <h3>Top Holder Sell Watch</h3>
        <p className="muted">
          No comparison data yet — refresh the memo again later. The
          top-holder snapshot has been saved in this browser for the next
          comparison.
        </p>
      </div>
    )
  }
  if (sw.status === 'unavailable') {
    return (
      <div className="sellwatch">
        <h3>Top Holder Sell Watch</h3>
        <p className="muted">
          Top-holder data unavailable — selling cannot be monitored
          {sw.reason ? ` (${sw.reason})` : '.'}
        </p>
      </div>
    )
  }
  if (sw.status === 'no_change') {
    return (
      <div className="sellwatch">
        <h3>Top Holder Sell Watch</h3>
        <p>
          No selling detected yet — no top-10 wallet balance has
          decreased since the previous snapshot.
        </p>
        {sw.inflows.length > 0 && (
          <p className="muted small">
            Balance up / new wallets in the top 10: {sw.inflows.length}{' '}
            wallet(s).
          </p>
        )}
      </div>
    )
  }
  return (
    <div className="sellwatch">
      <h3>Top Holder Sell Watch</h3>
      <p>
        <strong>{sw.sellingWallets} top-10 wallet(s)</strong> detected
        selling since the previous snapshot
        {sw.coordinated && (
          <>
            {' '}
            · <span className="flag-red">Coordinated selling</span>
          </>
        )}
        {sw.totalBig && (
          <>
            {' '}
            · <span className="flag-red">Large total decrease</span>
          </>
        )}
      </p>
      <ul className="sell-events">
        {sw.events.map((e) => (
          <li key={e.address} className="sell-event">
            <p>
              <a
                href={e.explorerUrl}
                target="_blank"
                rel="noreferrer"
                title={e.address}
              >
                {shortAddress(e.address)}
              </a>
              {e.label ? ` (${e.label})` : ' (unlabeled)'} ·{' '}
              <span
                className={
                  e.size === 'large' ? 'flag-red' : ''
                }
              >
                {e.size === 'large' ? 'large sale' : 'small sale'}
              </span>{' '}
              ·{' '}
              <span className="sell-label">{e.sellLabel}</span>
            </p>
            <p className="muted small">
              Down {formatPct(e.decreasePctOfWallet)} of the wallet balance
              {e.decreasePctOfReserve !== null &&
                ` · ${formatPct(e.decreasePctOfReserve)} of the reserve pool`}
              {' · '}Detected {formatWib(e.detectedAt)}
              {e.derivedId !== null && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="cite"
                    onClick={() => highlightSource(e.derivedId as string)}
                    title={`View provenance ${e.derivedId}`}
                  >
                    [{e.derivedId}]
                  </button>
                </>
              )}
            </p>
            {e.confirmingTxUrl !== null && (
              <p className="muted small">
                Confirmed via trade:{' '}
                <a href={e.confirmingTxUrl} target="_blank" rel="noreferrer">
                  view transaction
                </a>
              </p>
            )}
            {e.note !== null && <p className="muted small">{e.note}</p>}
          </li>
        ))}
      </ul>
      <p className="muted small">
        A balance decrease is a <strong>sell indication</strong>, not
        proof — it could also be a transfer between one's own wallets, a
        wallet migration, or a move to custody/an exchange. Only a matching
        trade upgrades the label to "confirmed via trades".
      </p>
    </div>
  )
}

export function HoldersPanel({
  holders,
  sellWatch,
  distributionText,
}: {
  holders: MemoDocument['holders']
  sellWatch: MemoDocument['sellWatch']
  distributionText: string | null
}) {
  const [expanded, setExpanded] = useState(false)
  if (holders === null) {
    return (
      <div>
        <p className="muted">
          Top-holder data unavailable — holder concentration cannot be
          assessed.
        </p>
        {sellWatch !== null && <SellWatchBlock sw={sellWatch} />}
      </div>
    )
  }
  const shown = expanded ? holders.holders : holders.holders.slice(0, 10)
  return (
    <div>
      {distributionText !== null && <p>{distributionText}</p>}
      <p className="muted small">
        Holder data updated:{' '}
        {formatWib(holders.lastUpdatedAt)}
      </p>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Wallet</th>
              <th>Label</th>
              <th>% of supply</th>
              <th>Value (USD)</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((h) => (
              <HolderRow key={h.address} h={h} />
            ))}
          </tbody>
        </table>
      </div>
      {holders.holders.length > 10 && (
        <button
          type="button"
          className="link-button"
          onClick={() => setExpanded(!expanded)}
        >
          {expanded
            ? 'Show top 10 only'
            : `View all ${holders.holders.length} holders`}
        </button>
      )}
      {sellWatch !== null && <SellWatchBlock sw={sellWatch} />}
    </div>
  )
}
