/**
 * Watchlist panel (SPEC §2.5.2, Phase 10).
 *
 * Presentational: App owns the state and the re-check logic; this panel
 * only renders the list, the alert history, and the controls.
 *
 * Honesty note: the per-browser checks run while the app is open in
 * this browser. Since Phase 12 there IS a server-side scheduled check as
 * well — but only for the shared demo watchlist (JUP + bob), run hourly
 * by GitHub Action and shown in the "Scheduled server alerts"
 * section below. The panel never claims the per-browser list is
 * checked by the server.
 */
import type {
  ScheduledAlertsFile,
  WatchAlert,
  WatchCheckRecord,
  WatchedToken,
} from '../lib/watchlist.ts'
import { formatUsd, formatWib, shortAddress } from '../lib/format.ts'

export type WatchCheckStatus = 'checking' | 'done' | 'error'

const KIND_LABEL: Record<WatchAlert['kind'], string> = {
  sell: 'Top-holder selling',
  price: 'Price moved',
  reserve: 'Reserve pool changed',
  flags: 'Red flags increased',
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
  /** Scheduled server alerts (Phase 12) — null when the file is absent. */
  scheduled: ScheduledAlertsFile | null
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
    scheduled = null,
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
      <h2>👀 Watchlist — Token Monitoring</h2>
      <p className="muted">
        Save tokens to monitor. The app re-checks price, reserve pool,
        red flags, and top-holder selling every time it opens — and
        whenever you press "Re-check all". In addition, the shared demo
        watchlist (JUP + bob) is checked hourly by a GitHub Action on the
        server — see "Scheduled server alerts" below. The watchlist in
        this browser is still checked when the app opens.
      </p>

      {scheduled !== null && (
        <>
          <h3>Scheduled server alerts</h3>
          <p className="muted">
            Checked hourly by GitHub Actions (
            {scheduled.source === 'github-actions' ? 'server' : 'local'} ·{' '}
            {scheduled.workflow}) — last: {formatWib(scheduled.generatedAt)}
            {scheduled.runUrl !== null && (
              <>
                {' · '}
                <a href={scheduled.runUrl} target="_blank" rel="noreferrer">
                  View run
                </a>
              </>
            )}
            .{' '}
            {scheduled.keyMode === 'keyless'
              ? 'Without an API key: covers price, reserve pool, and flags — holders and Sell Watch need an API key.'
              : 'With an API key: covers holders and Sell Watch.'}
          </p>
          <p className="muted">
            {scheduled.tokens.map((t) => (
              <span key={t.mint}>
                {t.ticker ?? shortAddress(t.mint)}:{' '}
                {t.status === 'ok'
                  ? `checked ${formatWib(t.checkedAt)}`
                  : `check failed${t.reason ? ` (${t.reason})` : ''}`}
                {' · '}
              </span>
            ))}
          </p>
          {scheduled.alerts.length === 0 ? (
            <p className="muted">
              No new alerts from the last scheduled check — no change
              crossed a threshold since the previous check.
            </p>
          ) : (
            <ul className="alert-list">
              {scheduled.alerts.map((a) => (
                <li key={`scheduled-${a.id}`} className="alert-item">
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
                        View memo
                      </button>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      {currentMint !== null && !currentWatched && (
        <p>
          <button type="button" className="refresh-button" onClick={onAddCurrent}>
            ＋ Watch {currentTicker ?? shortAddress(currentMint)} ({currentName ?? 'unnamed'})
          </button>
        </p>
      )}
      {currentMint !== null && currentWatched && (
        <p className="muted">
          This token is already on the Watchlist.{' '}
          <button
            type="button"
            className="link-button"
            onClick={() => onRemove(currentMint)}
          >
            Remove from Watchlist
          </button>
        </p>
      )}

      {tokens.length === 0 ? (
        <p className="muted">
          The Watchlist is still empty. Analyze a token, then press "Watch
          this token" to add it.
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
              {checking ? 'Checking…' : 'Re-check all'}
            </button>{' '}
            {lastCheckedAt !== null && (
              <span className="muted">
                Last checked: {formatWib(lastCheckedAt)}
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
                <th>Last price</th>
                <th>Last checked</th>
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
                    <td>{check ? formatUsd(check.priceUsd) : 'not checked yet'}</td>
                    <td>{check ? formatWib(check.checkedAt) : '—'}</td>
                    <td>
                      {status === 'checking'
                        ? 'Checking…'
                        : status === 'error'
                          ? 'Check failed'
                          : status === 'done'
                            ? 'Checked'
                            : '—'}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="link-button"
                        onClick={() => onRemove(t.mint)}
                      >
                        Remove
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </>
      )}

      <h3>Alert History</h3>
      {alerts.length === 0 ? (
        <p className="muted">
          No alerts yet. Alerts appear here when there is top-holder
          selling, the price moves ≥ 5%, the reserve pool changes ≥ 10%, or
          red flags increase — and only when something actually changed (no
          false alerts when nothing changed).
        </p>
      ) : (
        <>
          <p>
            <button
              type="button"
              className="link-button"
              onClick={onClearAlerts}
            >
              Clear history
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
                      View memo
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
