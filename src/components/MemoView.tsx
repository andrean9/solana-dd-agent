/**
 * Memo view (SPEC §6.1, Phase 5).
 *
 * Renders the full due-diligence memo: token header, summary, verdict
 * band, flags, all eight sections, Sell Watch (inside the holders
 * section), the Sources panel and the disclaimers. Every [S#]/[D#]
 * citation is a clickable chip that jumps to its source entry.
 * Unavailable sections show their reason honestly — never a fabricated
 * number.
 */
import type { MemoDocument } from '../lib/memo-types.ts'
import { formatWib, shortAddress } from '../lib/format.ts'
import { BodyLine, CitedText } from '../lib/citations.tsx'
import { PriceChart } from './PriceChart.tsx'
import { FlagsPanel } from './FlagsPanel.tsx'
import { HoldersPanel } from './HoldersPanel.tsx'
import { PeersTable } from './PeersTable.tsx'
import { SourcesPanel } from './SourcesPanel.tsx'

// Section titles come from the API in English; the legacy prefixes are
// kept as a fallback so a title wording change cannot hide a section.
function findSection(memo: MemoDocument, titleStarts: string[]) {
  return memo.sections.find((s) =>
    titleStarts.some((t) => s.title.startsWith(t)),
  )
}

function SectionCard({
  title,
  status,
  reason,
  children,
}: {
  title: string
  status: string
  reason: string | null
  children: React.ReactNode
}) {
  return (
    <section className="memo-section">
      <h2>
        {title}{' '}
        {status !== 'ok' && (
          <span className="status-badge status-bad">unavailable</span>
        )}
      </h2>
      {status !== 'ok' && reason !== null && (
        <p className="muted">{reason}</p>
      )}
      {children}
    </section>
  )
}

/** "Key: value" body lines as a definition list (identity section). */
function KeyValueBody({ body }: { body: string }) {
  const lines = body.split('\n').filter((l) => l.trim() !== '')
  return (
    <dl className="kv">
      {lines.map((line, i) => {
        const idx = line.indexOf(': ')
        if (idx <= 0) {
          return (
            <div key={i} className="kv-row">
              <dt className="kv-key">Info</dt>
              <dd className="kv-val">
                <CitedText text={line} />
              </dd>
            </div>
          )
        }
        return (
          <div key={i} className="kv-row">
            <dt className="kv-key">{line.slice(0, idx)}</dt>
            <dd className="kv-val">
              <CitedText text={line.slice(idx + 2)} />
            </dd>
          </div>
        )
      })}
    </dl>
  )
}

function BodyText({ body }: { body: string }) {
  const lines = body.split('\n').filter((l) => l.trim() !== '')
  const items: React.ReactNode[] = []
  const listItems: React.ReactNode[] = []
  for (const line of lines) {
    if (line.startsWith('- ')) {
      listItems.push(<BodyLine key={line} line={line} />)
    } else {
      if (listItems.length > 0) {
        items.push(<ul key={`ul-${items.length}`}>{[...listItems]}</ul>)
        listItems.length = 0
      }
      items.push(<BodyLine key={line} line={line} />)
    }
  }
  if (listItems.length > 0) {
    items.push(<ul key={`ul-${items.length}`}>{[...listItems]}</ul>)
  }
  return <>{items}</>
}

