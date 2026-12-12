/**
 * Citations ([S#] / [D#]) rendered as clickable chips (SPEC §1.3.1, Phase 5).
 *
 * The memo carries citations as plain text ("... 64.71% [S1]"), so the UI
 * parses `[S1]`, `[S1, S2]` and `[D1]` tokens out of any text and renders
 * one chip per id. Clicking a chip scrolls the Sources panel to that
 * entry and highlights it for a moment.
 */
import type { ReactNode } from 'react'
import { highlightSource } from './scroll.ts'

const CITE_RE = /\[([SD]\d+(?:\s*,\s*[SD]\d+)*)\]/g

/** Render text with [S#]/[D#] citations as clickable chips. */
export function CitedText({ text }: { text: string }): ReactNode {
  const parts: ReactNode[] = []
  let last = 0
  let key = 0
  for (const m of text.matchAll(CITE_RE)) {
    const idx = m.index ?? 0
    if (idx > last) parts.push(text.slice(last, idx))
    const ids = m[1].split(/[\s,]+/).filter(Boolean)
    for (const id of ids) {
      parts.push(
        <button
          key={key++}
          type="button"
          className="cite"
          onClick={() => highlightSource(id)}
          title={`View source ${id}`}
        >
          [{id}]
        </button>,
      )
    }
    last = idx + m[0].length
  }
  if (last < text.length) parts.push(text.slice(last))
  return <>{parts}</>
}

/**
 * Render one body line of a memo section. Lines starting with "- " become
 * list items; other lines become paragraphs. Citations become chips.
 */
export function BodyLine({ line }: { line: string }): ReactNode {
  if (line.startsWith('- ')) {
    return (
      <li>
        <CitedText text={line.slice(2)} />
      </li>
    )
  }
  return (
    <p>
      <CitedText text={line} />
    </p>
  )
}
