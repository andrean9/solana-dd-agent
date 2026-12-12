/**
 * LLM synthesis (SPEC §5.1–§5.2, Phase 6).
 *
 * One Gemini call per memo. The LLM ONLY writes the "Agent Analysis"
 * section (plus a short narrative summary) — every number in the memo
 * itself is rendered deterministically by code (api/_memo.ts), never by
 * the LLM.
 *
 * Grounding, enforced in code (not just in the prompt):
 *   1. The prompt carries ONLY pre-formatted facts (F1, F2, …) built
 *      from the deterministic memo — never raw API payloads, never an
 *      open-ended question.
 *   2. Post-LLM validation: every number in the LLM text is extracted,
 *      normalised (English formatting: ',' thousands, '.' decimal,
 *      "billion"/"M"/"K" suffixes) and checked against the numbers the
 *      facts license. A sentence with an unsupported number is removed
 *      and replaced with "[removed — not supported by data]".
 *   3. Citations [S#]/[D#] that do not resolve to a memo source are
 *      stripped before validation (so a citation id can never be
 *      mistaken for a number, and a fake citation never reaches the UI).
 *   4. Any failure (no key, timeout, bad JSON, all sentences removed)
 *      falls back to the deterministic template — the memo always
 *      issues, with an honest "template" label.
 *
 * Transport: plain `fetch` to the Gemini REST endpoint
 * (generativelanguage.googleapis.com), one attempt on the primary
 * model and one on the fallback model (HTTP errors only — a timeout
 * goes straight to template so the 30 s function budget holds). No
 * `thinkingConfig`: it is the prime suspect for the 400 the lite model
 * answered on the live deploy (Phase 9), and it did not stop the flash
 * alias from timing out. No new dependency: the SDK (@google/genai,
 * named in SPEC §4.2) is the same REST call behind a large package;
 * the repo's minimal-dependency principle (see the @vercel/node
 * removal in Phase 3) applies here.
 */
import type { MemoDocument, MemoAnalysis } from './_memo.ts'

export interface Fact {
  id: string
  label: string
  /** Pre-formatted value, exactly as shown to the LLM. */
  value: string
  /** Canonical numbers this fact licenses (for post-LLM validation). */
  numbers: number[]
  sourceIds: string[]
}

export interface LlmResponse {
  text: string
  model: string
}

export interface LlmClient {
  generate(prompt: { system: string; user: string }): Promise<LlmResponse>
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models'
// Alias models, not pinned versions (Phase 9, 12 Dec 2026): the pinned
// gemini-2.5-flash / gemini-2.5-flash-lite answered 404 for the key in
// the Vercel dashboard, while the *-latest aliases are the free-tier
// models verified live for this project. Lite is PRIMARY: the flash
// alias timed out at 15 s on the live deploy (memo 16.7 s — too close
// to the 30 s function limit), lite is the fast model. Env
// GEMINI_MODEL / GEMINI_FALLBACK_MODEL still override.
const DEFAULT_MODEL = 'gemini-flash-lite-latest'
const DEFAULT_FALLBACK_MODEL = 'gemini-flash-latest'
const LLM_TIMEOUT_MS = 12_000
// 4096, not 1200 (Phase 9): the *-latest aliases think before answering
// and thinking tokens count against the output budget — 1200 could
// truncate the JSON reply mid-object.
const MAX_OUTPUT_TOKENS = 4096

// ---------------------------------------------------------------------------
// Number handling (English formatting: ',' thousands, '.' decimal).
// ---------------------------------------------------------------------------

const DATE_PATTERN =
  /\b(?:\d{1,2}\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{4}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2},?\s+\d{4})\b/gi
// A bare year is stripped, but never the fractional part of a decimal
// price: "0.1962" / "1.2026" are numbers, not the years 1962 / 2026
// (English '.' decimals make this collision possible).
const YEAR_PATTERN = /(?<![\d.,])\b(19|20)\d{2}\b/g
// Suffixes the facts produce ("$1.35 billion", "$1.4M", "64.71%") plus the
// plain-English equivalents an LLM may write ("1.4 million", "$1.35B").
// Single-letter M/K/B must be uppercase AND directly attached to the
// number (no space), so e.g. "10 mint" never reads as 10 million; the
// word suffixes may follow a space ("1.35 billion").
const NUMBER_TOKEN =
  /-?\d[\d.,]*(?:\s*(?:[Bb]illion|[Mm]illion|[Tt]housand|%)|(?:M|K|B)(?![A-Za-z]))?/g

