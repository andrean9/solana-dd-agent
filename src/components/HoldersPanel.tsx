/**
 * Holders + Sell Watch panel (SPEC §2.5, §2.5.1, Fase 5).
 *
 * Structured top-holders table (address, label, %, value) with an expand
 * toggle to all 40, plus the Sell Watch block: events are labelled
 * "indikasi penjualan" unless a matching sell trade confirmed them
 * ("terkonfirmasi via trade"). The honesty note is always shown — a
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
      <td>{h.label ?? 'tanpa label'}</td>
      <td>{formatPct(h.percentage)}</td>
      <td>{formatUsd(h.valueUsd)}</td>
    </tr>
  )
}

function SellWatchBlock({ sw }: { sw: SellWatch }) {
  if (sw.status === 'no_previous') {
    return (
      <div className="sellwatch">
        <h3>Pemantauan Penjualan Top Holder (Sell Watch)</h3>
        <p className="muted">
          Belum ada data pembanding — refresh memo lagi nanti. Snapshot top
          holder sudah disimpan di browser ini untuk perbandingan berikutnya.
        </p>
      </div>
    )
  }
  if (sw.status === 'unavailable') {
    return (
      <div className="sellwatch">
        <h3>Pemantauan Penjualan Top Holder (Sell Watch)</h3>
        <p className="muted">
          Data top holder tidak tersedia — penjualan tidak dapat dipantau
          {sw.reason ? ` (${sw.reason})` : '.'}
        </p>
      </div>
    )
  }
  if (sw.status === 'no_change') {
    return (
      <div className="sellwatch">
        <h3>Pemantauan Penjualan Top Holder (Sell Watch)</h3>
        <p>
          Belum ada penjualan terdeteksi — tidak ada dompet top-10 yang
          saldonya berkurang sejak snapshot sebelumnya.
        </p>
        {sw.inflows.length > 0 && (
          <p className="muted small">
            Saldo naik / dompet baru masuk top-10: {sw.inflows.length} dompet.
          </p>
        )}
      </div>
    )
  }
  return (
    <div className="sellwatch">
      <h3>Pemantauan Penjualan Top Holder (Sell Watch)</h3>
      <p>
        <strong>{sw.sellingWallets} dompet top-10</strong> terdeteksi
        menjual sejak snapshot sebelumnya
        {sw.coordinated && (
          <>
            {' '}
            · <span className="flag-red">Penjualan terkoordinasi</span>
          </>
        )}
        {sw.totalBig && (
          <>
            {' '}
            · <span className="flag-red">Total penurunan besar</span>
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
              {e.label ? ` (${e.label})` : ' (tanpa label)'} ·{' '}
              <span className={e.size === 'besar' ? 'flag-red' : ''}>
                penjualan {e.size}
              </span>{' '}
              ·{' '}
              <span className="sell-label">{e.sellLabel}</span>
            </p>
            <p className="muted small">
              Berkurang {formatPct(e.decreasePctOfWallet)} dari saldo dompet
              {e.decreasePctOfReserve !== null &&
                ` · ${formatPct(e.decreasePctOfReserve)} dari pool reserve`}
              {' · '}Terdeteksi {formatWib(e.detectedAt)}
              {e.derivedId !== null && (
                <>
                  {' '}
                  <button
                    type="button"
                    className="cite"
                    onClick={() => highlightSource(e.derivedId as string)}
                    title={`Lihat provenance ${e.derivedId}`}
                  >
                    [{e.derivedId}]
                  </button>
                </>
              )}
            </p>
            {e.confirmingTxUrl !== null && (
              <p className="muted small">
                Terkonfirmasi via trade:{' '}
                <a href={e.confirmingTxUrl} target="_blank" rel="noreferrer">
                  lihat transaksi
                </a>
              </p>
            )}
            {e.note !== null && <p className="muted small">{e.note}</p>}
          </li>
        ))}
      </ul>
      <p className="muted small">
        Penurunan saldo adalah <strong>indikasi penjualan</strong>, bukan
        kepastian — bisa juga transfer antar-dompet sendiri, migrasi wallet,
        atau pemindahan ke custody/exchange. Hanya trade yang cocok yang
        menaikkan label menjadi "terkonfirmasi via trade".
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
          Data top holder tidak tersedia — konsentrasi holder tidak dapat
          dinilai.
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
        Data holder diperbarui:{' '}
        {formatWib(holders.lastUpdatedAt)}
      </p>
      <div className="table-wrap">
        <table className="data-table">
          <thead>
            <tr>
              <th>#</th>
              <th>Dompet</th>
              <th>Label</th>
              <th>% Suplai</th>
              <th>Nilai (USD)</th>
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
            ? 'Tampilkan 10 teratas saja'
            : `Lihat semua ${holders.holders.length} holder`}
        </button>
      )}
      {sellWatch !== null && <SellWatchBlock sw={sellWatch} />}
    </div>
  )
}
