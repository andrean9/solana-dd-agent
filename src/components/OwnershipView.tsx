/**
 * Ownership view — presentational rendering of an OwnershipSummary
 * (SPEC §2.7 W1/W2, Fase 7). No fetching here: the parent WalletPanel
 * owns the request state, this component only renders the summary.
 *
 * Honesty rules, enforced by the rendering (not just the backend):
 * - `valueUsd: null` renders "tidak dapat dinilai", never $0.
 * - Percentage is labelled "dari total nilai wallet Solana".
 * - PnL renders ONLY from W2 (`pnl.status === 'available'`). The 24h
 *   price change is shown next to the price and is never labelled PnL;
 *   when PnL is unavailable the panel says so with the reason instead of
 *   showing a 0.
 */
import type { OwnershipSummary } from '../../api/wallet.ts'
import { formatPct, formatUsd, formatWib, shortAddress } from '../lib/format.ts'

function formatAmount(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'tidak tersedia'
  return v.toLocaleString('id-ID', { maximumFractionDigits: 6 })
}

function formatSignedUsd(v: number | null | undefined): string {
  if (v === null || v === undefined) return 'tidak tersedia'
  const sign = v > 0 ? '+' : ''
  return `${sign}${formatUsd(v)}`
}

function PnlAvailable({ pnl }: { pnl: Extract<OwnershipSummary['pnl'], { status: 'available' }> }) {
  return (
    <div>
      <h3>PnL — menurut CoinGecko</h3>
      <p>
        Realized (sepanjang waktu):{' '}
        <strong>{formatSignedUsd(pnl.realizedUsd)}</strong>
        {' '}· Unrealized (sepanjang waktu):{' '}
        <strong>{formatSignedUsd(pnl.unrealizedUsd)}</strong>
      </p>
      {pnl.averageBuyPriceUsd !== null && pnl.averageBuyPriceUsd !== undefined && (
        <p className="muted small">
          Harga beli rata-rata: {formatUsd(pnl.averageBuyPriceUsd)}
        </p>
      )}
      {pnl.totalBuyCount !== null && pnl.totalSellCount !== null && (
        <p className="muted small">
          {pnl.totalBuyCount} pembelian · {pnl.totalSellCount} penjualan tercatat
        </p>
      )}
      <p className="muted small">
        PnL dihitung CoinGecko dari riwayat trade wallet ini. Token yang
        masuk lewat transfer (bukan trade) tidak tercatat di PnL.
      </p>
    </div>
  )
}

function PnlUnavailable({ pnl }: { pnl: Extract<OwnershipSummary['pnl'], { status: 'unavailable' }> }) {
  return (
    <div>
      <h3>PnL — menurut CoinGecko</h3>
      <p className="muted">
        PnL tidak dapat dihitung: {pnl.reason ?? 'data PnL tidak tersedia.'}
      </p>
      <p className="muted small">
        Perubahan harga 24 jam di atas bukan PnL — PnL butuh harga beli,
        dan Coingecko hanya menghitungnya dari riwayat trade wallet.
      </p>
    </div>
  )
}

export function OwnershipView({ summary }: { summary: OwnershipSummary }) {
  if (summary.status === 'unavailable') {
    return (
      <div>
        <p className="muted">
          Kepemilikan tidak dapat ditampilkan: {summary.reason ?? 'data wallet tidak tersedia.'}
        </p>
        <p className="muted small">Data per {formatWib(summary.fetchedAt)}</p>
      </div>
    )
  }

  if (summary.status === 'not_held') {
    return (
      <div>
        <p>Token ini tidak ada di wallet yang terhubung.</p>
        {summary.totalValueUsdSolana !== null && (
          <p className="muted small">
            Total nilai wallet Solana: {formatUsd(summary.totalValueUsdSolana)}
            {summary.totalHoldings !== null ? ` · ${summary.totalHoldings} token` : ''}
          </p>
        )}
        {/* A wallet can have trade history (realized PnL) for a token it
            no longer holds — show it when W2 has the entry. */}
        {summary.pnl.status === 'available' && <PnlAvailable pnl={summary.pnl} />}
        <p className="muted small">Data per {formatWib(summary.fetchedAt)} · Data by CoinGecko API</p>
      </div>
    )
  }

  const h = summary.holding
  return (
    <div>
      <p>
        Anda memegang <strong>{formatAmount(h?.balance)} {h?.symbol ?? ''}</strong>
        {h?.name ? ` (${h.name})` : ''}
      </p>
      <p>
        Nilai saat ini:{' '}
        <strong>
          {h?.valueUsd === null || h?.valueUsd === undefined
            ? 'tidak dapat dinilai'
            : formatUsd(h.valueUsd)}
        </strong>
        {h?.priceUsd !== null && h?.priceUsd !== undefined && (
          <>
            {' '}· harga {formatUsd(h.priceUsd)}
            {h?.change24hPct !== null && h?.change24hPct !== undefined && (
              <> ({formatPct(h.change24hPct)} / 24 jam)</>
            )}
          </>
        )}
      </p>
      {summary.percentageOfSolanaWallet !== null && (
        <p>
          {formatPct(summary.percentageOfSolanaWallet)} dari total nilai wallet Solana
        </p>
      )}
      {summary.totalValueUsdSolana !== null && (
        <p className="muted small">
          Total nilai wallet Solana: {formatUsd(summary.totalValueUsdSolana)}
          {summary.totalHoldings !== null ? ` · ${summary.totalHoldings} token` : ''}
        </p>
      )}

      {summary.pnl.status === 'available' ? (
        <PnlAvailable pnl={summary.pnl} />
      ) : (
        <PnlUnavailable pnl={summary.pnl} />
      )}

      <p className="muted small">
        Wallet {shortAddress(summary.walletAddress)} · Data per {formatWib(summary.fetchedAt)} · Data by CoinGecko API
      </p>
    </div>
  )
}