/** Normalise one number token to a canonical float, or null. */
export function parseNumberToken(raw: string): number | null {
  let s = raw.trim()
  let mult = 1
  if (/billion$/i.test(s)) {
    mult = 1e9
    s = s.replace(/billion$/i, '').trim()
  } else if (/million$/i.test(s)) {
    mult = 1e6
    s = s.replace(/million$/i, '').trim()
  } else if (/thousand$/i.test(s)) {
    mult = 1e3
    s = s.replace(/thousand$/i, '').trim()
  } else if (s.endsWith('B')) {
    mult = 1e9
    s = s.slice(0, -1).trim()
  } else if (s.endsWith('M')) {
    mult = 1e6
    s = s.slice(0, -1).trim()
  } else if (s.endsWith('K')) {
    mult = 1e3
    s = s.slice(0, -1).trim()
  }
  s = s.replace(/%$/, '').replace(/^\$/, '').trim()
  if (s === '') return null
  // English formatting: ',' are thousands separators, '.' is the decimal
  // point ("824,498", "0.1962", "64.71"). Plain integers pass through.
  const n = Number.parseFloat(s.replace(/,/g, ''))
  if (!Number.isFinite(n)) return null
  return n * mult
}

/**
 * All numbers a piece of text licenses. Dates and bare years are stripped
 * first — "11 Dec 2026" is a date, not a number the LLM invented.
 */
export function extractNumbers(text: string): number[] {
  const clean = text
    .replace(DATE_PATTERN, ' ')
    .replace(YEAR_PATTERN, ' ')
  const out: number[] = []
  for (const m of clean.matchAll(NUMBER_TOKEN)) {
    const v = parseNumberToken(m[0])
    if (v !== null) out.push(v)
  }
  return out
}

/** Relative-tolerance match (1%): absorbs LLM rounding, rejects fabrication. */
function numberAllowed(n: number, allowed: number[]): boolean {
  return allowed.some((a) => Math.abs(n - a) <= Math.max(0.01, Math.abs(a) * 0.01))
}

// ---------------------------------------------------------------------------
// Facts: the only numbers the LLM may use.
// ---------------------------------------------------------------------------

