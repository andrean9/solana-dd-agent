/**
 * LLM synthesis (SPEC §5.1–§5.2, Fase 6).
 *
 * One Gemini call per memo. The LLM ONLY writes the "Analisis Agen"
 * section (plus a short narrative summary) — every number in the memo
 * itself is rendered deterministically by code (api/_memo.ts), never by
 * the LLM.
 *
 * Grounding, enforced in code (not just in the prompt):
 *   1. The prompt carries ONLY pre-formatted facts (F1, F2, …) built
 *      from the deterministic memo — never raw API payloads, never an
 *      open-ended question.
 *   2. Post-LLM validation: every number in the LLM text is extracted,
 *      normalised (Indonesian formatting: '.' thousands, ',' decimal,
 *      "jt"/"miliar" suffixes) and checked against the numbers the
 *      facts license. A sentence with an unsupported number is removed
 *      and replaced with "[dihapus — tidak didukung data]".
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
 * answered on the live deploy (Fase 9), and it did not stop the flash
 * alias from timing out. No new dependency: the SDK (@google/genai,
 * named in SPEC §4.2) is the same REST call behind a large package;
 * the repo's minimal-dependency principle (see the @vercel/node
 * removal in Fase 3) applies here.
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
// Alias models, not pinned versions (Fase 9, 12 Des 2026): the pinned
// gemini-2.5-flash / gemini-2.5-flash-lite answered 404 for the key in
// the Vercel dashboard, while the *-latest aliases are the free-tier
// models verified live for this project. Lite is PRIMARY: the flash
// alias timed out at 15 s on the live deploy (memo 16.7 s — too close
// to the 30 s function limit), lite is the fast model. Env
// GEMINI_MODEL / GEMINI_FALLBACK_MODEL still override.
const DEFAULT_MODEL = 'gemini-flash-lite-latest'
const DEFAULT_FALLBACK_MODEL = 'gemini-flash-latest'
const LLM_TIMEOUT_MS = 12_000
// 4096, not 1200 (Fase 9): the *-latest aliases think before answering
// and thinking tokens count against the output budget — 1200 could
// truncate the JSON reply mid-object.
const MAX_OUTPUT_TOKENS = 4096

// ---------------------------------------------------------------------------
// Number handling (Indonesian formatting).
// ---------------------------------------------------------------------------

const DATE_PATTERN =
  /\b\d{1,2}\s+(Jan|Feb|Mar|Apr|Mei|Jun|Jul|Agu|Sep|Okt|Nov|Des)\s+\d{4}\b/gi
const YEAR_PATTERN = /\b(19|20)\d{2}\b/g
const NUMBER_TOKEN =
  /-?\d[\d.,]*\s*(jt|juta|miliar|milyar|ribu|rb|%)?/gi

/** Normalise one number token to a canonical float, or null. */
export function parseNumberToken(raw: string): number | null {
  let s = raw.trim().toLowerCase()
  let mult = 1
  if (s.endsWith('miliar') || s.endsWith('milyar')) {
    mult = 1e9
    s = s.replace(/miliar|milyar/, '').trim()
  } else if (s.endsWith('jt') || s.endsWith('juta')) {
    mult = 1e6
    s = s.replace(/jt|juta/, '').trim()
  } else if (s.endsWith('ribu') || s.endsWith('rb')) {
    mult = 1e3
    s = s.replace(/ribu|rb/, '').trim()
  }
  s = s.replace(/%$/, '').replace(/^\$/, '').trim()
  if (s === '') return null
  let n: number
  if (s.includes(',')) {
    // Decimal comma: '.' are thousands separators.
    n = Number.parseFloat(s.replace(/\./g, '').replace(',', '.'))
  } else if (s.includes('.')) {
    const groups = s.split('.')
    // All groups after the first exactly 3 digits → thousands separators.
    if (groups.slice(1).every((g) => g.length === 3)) {
      n = Number.parseFloat(groups.join(''))
    } else {
      n = Number.parseFloat(s)
    }
  } else {
    n = Number.parseFloat(s)
  }
  if (!Number.isFinite(n)) return null
  return n * mult
}