export function MemoView({
  memo,
  onRefresh,
}: {
  memo: MemoDocument
  onRefresh: () => void
}) {
  const identity = findSection(memo, ['Token Identity'])
  const history = findSection(memo, ['Price & History'])
  const liquidity = findSection(memo, ['Liquidity & Pools'])
  const holders = findSection(memo, ['Holder Concentration'])
  const security = findSection(memo, ['Security & Risk'])
  const peers = findSection(memo, ['Category Peers'])
  const rpc = findSection(memo, ['Onchain Verification (RPC)'])
  const move = findSection(memo, ['Why Did the Price Move?'])

  const reds = memo.flags.filter((f) => f.status === 'red').length
  const yellows = memo.flags.filter((f) => f.status === 'yellow').length
  const greens = memo.flags.filter((f) => f.status === 'green').length
  const unknowns = memo.flags.filter((f) => f.status === 'unknown').length

  const marketsSource =
    memo.sources.find((s) => s.key === 'markets') ?? null

  // Holders section body: first two lines are the distribution summary;
  // the rest (top-10 rows) is replaced by the structured table.
  const holderLines = holders ? holders.body.split('\n').filter((l) => l.trim() !== '') : []
  const distributionText = holderLines.length >= 2 ? holderLines.slice(0, 2).join(' ') : null

  return (
    <article className="memo">
      <header className="memo-header">
        <h2>
          {memo.token.name ?? memo.token.ticker ?? 'Unknown token'}{' '}
          {memo.token.ticker !== null && `(${memo.token.ticker})`}
        </h2>
        <p className="muted">
          <span title={memo.token.mint}>{shortAddress(memo.token.mint, 6, 6)}</span>
          {' · '}Solana · Data as of {formatWib(memo.fetchedAt)} · Data by
          CoinGecko API
        </p>
        <p className="memo-summary">
          <CitedText text={memo.summary} />
        </p>
        <p className="flags-summary">
          <span className="flag-count flag-red">{reds} red</span>{' '}
          <span className="flag-count flag-yellow">{yellows} yellow</span>{' '}
          <span className="flag-count flag-green">{greens} green</span>{' '}
          <span className="flag-count flag-unknown">{unknowns} unknown</span>
        </p>
        {memo.verdict && (
          <div className="verdict-band">
            <div className="verdict-score">
              <span className="verdict-number">{memo.verdict.score}</span>
              <span className="verdict-max">/100</span>
            </div>
            <div className="verdict-text">
              <strong>
                Due-diligence score — {memo.verdict.label}
              </strong>
              <p>{memo.verdict.verdict}</p>
              {memo.verdict.deductions.length > 0 && (
                <p className="muted">
                  Deductions:{' '}
                  {memo.verdict.deductions
                    .map((d) => `${d.name} (−${d.points})`)
                    .join('; ')}
                </p>
              )}
            </div>
          </div>
        )}
        <button type="button" className="refresh-button" onClick={onRefresh}>
          Refresh memo
        </button>
      </header>

      <div className="sections-grid">
        {identity && (
          <SectionCard title={identity.title} status={identity.status} reason={identity.reason}>
            <KeyValueBody body={identity.body} />
          </SectionCard>
        )}
        {history && (
          <SectionCard title={history.title} status={history.status} reason={history.reason}>
            <BodyText body={history.body} />
            <PriceChart chart={memo.chart} />
          </SectionCard>
        )}
        {liquidity && (
          <SectionCard title={liquidity.title} status={liquidity.status} reason={liquidity.reason}>
            <BodyText body={liquidity.body} />
          </SectionCard>
        )}
        {holders && (
          <SectionCard title={holders.title} status={holders.status} reason={holders.reason}>
            <HoldersPanel
              holders={memo.holders}
              sellWatch={memo.sellWatch}
              distributionText={distributionText}
            />
          </SectionCard>
        )}
        {security && (
          <SectionCard title={security.title} status={security.status} reason={security.reason}>
            <FlagsPanel flags={memo.flags} />
          </SectionCard>
        )}
        {peers && (
          <SectionCard title={peers.title} status={peers.status} reason={peers.reason}>
            <PeersTable
              peers={memo.peers}
              peerCategory={memo.peerCategory}
              reason={peers.reason}
              marketsSourceId={marketsSource?.id ?? null}
            />
          </SectionCard>
        )}
        {rpc && (
          <SectionCard title={rpc.title} status={rpc.status} reason={rpc.reason}>
            <BodyText body={rpc.body} />
          </SectionCard>
        )}
        {move && (
          <SectionCard title={move.title} status={move.status} reason={move.reason}>
            <BodyText body={move.body} />
          </SectionCard>
        )}
      </div>

      {memo.analysis !== null && (
        <section className="memo-section analysis-section">
          <h2>
            Agent Analysis{' '}
            <span className="status-badge">
              {memo.analysis.source === 'llm'
                ? `Written by Gemini${memo.analysis.model !== null ? ` (${memo.analysis.model})` : ''}`
                : 'Template summary — LLM unavailable'}
            </span>
          </h2>
          <p className="memo-summary">
            <CitedText text={memo.analysis.narrative} />
          </p>
          <p>
            <CitedText text={memo.analysis.agentAnalysis} />
          </p>
          {memo.analysis.source === 'template' &&
            memo.analysis.fallbackReason !== null && (
              <p className="muted">
                Reason the template was used: {memo.analysis.fallbackReason}
              </p>
            )}
          {memo.analysis.removedSentences > 0 && (
            <p className="muted">
              {memo.analysis.removedSentences} LLM sentence(s) removed
              because their numbers were not supported by the data.
            </p>
          )}
        </section>
      )}

      <SourcesPanel memo={memo} />

      <footer className="memo-footer">
        <p>
          Risk flags are computed by this agent from the data above, not a
          CoinGecko score.
        </p>
        <p>
          Due-diligence score: red flags −20, yellow −5, unknown −2 (full
          weights in the README).
        </p>
        <p>This memo is information, not financial advice.</p>
        <p>Data by CoinGecko API</p>
      </footer>
    </article>
  )
}