function pct2(v: number): string {
  return `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}

/**
 * Build the fact list (F1, F2, …) from the deterministic memo. Every fact
 * carries the numbers it licenses, so the validator can check the LLM
 * text without re-parsing the memo.
 */
export function buildFacts(memo: MemoDocument): Fact[] {
  const facts: Fact[] = []
  const add = (label: string, value: string, sourceIds: string[]) => {
    facts.push({
      id: `F${facts.length + 1}`,
      label,
      value,
      numbers: extractNumbers(value),
      sourceIds,
    })
  }
  const f = memo.facts
  const src = (key: string): string[] => f[key]?.sourceIds ?? []
  add('Token price', f['F1-price']?.value ?? 'unavailable', src('F1-price'))
  add('FDV', f['F2-fdv']?.value ?? 'unavailable', src('F2-fdv'))
  add('GT Score', f['F3-gt-score']?.value ?? 'unavailable', src('F3-gt-score'))
  add('Holder count', f['F4-holders']?.value ?? 'unavailable', src('F4-holders'))
  add('Top-10 holders', f['F5-top10']?.value ?? 'unavailable', src('F5-top10'))
  add('Top pool reserve', f['F6-reserve']?.value ?? 'unavailable', src('F6-reserve'))
  add('24h volume', f['F7-volume24h']?.value ?? 'unavailable', src('F7-volume24h'))
  // Phase 11: the verdict score and the 24h move (F8/F9) license the
  // numbers the summary's verdict sentence uses — without them the
  // validator would strip that sentence from the template narrative.
  add('Due-diligence score', f['F8-verdict']?.value ?? 'unavailable', src('F8-verdict'))
  add('24h price move', f['F9-move']?.value ?? 'unavailable', src('F9-move'))
  // Derived entries (agent-computed, with their own D-ids in the memo).
  for (const d of memo.derived) {
    add(d.label, d.value, d.sourceIds)
  }
  // Flags: observed value + threshold (both license their numbers).
  const reds = memo.flags.filter((x) => x.status === 'red')
  const yellows = memo.flags.filter((x) => x.status === 'yellow')
  const unknowns = memo.flags.filter((x) => x.status === 'unknown')
  const greens = memo.flags.filter((x) => x.status === 'green')
  add(
    'Flag counts',
    `${reds.length} red, ${yellows.length} yellow, ${greens.length} green, ${unknowns.length} unknown`,
    [],
  )
  for (const flag of memo.flags) {
    add(
      `Flag: ${flag.name}`,
      `${flag.observed} (threshold: ${flag.threshold}; status: ${flag.status})`,
      flag.sourceIds,
    )
  }
  // Sell Watch summary (counts + event percentages).
  if (memo.sellWatch) {
    const sw = memo.sellWatch
    add(
      'Sell Watch',
      sw.status === 'ok'
        ? `${sw.sellingWallets} top-10 wallets detected selling; ${sw.events.filter((e) => e.size === 'large').length} of them large; coordinated: ${sw.coordinated ? 'yes' : 'no'}; total large: ${sw.totalBig ? 'yes' : 'no'}`
        : `status: ${sw.status}${sw.reason ? ` — ${sw.reason}` : ''}`,
      sw.sourceIds,
    )
    for (const e of sw.events) {
      add(
        `Selling ${e.address.slice(0, 8)}…`,
        `down ${pct2(e.decreasePctOfWallet)} of wallet balance${e.decreasePctOfReserve !== null ? `; ${pct2(e.decreasePctOfReserve)} of pool reserve` : ''} (size: ${e.size === 'large' ? 'large' : 'small'}; label: ${e.sellLabel})`,
        sw.sourceIds,
      )
    }
  }
  // Peers + chart windows (numbers the LLM may legitimately repeat).
  add(
    'Category peers',
    memo.peers.length > 0
      ? `${memo.peers.length} peers in the ${memo.peerCategory ?? 'unavailable'} category`
      : 'unavailable',
    [],
  )
  add('Data time windows', '24 hours, 7 days, 30 days; top-10 and top-40 holder tables', [])
  // Deterministic ratios the Agent Analysis is explicitly asked to discuss
  // (SPEC §5.2 rule 7): computed here from the fact values, so the LLM
  // never has to do arithmetic and the validator can check the result.
  const fdvNum = memo.token.fdvUsd
  const reserveNum = extractNumbers(f['F6-reserve']?.value ?? '')[0] ?? null
  const volumeNum = extractNumbers(f['F7-volume24h']?.value ?? '')[0] ?? null
  if (fdvNum !== null && reserveNum !== null && fdvNum > 0) {
    add(
      'Reserve-to-FDV ratio (top pool reserve divided by FDV)',
      pct2((reserveNum / fdvNum) * 100),
      src('F6-reserve'),
    )
  }
  if (fdvNum !== null && volumeNum !== null && fdvNum > 0) {
    add(
      '24h volume-to-FDV ratio (24h volume divided by FDV)',
      pct2((volumeNum / fdvNum) * 100),
      src('F7-volume24h'),
    )
  }
  return facts
}

/** Every number any fact licenses, plus small integers from fact labels. */
export function allowedNumbers(facts: Fact[]): number[] {
  const out = new Set<number>()
  for (const fact of facts) {
    for (const n of fact.numbers) out.add(n)
    for (const n of extractNumbers(fact.label)) out.add(n)
  }
  return [...out]
}

// ---------------------------------------------------------------------------
// Prompt.
// ---------------------------------------------------------------------------

const SYSTEM_PROMPT = [
  'You are a Solana token analyst. Write ONLY from the facts below, in English.',
  'Every number MUST be copied exactly from the fact list (same format) and carry a citation [S#] from the source list.',
  'When a data point is "unavailable", write "unavailable" — do NOT fill it in with an estimate.',
  'Do not give buy/sell recommendations. Do not use the word "safe" as a verdict. Do not mention any number that is not in the fact list. Do not mention dates.',
  'Answer ONLY in JSON: {"summary": "...", "agent_analysis": "..."} — both values written in English.',
  'summary: at most 5 sentences, summarising the token, price, liquidity, holders, and the most important flags.',
  'agent_analysis (Agent Analysis): 3-5 sentences of synthesis — connect correlations between metrics (e.g. the reserve-to-FDV ratio; contrast top-10 concentration with holder labels); every claim carries a citation [S#].',
  'This memo is information, not financial advice.',
].join(' ')

export function buildAnalysisPrompt(
  memo: MemoDocument,
  facts: Fact[],
): { system: string; user: string } {
  const lines = facts.map(
    (fact) =>
      `${fact.id}. ${fact.label}: ${fact.value}${fact.sourceIds.length > 0 ? ` [${fact.sourceIds.join(', ')}]` : ''}`,
  )
  const user = [
    `Token: ${memo.token.name ?? memo.token.ticker ?? memo.token.mint} (${memo.token.ticker ?? '—'})`,
    `Mint: ${memo.token.mint}`,
    'Facts:',
    ...lines,
    'Write the summary and the Agent Analysis from the facts above, in English.',
  ].join('\n')
  return { system: SYSTEM_PROMPT, user }
}

// ---------------------------------------------------------------------------
// Post-LLM validation.
// ---------------------------------------------------------------------------

export const REMOVED_SENTENCE_MARKER = '[removed — not supported by data]'

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
}

/**
 * Strip citation tokens that do not resolve to a memo source or derived
 * entry. Runs before number extraction so "[S12]" can never be read as
 * the number 12.
 */
function stripBadCitations(text: string, memo: MemoDocument): string {
  const good = new Set([
    ...memo.sources.map((s) => s.id),
    ...memo.derived.map((d) => d.id),
  ])
  return text.replace(/\[([SD]\d+)\]/g, (m, id: string) =>
    good.has(id) ? m : '',
  )
}

/**
 * Validate one LLM field sentence by sentence. Returns the kept text
 * (invalid sentences replaced by the marker) and how many were removed.
 */
export function validateAnalysisText(
  text: string,
  memo: MemoDocument,
  allowed: number[],
): { kept: string; removed: number } {
  const cleaned = stripBadCitations(text, memo)
  const kept: string[] = []
  let removed = 0
  for (const sentence of splitSentences(cleaned)) {
    // Probe without ANY citation token: a valid "[S12]" must never be
    // read as the number 12. The kept sentence still carries its
    // (valid) citations — only the probe is stripped. Combined
    // citations ("[S1, S2]") use the same form the Phase 4 citation
    // check accepts, so the probe strips those too.
    const probe = sentence.replace(
      /\[[SD]\d+(?:\s*,\s*[SD]?\d+)*\]/g,
      ' ',
    )
    const nums = extractNumbers(probe)
    if (nums.every((n) => numberAllowed(n, allowed))) {
      kept.push(sentence)
    } else {
      removed += 1
      kept.push(REMOVED_SENTENCE_MARKER)
    }
  }
  return { kept: kept.join(' '), removed }
}

/** Parse the LLM reply: tolerant JSON extraction of summary + agent_analysis. */
export function parseAnalysisResponse(text: string): {
  summary: string | null
  agentAnalysis: string | null
} {
  const trimmed = text.trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) {
    return { summary: null, agentAnalysis: null }
  }
  try {
    const obj = JSON.parse(trimmed.slice(start, end + 1)) as Record<
      string,
      unknown
    >
    const summary =
      typeof obj.summary === 'string' ? obj.summary.trim() : null
    const agentAnalysis =
      typeof obj.agent_analysis === 'string' ? obj.agent_analysis.trim() : null
    return { summary, agentAnalysis }
  } catch {
    return { summary: null, agentAnalysis: null }
  }
}

// ---------------------------------------------------------------------------
// Template fallback (SPEC §5.2 rule 4) — always available, no LLM needed.
// ---------------------------------------------------------------------------

export function renderTemplateAnalysis(
  memo: MemoDocument,
  facts: Fact[],
): { narrative: string; agentAnalysis: string } {
  const byLabel = (label: string): Fact | undefined =>
    facts.find((f) => f.label === label)
  const reserve = byLabel('Top pool reserve')
  const reserveRatio = byLabel('Reserve-to-FDV ratio (top pool reserve divided by FDV)')
  const volumeRatio = byLabel('24h volume-to-FDV ratio (24h volume divided by FDV)')
  const top10 = byLabel('Top-10 holders')
  const holders = byLabel('Holder count')
  const reds = memo.flags.filter((f) => f.status === 'red').length
  const yellows = memo.flags.filter((f) => f.status === 'yellow').length
  const cite = (fact?: Fact): string =>
    fact && fact.sourceIds.length > 0 ? ` [${fact.sourceIds.join(', ')}]` : ''
  const analysisParts: string[] = []
  if (reserve && reserveRatio) {
    analysisParts.push(
      `Top pool liquidity of ${reserve.value} equals ${reserveRatio.value} of FDV${cite(reserveRatio)} — the pool does not hold a large reserve relative to the token's valuation.`,
    )
  }
  if (top10 && holders) {
    analysisParts.push(
      `Holder concentration: the top 10 hold ${top10.value} out of ${holders.value} holders in total${cite(top10)} — this figure must be read together with each holder's label, not from the percentage alone.`,
    )
  }
  if (volumeRatio) {
    analysisParts.push(
      `24h volume equals ${volumeRatio.value} of FDV${cite(volumeRatio)} — daily turnover relative to valuation.`,
    )
  }
  analysisParts.push(
    reds > 0 || yellows > 0
      ? `Found ${reds} red flag${reds === 1 ? '' : 's'} and ${yellows} yellow flag${yellows === 1 ? '' : 's'}; each flag is computed from the data above, not from CoinGecko.`
      : 'No red or yellow flags were found in the data above.',
  )
  if (memo.sellWatch?.status === 'ok' && memo.sellWatch.sellingWallets > 0) {
    analysisParts.push(
      `Sell Watch detected ${memo.sellWatch.sellingWallets} top-10 wallet${memo.sellWatch.sellingWallets === 1 ? '' : 's'} selling${cite(byLabel('Sell Watch'))} — each event is labelled "indication of selling" unless confirmed by trade data.`,
    )
  }
  return {
    narrative: memo.summary,
    agentAnalysis: analysisParts.join(' '),
  }
}