/**
 * All numbers a piece of text licenses. Dates and bare years are stripped
 * first — "11 Des 2026" is a date, not a number the LLM invented.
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
  return `${v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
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
  add('Harga token', f['F1-price']?.value ?? 'tidak tersedia', src('F1-price'))
  add('FDV', f['F2-fdv']?.value ?? 'tidak tersedia', src('F2-fdv'))
  add('GT Score', f['F3-gt-score']?.value ?? 'tidak tersedia', src('F3-gt-score'))
  add('Jumlah holder', f['F4-holders']?.value ?? 'tidak tersedia', src('F4-holders'))
  add('Top-10 holder', f['F5-top10']?.value ?? 'tidak tersedia', src('F5-top10'))
  add('Reserve pool teratas', f['F6-reserve']?.value ?? 'tidak tersedia', src('F6-reserve'))
  add('Volume 24 jam', f['F7-volume24h']?.value ?? 'tidak tersedia', src('F7-volume24h'))
  // Fase 11: the verdict score and the 24h move (F8/F9) license the
  // numbers the summary's verdict sentence uses — without them the
  // validator would strip that sentence from the template narrative.
  add('Skor due-diligence', f['F8-verdict']?.value ?? 'tidak tersedia', src('F8-verdict'))
  add('Pergerakan harga 24 jam', f['F9-move']?.value ?? 'tidak tersedia', src('F9-move'))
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
    'Jumlah bendera',
    `${reds.length} merah, ${yellows.length} kuning, ${greens.length} hijau, ${unknowns.length} tidak diketahui`,
    [],
  )
  for (const flag of memo.flags) {
    add(
      `Bendera: ${flag.name}`,
      `${flag.observed} (batas: ${flag.threshold}; status: ${flag.status})`,
      flag.sourceIds,
    )
  }
  // Sell Watch summary (counts + event percentages).
  if (memo.sellWatch) {
    const sw = memo.sellWatch
    add(
      'Sell Watch',
      sw.status === 'ok'
        ? `${sw.sellingWallets} dompet top-10 terdeteksi menjual; ${sw.events.filter((e) => e.size === 'besar').length} di antaranya besar; terkoordinasi: ${sw.coordinated ? 'ya' : 'tidak'}; total besar: ${sw.totalBig ? 'ya' : 'tidak'}`
        : `status: ${sw.status}${sw.reason ? ` — ${sw.reason}` : ''}`,
      sw.sourceIds,
    )
    for (const e of sw.events) {
      add(
        `Penjualan ${e.address.slice(0, 8)}…`,
        `berkurang ${pct2(e.decreasePctOfWallet)} dari saldo dompet${e.decreasePctOfReserve !== null ? `; ${pct2(e.decreasePctOfReserve)} dari pool reserve` : ''} (ukuran: ${e.size}; label: ${e.sellLabel})`,
        sw.sourceIds,
      )
    }
  }
  // Peers + chart windows (numbers the LLM may legitimately repeat).
  add(
    'Pembanding se-kategori',
    memo.peers.length > 0
      ? `${memo.peers.length} pembanding dalam kategori ${memo.peerCategory ?? 'tidak tersedia'}`
      : 'tidak tersedia',
    [],
  )
  add('Jendela waktu data', '24 jam, 7 hari, 30 hari; tabel holder top-10 dan top-40', [])
  // Deterministic ratios the Analisis Agen is explicitly asked to discuss
  // (SPEC §5.2 rule 7): computed here from the fact values, so the LLM
  // never has to do arithmetic and the validator can check the result.
  const fdvNum = memo.token.fdvUsd
  const reserveNum = extractNumbers(f['F6-reserve']?.value ?? '')[0] ?? null
  const volumeNum = extractNumbers(f['F7-volume24h']?.value ?? '')[0] ?? null
  if (fdvNum !== null && reserveNum !== null && fdvNum > 0) {
    add(
      'Rasio reserve terhadap FDV (reserve pool teratas dibagi FDV)',
      pct2((reserveNum / fdvNum) * 100),
      src('F6-reserve'),
    )
  }
  if (fdvNum !== null && volumeNum !== null && fdvNum > 0) {
    add(
      'Rasio volume 24 jam terhadap FDV (volume 24 jam dibagi FDV)',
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
  'Kamu adalah analis token Solana. Tulis HANYA dari fakta di bawah ini.',
  'Setiap angka WAJIB disalin persis dari daftar fakta (format yang sama) dan memakai kutipan [S#] dari daftar sumber.',
  'Bila suatu data "tidak tersedia", tulis "tidak tersedia" — JANGAN mengisi dengan perkiraan.',
  'Jangan memberi rekomendasi beli/jual. Jangan memakai kata "aman" sebagai vonis. Jangan menyebut angka yang tidak ada di daftar fakta. Jangan menyebut tanggal.',
  'Jawab HANYA dalam JSON: {"ringkasan": "...", "analisis_agen": "..."}.',
  'Ringkasan: maksimal 5 kalimat, merangkum token, harga, likuiditas, holder, dan bendera terpenting.',
  'Analisis Agen: 3-5 kalimat sintesis — hubungkan korelasi antar-metrik (mis. rasio reserve terhadap FDV; kontras konsentrasi top-10 dengan label holder); tiap klaim memakai kutipan [S#].',
  'Memo ini berisi informasi, bukan nasihat finansial.',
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
    'Fakta:',
    ...lines,
    'Tulis ringkasan dan Analisis Agen dari fakta di atas.',
  ].join('\n')
  return { system: SYSTEM_PROMPT, user }
}

// ---------------------------------------------------------------------------
// Post-LLM validation.
// ---------------------------------------------------------------------------

export const REMOVED_SENTENCE_MARKER = '[dihapus — tidak didukung data]'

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
    // citations ("[S1, S2]") use the same form the Fase 4 citation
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

/** Parse the LLM reply: tolerant JSON extraction of ringkasan + analisis_agen. */
export function parseAnalysisResponse(text: string): {
  ringkasan: string | null
  analisisAgen: string | null
} {
  const trimmed = text.trim()
  const start = trimmed.indexOf('{')
  const end = trimmed.lastIndexOf('}')
  if (start === -1 || end === -1 || end <= start) {
    return { ringkasan: null, analisisAgen: null }
  }
  try {
    const obj = JSON.parse(trimmed.slice(start, end + 1)) as Record<
      string,
      unknown
    >
    const ringkasan =
      typeof obj.ringkasan === 'string' ? obj.ringkasan.trim() : null
    const analisisAgen =
      typeof obj.analisis_agen === 'string' ? obj.analisis_agen.trim() : null
    return { ringkasan, analisisAgen }
  } catch {
    return { ringkasan: null, analisisAgen: null }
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
  const reserve = byLabel('Reserve pool teratas')
  const reserveRatio = byLabel('Rasio reserve terhadap FDV (reserve pool teratas dibagi FDV)')
  const volumeRatio = byLabel('Rasio volume 24 jam terhadap FDV (volume 24 jam dibagi FDV)')
  const top10 = byLabel('Top-10 holder')
  const holders = byLabel('Jumlah holder')
  const reds = memo.flags.filter((f) => f.status === 'red').length
  const yellows = memo.flags.filter((f) => f.status === 'yellow').length
  const cite = (fact?: Fact): string =>
    fact && fact.sourceIds.length > 0 ? ` [${fact.sourceIds.join(', ')}]` : ''
  const analysisParts: string[] = []
  if (reserve && reserveRatio) {
    analysisParts.push(
      `Likuiditas pool teratas sebesar ${reserve.value} setara dengan ${reserveRatio.value} dari FDV${cite(reserveRatio)} — pool tidak menyimpan cadangan yang besar relatif terhadap valuasi token.`,
    )
  }
  if (top10 && holders) {
    analysisParts.push(
      `Konsentrasi holder: top-10 memegang ${top10.value} dari total ${holders.value} holder${cite(top10)} — angka ini harus dibaca bersama label tiap holder, bukan dari persentasenya saja.`,
    )
  }
  if (volumeRatio) {
    analysisParts.push(
      `Volume 24 jam setara dengan ${volumeRatio.value} dari FDV${cite(volumeRatio)} — perputaran harian relatif terhadap valuasi.`,
    )
  }
  analysisParts.push(
    reds > 0 || yellows > 0
      ? `Ditemukan ${reds} bendera merah dan ${yellows} bendera kuning; tiap bendera dihitung dari data di atas, bukan dari CoinGecko.`
      : 'Tidak ditemukan bendera merah maupun kuning dari data di atas.',
  )
  if (memo.sellWatch?.status === 'ok' && memo.sellWatch.sellingWallets > 0) {
    analysisParts.push(
      `Sell Watch mendeteksi ${memo.sellWatch.sellingWallets} dompet top-10 menjual${cite(byLabel('Sell Watch'))} — tiap event dilabeli "indikasi penjualan" kecuali terkonfirmasi data trade.`,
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
      // flash-lite-latest, Fase 9). The message never contains the key.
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
        `Gemini ${model} menjawab ${res.status}${detail ? `: ${detail}` : ''}`,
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
      throw new LlmError(`Gemini ${model} mengembalikan teks kosong`)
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
      `Gemini ${model} gagal: ${err instanceof Error ? err.message : 'unknown'}`,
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
        // (live memo measured 16.7 s with a 15 s timeout, Fase 9).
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
      fallbackReason: 'GEMINI_API_KEY tidak terkonfigurasi di server.',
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
    if (parsed.ringkasan) {
      const v = validateAnalysisText(parsed.ringkasan, memo, allowed)
      removed += v.removed
      // All sentences removed → the field is unusable, keep the template.
      if (v.removed === 0 || v.kept.replaceAll(REMOVED_SENTENCE_MARKER, '').trim() !== '') {
        narrative = v.kept
        usedLlm = true
      }
    }
    if (parsed.analisisAgen) {
      const v = validateAnalysisText(parsed.analisisAgen, memo, allowed)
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
          'Semua kalimat LLM dihapus validasi angka — template dipakai.',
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
          : 'Panggilan LLM gagal (error tidak dikenal).',
    }
  }
}
