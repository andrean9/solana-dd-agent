/**
 * Ownership view — presentational rendering of an OwnershipSummary
 * (SPEC §2.7 W1/W2, Phase 7). No fetching here: the parent WalletPanel
 * owns the request state, this component only renders the summary.
 *
 * Honesty rules, enforced by the rendering (not just the backend):
 * - `valueUsd: null` renders "cannot be assessed", never $0.
 * - Percentage is labelled "of the total Solana wallet value".
 * - PnL renders ONLY from W2 (`pnl.status === 'available'`). The 24h
 *   price change is shown next to the price and is never labelled PnL;
 *   when PnL is unavailable the panel says so with the reason instead of
 *   showing a 0.
 */
import type { OwnershipSummary } from '../../api/wallet.ts'
import { formatPct, formatUsd, formatWib, shortAddress } from '../lib/format.ts'

function formatAmount(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'unavailable'
  return v.toLocaleString('en-US', { maximumFractionDigits: 6 })
}

function formatSignedUsd(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'unavailable'
  const sign = v > 0 ? '+' : ''
  return `${sign}${formatUsd(v)}`
}

function PnlAvailable({ pnl }: { pnl: Extract<OwnershipSummary['pnl'], { status: 'available' }> }) {
  return (
    <div>
      <h3>PnL — per CoinGecko</h3>
      <p>
        Realized (all time):{' '}
        <strong>{formatSignedUsd(pnl.realizedUsd)}</strong>
        {' '}· Unrealized (all time):{' '}
        <strong>{formatSignedUsd(pnl.unrealizedUsd)}</strong>
      </p>
      {pnl.averageBuyPriceUsd !== null && pnl.averageBuyPriceUsd !== undefined && (
        <p className="muted small">
          Average buy price: {formatUsd(pnl.averageBuyPriceUsd)}
        </p>
      )}
      {pnl.totalBuyCount !== null && pnl.totalSellCount !== null && (
        <p className="muted small">
          {pnl.totalBuyCount} buys · {pnl.totalSellCount} sells recorded
        </p>
      )}
      <p className="muted small">
        CoinGecko computes PnL from this wallet's trade history. Tokens
        received via transfer (not a trade) are not recorded in PnL.
      </p>
    </div>
  )
}

function PnlUnavailable({ pnl }: { pnl: Extract<OwnershipSummary['pnl'], { status: 'unavailable' }> }) {
  return (
    <div>
      <h3>PnL — per CoinGecko</h3>
      <p className="muted">
        PnL cannot be computed: {pnl.reason ?? 'PnL data unavailable.'}
      </p>
      <p className="muted small">
        The 24h price change above is not PnL — PnL needs a buy price,
        and CoinGecko only computes it from the wallet's trade history.
      </p>
    </div>
  )
}

export function OwnershipView({ summary }: { summary: OwnershipSummary }) {
  if (summary.status === 'unavailable') {
    return (
      <div>
        <p className="muted">
          Ownership cannot be shown: {summary.reason ?? 'wallet data unavailable.'}
        </p>
        <p className="muted small">Data as of {formatWib(summary.fetchedAt)}</p>
      </div>
    )
  }

  if (summary.status === 'not_held') {
    return (
      <div>
        <p>This token is not in the connected wallet.</p>
        {summary.totalValueUsdSolana !== null && (
          <p className="muted small">
            Total Solana wallet value: {formatUsd(summary.totalValueUsdSolana)}
            {summary.totalHoldings !== null ? ` · ${summary.totalHoldings} token` : ''}
          </p>
        )}
        {/* A wallet can have trade history (realized PnL) for a token it
            no longer holds — show it when W2 has the entry. */}
        {summary.pnl.status === 'available' && <PnlAvailable pnl={summary.pnl} />}
        <p className="muted small">Data as of {formatWib(summary.fetchedAt)} · Data by CoinGecko API</p>
      </div>
    )
  }

  const h = summary.holding
  return (
    <div>
      <p>
        You hold <strong>{formatAmount(h?.balance)} {h?.symbol ?? ''}</strong>
        {h?.name ? ` (${h.name})` : ''}
      </p>
      <p>
        Current value:{' '}
        <strong>
          {h?.valueUsd === null || h?.valueUsd === undefined
            ? 'cannot be assessed'
            : formatUsd(h.valueUsd)}
        </strong>
        {h?.priceUsd !== null && h?.priceUsd !== undefined && (
          <>
            {' '}· price {formatUsd(h.priceUsd)}
            {h?.change24hPct !== null && h?.change24hPct !== undefined && (
              <> ({formatPct(h.change24hPct)} / 24h)</>
            )}
          </>
        )}
      </p>
      {summary.percentageOfSolanaWallet !== null && (
        <p>
          {formatPct(summary.percentageOfSolanaWallet)} of the total Solana wallet value
        </p>
      )}
      {summary.totalValueUsdSolana !== null && (
        <p className="muted small">
          Total Solana wallet value: {formatUsd(summary.totalValueUsdSolana)}
          {summary.totalHoldings !== null ? ` · ${summary.totalHoldings} token` : ''}
        </p>
      )}

      {summary.pnl.status === 'available' ? (
        <PnlAvailable pnl={summary.pnl} />
      ) : (
        <PnlUnavailable pnl={summary.pnl} />
      )}

      <p className="muted small">
        Wallet {shortAddress(summary.walletAddress)} · Data as of {formatWib(summary.fetchedAt)} · Data by CoinGecko API
      </p>
    </div>
  )
}