// ---------------------------------------------------------------------------
// Gemini REST client (plain fetch — see header note).
// ---------------------------------------------------------------------------

export class LlmError extends Error {
  readonly kind: 'timeout' | 'http' | 'other'
  constructor(message: string, kind: 'timeout' | 'http' | 'other' = 'other') {
    super(message)
    this.name = 'LlmError'
    this.kind = kind
  }
}

async function callGeminiModel(
  apiKey: string,
  model: string,
  prompt: { system: string; user: string },
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LLM_TIMEOUT_MS)
  try {
    const res = await fetch(
      `${GEMINI_BASE}/${model}:generateContent`,
      {
        method: 'POST',
        headers: {
          'x-goog-api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          system_instruction: { parts: [{ text: prompt.system }] },
          contents: [{ role: 'user', parts: [{ text: prompt.user }] }],
          generationConfig: {
            responseMimeType: 'application/json',
            temperature: 0.2,
            maxOutputTokens: MAX_OUTPUT_TOKENS,
          },
        }),
        signal: controller.signal,
      },
    )
    if (!res.ok) {
      // Include Google's own error message (truncated) — a bare status
      // code was not diagnosable on the live deploy (400 on
      // flash-lite-latest, Phase 9). The message never contains the key.
      let detail = ''
      try {
        const errBody = (await res.json()) as {
          error?: { message?: string; status?: string }
        }
        detail = (errBody.error?.message ?? '').slice(0, 160)
      } catch {
        // Non-JSON error body — status alone will have to do.
      }
      throw new LlmError(
        `Gemini ${model} answered ${res.status}${detail ? `: ${detail}` : ''}`,
        'http',
      )
    }
    const body = (await res.json()) as {
      candidates?: Array<{
        content?: { parts?: Array<{ text?: string }> }
        finishReason?: string
      }>
    }
    const text = body.candidates?.[0]?.content?.parts?.[0]?.text
    if (typeof text !== 'string' || text.trim() === '') {
      throw new LlmError(`Gemini ${model} returned empty text`)
    }
    return text
  } catch (err) {
    if (err instanceof LlmError) throw err
    if (err instanceof Error && err.name === 'AbortError') {
      throw new LlmError(
        `Gemini ${model} timeout ${LLM_TIMEOUT_MS} ms`,
        'timeout',
      )
    }
    throw new LlmError(
      `Gemini ${model} failed: ${err instanceof Error ? err.message : 'unknown'}`,
    )
  } finally {
    clearTimeout(timer)
  }
}

