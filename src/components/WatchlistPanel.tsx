/**
 * Watchlist panel (SPEC §2.5.2, Fase 10).
 *
 * Presentational: App owns the state and the re-check logic; this panel
 * only renders the list, the alert history, and the controls.
 *
 * Honesty note is always shown: checks run while the app is open in
 * this browser — there is no server-side scheduled check in v1, so the
 * panel never claims one.
 */
import type {
  WatchAlert,
  WatchCheckRecord,
  WatchedToken,
} from '../lib/watchlist.ts'
import { formatUsd, formatWib, shortAddress } from '../lib/format.ts'

export type WatchCheckStatus = 'checking' | 'done' | 'error'

const KIND_LABEL: Record<WatchAlert['kind'], string> = {
  sell: 'Penjualan top holder',
  price: 'Harga bergerak',
  reserve: 'Pool reserve berubah',
  flags: 'Bendera merah bertambah',
}

const SEVERITY_DOT: Record<WatchAlert['severity'], string> = {
  red: 'flag-dot-red',
  yellow: 'flag-dot-yellow',
  info: 'flag-dot-neutral',
}

interface WatchlistPanelProps {
  tokens: WatchedToken[]
  checks: Record<string, WatchCheckRecord>
  alerts: WatchAlert[]
  checking: boolean
  checkStatus: Record<string, WatchCheckStatus>
  checkError: string | null
  lastCheckedAt: string | null
  currentMint: string | null
  currentTicker: string | null
  currentName: string | null
  onAddCurrent: () => void
  onRemove: (mint: string) => void
  onCheckAll: () => void
  onAnalyze: (mint: string) => void
  onClearAlerts: () => void
}

function WatchlistPanel(props: WatchlistPanelProps) {
  const {
    tokens,
    checks,
    alerts,
    checking,
    checkStatus,
    checkError,
    lastCheckedAt,
    currentMint,
    currentTicker,
    currentName,
    onAddCurrent,
    onRemove,
    onCheckAll,
    onAnalyze,
    onClearAlerts,
  } = props
  const currentWatched =
    currentMint !== null && tokens.some((t) => t.mint === currentMint)

  return (
    <section className="memo-section watchlist" aria-label="Watchlist">
      <h2>👀 Watchlist — Pemantauan Token</h2>
      <p className="muted">
        Simpan token untuk dipantau. Aplikasi memeriksa ulang harga, pool
        reserve, bendera merah, dan penjualan top holder setiap kali dibuka
        — dan kapan pun Anda menekan "Periksa ulang semua". Pemeriksaan
        berjalan saat aplikasi dibuka di browser ini; tidak ada pemeriksaan
        server terjadwal di versi ini.
      </p>

      {currentMint !== null && !currentWatched && (
        <p>
          <button type="button" className="refresh-button" onClick={onAddCurrent}>
            ＋ Pantau {currentTicker ?? shortAddress(currentMint)} ({currentName ?? 'tanpa nama'})
          </button>
        </p>
      )}
      {currentMint !== null && currentWatched && (
        <p className="muted">
          Token ini sudah ada di Watchlist.{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => onRemove(currentMint)}
          >
            Hapus dari Watchlist
          </button>
        </p>
      )}

      {tokens.length === 0 ? (
        <p className="muted">
          Watchlist masih kosong. Analisis sebuah token, lalu tekan "Pantau
          token ini" untuk menambahkannya.
        </p>
      ) : (
        <>
          <p>
            <button
              type="button"
              className="refresh-button"
              onClick={onCheckAll}
              disabled={checking}
            >
              {checking ? 'Memeriksa…' : 'Periksa ulang semua'}
            </button>{' '}
            {lastCheckedAt !== null && (
              <span className="muted">
                Terakhir diperiksa: {formatWib(lastCheckedAt)}
              </span>
            )}
          </p>
          {checkError !== null && (
            <p className="error-box" role="alert">
              {checkError}
            </p>
          )}
          <table className="data-table">
            <thead>
              <tr>
                <th>Token</th>
                <th>Harga terakhir</th>
                <th>Terakhir diperiksa</th>
                <th>Status</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {tokens.map((t) => {
                const check = checks[t.mint]
                const status = checkStatus[t.mint]
                return (
                  <tr key={t.mint}>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onAnalyze(t.mint)}
                        title={t.mint}
                      >
                        {t.ticker ?? shortAddress(t.mint)}
                      </button>
                      {t.name !== null && (
                        <span className="muted"> · {t.name}</span>
                      )}
                    </td>
                    <td>{check ? formatUsd(check.priceUsd) : 'belum diperiksa'}</td>
                    <td>{check ? formatWib(check.checkedAt) : '—'}</td>
                    <td>
                      {status === 'checking'
                        ? 'Memeriksa…'
                        : status === 'error'
                          ? 'Gagal diperiksa'
                          : status === 'done'
                            ? 'Sudah diperiksa'
                            : '—'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onRemove(t.mint)}
                      >
                        Hapus
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}

      <h3>Riwayat Peringatan</h3>
      {alerts.length === 0 ? (
        <p className="muted">
          Belum ada peringatan. Peringatan muncul di sini bila ada penjualan top
          holder, harga bergerak ≥ 5%, pool reserve berubah ≥ 10%, atau
          bendera merah bertambah — dan hanya bila memang terjadi perubahan
          (tidak ada peringatan palsu saat tidak ada yang berubah).
        </p>
      ) : (
        <>
          <p>
            <button
              type="button"
              className="link-button"
              onClick={onClearAlerts}
            >
              Bersihkan riwayat
            </button>
          </p>
          <ul className="alert-list">
            {alerts.map((a) => (
              <li key={a.id} className="alert-item">
                <span
                  className={`flag-dot ${SEVERITY_DOT[a.severity]}`}
                  aria-hidden="true"
                />
                <div>
                  <strong>{KIND_LABEL[a.kind]}</strong> — {a.message}
                  {a.detail !== null && (
                    <div className="muted">{a.detail}</div>
                  )}
                  <div className="muted">
                    {formatWib(a.checkedAt)} ·{' '}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => onAnalyze(a.mint)}
                    >
                      Lihat memo
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="muted small">Data by CoinGecko API</p>
    </section>
  )
}

export default WatchlistPanel