export function createGeminiClient(
  apiKey: string,
  model: string = DEFAULT_MODEL,
  fallbackModel: string = DEFAULT_FALLBACK_MODEL,
): LlmClient {
  return {
    async generate(prompt) {
      let primaryError: unknown
      try {
        const text = await callGeminiModel(apiKey, model, prompt)
        return { text, model }
      } catch (err) {
        primaryError = err
        // No fallback after a timeout: it already burned the LLM time
        // budget, and a second call risks the 30 s function limit
        // (live memo measured 16.7 s with a 15 s timeout, Phase 9).
        // The template issues instead, with the reason recorded.
        if (err instanceof LlmError && err.kind === 'timeout') throw err
      }
      // One fallback attempt (SPEC §5.1): Flash-Lite on primary failure.
      // If the fallback also fails, BOTH errors are reported — the
      // primary failure used to be swallowed, which hid a 404 model
      // problem behind the fallback's error on the live deploy.
      try {
        const text = await callGeminiModel(apiKey, fallbackModel, prompt)
        return { text, model: fallbackModel }
      } catch (fallbackError) {
        const primary =
          primaryError instanceof Error ? primaryError.message : 'unknown'
        const fallback =
          fallbackError instanceof Error ? fallbackError.message : 'unknown'
        throw new LlmError(`${primary}; fallback: ${fallback}`)
      }
    },
  }
}

/** Client from env, or null when no key is configured (template mode). */
export function createGeminiClientFromEnv(): LlmClient | null {
  const key = process.env.GEMINI_API_KEY
  if (!key) return null
  return createGeminiClient(
    key,
    process.env.GEMINI_MODEL ?? DEFAULT_MODEL,
    process.env.GEMINI_FALLBACK_MODEL ?? DEFAULT_FALLBACK_MODEL,
  )
}

// ---------------------------------------------------------------------------
// Orchestration: one LLM call per memo, template fallback on any failure.
// Never throws — the memo must always issue.
// ---------------------------------------------------------------------------

export async function synthesizeAnalysis(
  memo: MemoDocument,
  client?: LlmClient | null,
): Promise<MemoAnalysis> {
  const facts = buildFacts(memo)
  const template = renderTemplateAnalysis(memo, facts)
  const resolvedClient = client === undefined ? createGeminiClientFromEnv() : client
  if (resolvedClient === null) {
    return {
      narrative: template.narrative,
      agentAnalysis: template.agentAnalysis,
      source: 'template',
      model: null,
      removedSentences: 0,
      fallbackReason: 'GEMINI_API_KEY is not configured on the server.',
    }
  }
  try {
    const prompt = buildAnalysisPrompt(memo, facts)
    const { text, model } = await resolvedClient.generate(prompt)
    const parsed = parseAnalysisResponse(text)
    const allowed = allowedNumbers(facts)
    let removed = 0
    let narrative = template.narrative
    let agentAnalysis = template.agentAnalysis
    let usedLlm = false
    if (parsed.summary) {
      const v = validateAnalysisText(parsed.summary, memo, allowed)
      removed += v.removed
      // All sentences removed → the field is unusable, keep the template.
      if (v.removed === 0 || v.kept.replaceAll(REMOVED_SENTENCE_MARKER, '').trim() !== '') {
        narrative = v.kept
        usedLlm = true
      }
    }
    if (parsed.agentAnalysis) {
      const v = validateAnalysisText(parsed.agentAnalysis, memo, allowed)
      removed += v.removed
      if (v.removed === 0 || v.kept.replaceAll(REMOVED_SENTENCE_MARKER, '').trim() !== '') {
        agentAnalysis = v.kept
        usedLlm = true
      }
    }
    if (!usedLlm) {
      return {
        narrative: template.narrative,
        agentAnalysis: template.agentAnalysis,
        source: 'template',
        model,
        removedSentences: removed,
        fallbackReason:
          'All LLM sentences were removed by number validation — template used.',
      }
    }
    return {
      narrative,
      agentAnalysis,
      source: 'llm',
      model,
      removedSentences: removed,
      fallbackReason: null,
    }
  } catch (err) {
    return {
      narrative: template.narrative,
      agentAnalysis: template.agentAnalysis,
      source: 'template',
      model: null,
      removedSentences: 0,
      // LlmError messages carry model + HTTP status/timeout only, never
      // the key. Anything else stays generic.
      fallbackReason:
        err instanceof LlmError
          ? err.message.slice(0, 200)
          : 'LLM call failed (unknown error).',
    }
  }
}
