/**
 * Phase 6 verification: LLM synthesis (SPEC §5.1–§5.2).
 *
 * Usage:
 *   npm run test:phase6            # fixture mode (deterministic, offline)
 *   npm run test:phase6 -- --live  # + live mode (1 Gemini call, free tier)
 *
 * What is verified:
 *   [1] Number parsing — English formatting (',' thousands, '.'
 *       decimal, "M"/"billion" suffixes) normalises to canonical floats;
 *       dates are stripped, never read as numbers.
 *   [2] Facts — buildFacts covers price, FDV, GT Score, holders,
 *       top-10, reserve, volume, derived entries, flags, Sell Watch,
 *       counts, and the deterministic ratios (reserve/FDV, volume/FDV).
 *   [3] Valid LLM text — a stub returning JSON with numbers copied from
 *       the facts is accepted (source 'llm', removed 0) and its
 *       citations resolve to real memo sources.
 *   [4] Fabricated numbers — a stub returning sentences with numbers
 *       outside the facts has those sentences removed and replaced by
 *       the marker; valid sentences survive.
 *   [5] Throwing LLM — template fallback, memo still issues.
 *   [6] Garbage (non-JSON) LLM reply — template fallback.
 *   [7] All-fabricated LLM reply — both fields fall back to template.
 *   [8] Template text validates clean — no sentence removed.
 *   [9] One call per memo — handleDd calls generate() exactly once.
 *   [10] Live mode — ONE real Gemini call via the gemini-api helper
 *       (free tier, model gemini-flash-latest — the helper's Flash
 *       alias; the app defaults to gemini-2.5-flash, same family);
 *       the reply is parsed and validated by the app's own code and
 *       the final analysis is non-empty with no unvalidated numbers.
 *
 * Exit code 0 = all checks pass; 1 = any check fails.
 */
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import {
  DemoAdapter,
  GeckoTerminalAdapter,
  ProAdapter,
  type Fetcher,
  type SourceSet,
} from '../api/_coingecko.ts'
import { type MemoDocument } from '../api/_memo.ts'
import { handleDd, clearDdCache } from '../api/dd.ts'
import {
  allowedNumbers,
  buildAnalysisPrompt,
  buildFacts,
  createGeminiClient,
  extractNumbers,
  parseAnalysisResponse,
  parseNumberToken,
  renderTemplateAnalysis,
  synthesizeAnalysis,
  validateAnalysisText,
  REMOVED_SENTENCE_MARKER,
  type Fact,
  type LlmClient,
  type LlmResponse,
} from '../api/_llm.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))
const LIVE = process.argv.includes('--live')
const MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'

let passed = 0
let failed = 0
const failures: string[] = []

function check(name: string, cond: boolean, detail?: string) {
  if (cond) {
    passed += 1
    console.log(`  PASS ${name}`)
  } else {
    failed += 1
    failures.push(name)
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function approx(a: number | null, b: number, tol = 0.01): boolean {
  return a !== null && Math.abs(a - b) <= Math.max(0.01, Math.abs(b) * tol)
}

// ---------------------------------------------------------------------------
// Stub fetcher (same URL -> fixture map as scripts/test-phase3/4.ts).
// ---------------------------------------------------------------------------
const FIXTURES = join(__dirname, '..', 'api', 'fixtures')

function fixture(rel: string): unknown {
  return JSON.parse(readFileSync(join(FIXTURES, rel), 'utf-8')) as unknown
}

const PRO = 'https://pro-api.coingecko.com/api/v3'
const DEMO = 'https://api.coingecko.com/api/v3'
const GT = 'https://api.geckoterminal.com/api/v2'

function stubFetcher(): Fetcher {
  return async (url: string): Promise<unknown> => {
    if (url.startsWith(PRO)) {
      if (url.includes('/key')) return fixture('pro/key.json')
      if (url.includes('/onchain/search/pools')) return fixture('pro/search-pools-jup.json')
      if (url.includes('/search?')) return fixture('pro/search-jup.json')
      if (url.includes(`/tokens/${MINT}/info`)) return fixture('pro/token-info-jup.json')
      if (url.includes('token_price')) return fixture('pro/token-price-jup.json')
      if (url.includes(`/tokens/${MINT}/pools`)) return fixture('pro/pools-jup.json')
      if (url.includes('/ohlcv/day')) return fixture('pro/ohlcv-jup.json')
      if (url.includes('top_holders')) return fixture('pro/top-holders-jup.json')
      if (url.includes('holders_chart')) return fixture('pro/holders-chart-jup.json')
      if (url.includes('/market_chart')) return fixture('pro/market-chart-jup.json')
      if (url.includes('/coins/jupiter-exchange-solana'))
        return fixture('pro/coin-jupiter-exchange-solana.json')
      if (url.includes('/coins/jupiter')) return fixture('pro/coin-jupiter.json')
      if (url.includes('categories/list')) return fixture('pro/categories.json')
      if (url.includes('/coins/markets')) return fixture('pro/markets-solana-ecosystem.json')
      if (url.includes('/wallets/')) return fixture('pro/wallet-balances-empty.json')
      if (url.includes('/trades')) return fixture('pro/trades-jup.json')
      if (url.includes(`/tokens/${MINT}?`)) return fixture('pro/token-jup.json')
    }
    if (url.startsWith(GT)) {
      if (url.includes(`/tokens/${MINT}/info`)) return fixture('geckoterminal/token-info-jup.json')
      if (url.includes(`/tokens/${MINT}/pools`)) return fixture('geckoterminal/pools-jup.json')
      if (url.includes('/ohlcv/day')) return fixture('geckoterminal/ohlcv-jup.json')
      if (url.includes(`/tokens/${MINT}`)) return fixture('geckoterminal/token-jup.json')
    }
    if (url.startsWith(DEMO)) {
      if (url.includes('/search?')) return fixture('pro/search-jup.json')
      if (url.includes('/market_chart')) return fixture('pro/market-chart-jup.json')
      if (url.includes('categories/list')) return fixture('pro/categories.json')
      if (url.includes('/coins/markets')) return fixture('pro/markets-solana-ecosystem.json')
      if (url.includes('/coins/')) return fixture('pro/coin-jupiter.json')
    }
    throw new Error(`stub fetcher: no fixture for ${url}`)
  }
}

function fixtureSources(): SourceSet {
  const stub = stubFetcher()
  return {
    pro: new ProAdapter('test-key', stub),
    demo: new DemoAdapter(stub),
    geckoterminal: new GeckoTerminalAdapter(stub),
    hasProKey: true,
  }
}

/** Stub LLM client returning a fixed reply; counts generate() calls. */
function stubClient(reply: string, model = 'stub-flash'): {
  client: LlmClient
  calls: () => number
} {
  let n = 0
  return {
    client: {
      async generate(): Promise<LlmResponse> {
        n += 1
        return { text: reply, model }
      },
    },
    calls: () => n,
  }
}

function throwingClient(): LlmClient {
  return {
    async generate(): Promise<never> {
      throw new Error('stub LLM down')
    },
  }
}

/** All [S#]/[D#] citations in a text, as ids. */
function citationsOf(text: string): string[] {
  const out: string[] = []
  for (const m of text.matchAll(/\[([SD]\d+)\]/g)) out.push(m[1])
  return out
}

async function fixtureMemo(): Promise<MemoDocument> {
  clearDdCache()
  const dd = await handleDd({ query: MINT }, fixtureSources(), null, null)
  if (!dd.ok) throw new Error(`fixture handleDd failed: ${dd.reason}`)
  return dd.memo
}

async function main() {
  const memo = await fixtureMemo()
  const facts = buildFacts(memo)

  // --- [1] Number parsing ----------------------------------------------------
  console.log('\n[1] Number parsing (English formatting)')
  check('824,532 parses to 824532', parseNumberToken('824,532') === 824532)
  check('0.18763 parses to 0.18763', approx(parseNumberToken('0.18763'), 0.18763))
  check('64.71% parses to 64.71', approx(parseNumberToken('64.71%'), 64.71))
  check('$3.1M parses to 3100000', parseNumberToken('$3.1M') === 3100000)
  check(
    '$1.3 billion parses to 1300000000',
    parseNumberToken('$1.3 billion') === 1300000000,
  )
  check('1,324,864 parses to 1324864', parseNumberToken('1,324,864') === 1324864)
  check('0.0% parses to 0', parseNumberToken('0.0%') === 0)
  check(
    'dates are stripped, not read as numbers',
    JSON.stringify(extractNumbers('Pool created 11 Dec 2026 and Dec 11, 2026, price $0.19')) ===
      JSON.stringify([0.19]),
  )

  // --- [2] Facts ---------------------------------------------------------------
  console.log('\n[2] Facts from the fixture memo')
  const byLabel = (label: string): Fact | undefined =>
    facts.find((f) => f.label === label)
  check('facts have sequential F1..Fn ids', facts.every((f, i) => f.id === `F${i + 1}`))
  const priceFact = byLabel('Token price')
  check(
    'price fact licenses the fixture price',
    priceFact !== undefined && approx(priceFact.numbers[0], 0.1888284554),
    `got=${priceFact?.numbers.join(',')}`,
  )
  const top10Fact = byLabel('Top-10 holders')
  check(
    'top-10 fact licenses 64.71',
    top10Fact !== undefined && approx(top10Fact.numbers[0], 64.71),
    `got=${top10Fact?.numbers.join(',')}`,
  )
  const reserveRatio = byLabel('Reserve-to-FDV ratio (top pool reserve divided by FDV)')
  // Expected ratio recomputed from the memo's own numbers (reserve
  // parsed from its formatted fact value, FDV from the structured
  // token field) — the check proves the computation, not a hard-coded
  // fixture value.
  const reserveNum = extractNumbers(memo.facts['F6-reserve']?.value ?? '')[0] ?? null
  const expectedRatio =
    reserveNum !== null && memo.token.fdvUsd !== null
      ? (reserveNum / memo.token.fdvUsd) * 100
      : null
  check(
    'reserve/FDV ratio fact exists with the computed value',
    reserveRatio !== undefined &&
      expectedRatio !== null &&
      approx(reserveRatio.numbers[0], expectedRatio),
    `got=${reserveRatio?.numbers.join(',')}, expected=${expectedRatio}`,
  )
  const volumeRatio = byLabel('24h volume-to-FDV ratio (24h volume divided by FDV)')
  check(
    'volume/FDV ratio fact exists',
    volumeRatio !== undefined && approx(volumeRatio.numbers[0], 0.18),
    `got=${volumeRatio?.numbers.join(',')}`,
  )
  check(
    'flag facts exist (one per flag)',
    memo.flags.every((flag) =>
      facts.some((f) => f.label === `Flag: ${flag.name}`),
    ),
  )
  check(
    'allowed numbers include flag counts and time windows',
    [24, 7, 30].every((n) => allowedNumbers(facts).includes(n)),
  )

  // --- [3] Valid LLM text -------------------------------------------------------
  console.log('\n[3] Valid LLM text is accepted')
  const priceSrc = memo.facts['F1-price']?.sourceIds[0] ?? 'S1'
  const fdvSrc = memo.facts['F2-fdv']?.sourceIds[0] ?? 'S1'
  const top10Src = memo.facts['F5-top10']?.sourceIds[0] ?? 'S1'
  const reserveSrc = memo.facts['F6-reserve']?.sourceIds[0] ?? 'S1'
  const priceVal = memo.facts['F1-price']?.value ?? ''
  const fdvVal = memo.facts['F2-fdv']?.value ?? ''
  const top10Val = memo.facts['F5-top10']?.value ?? ''
  const reserveVal = memo.facts['F6-reserve']?.value ?? ''
  const ratioVal = reserveRatio?.value ?? ''
  const validReply = JSON.stringify({
    summary: `Token Jupiter (JUP) is priced at ${priceVal} with an FDV of ${fdvVal} [${fdvSrc}]. Top-10 holders hold ${top10Val} [${top10Src}].`,
    agent_analysis: `The top pool reserve of ${reserveVal} equals ${ratioVal} of FDV [${reserveSrc}]. Top-10 concentration of ${top10Val} must be read together with the holder labels [${top10Src}]. The token price is ${priceVal} [${priceSrc}].`,
  })
  const valid = stubClient(validReply)
  const analysisValid = await synthesizeAnalysis(memo, valid.client)
  check("valid LLM text → source 'llm'", analysisValid.source === 'llm', `got=${analysisValid.source}`)
  check('llm fallbackReason is null', analysisValid.fallbackReason === null)
  check('valid LLM text → 0 sentences removed', analysisValid.removedSentences === 0)
  check('valid LLM text → model recorded', analysisValid.model === 'stub-flash')
  check(
    'valid LLM narrative is non-empty',
    analysisValid.narrative.length > 20,
  )
  const validCites = [
    ...citationsOf(analysisValid.narrative),
    ...citationsOf(analysisValid.agentAnalysis),
  ]
  const sourceIds = new Set([
    ...memo.sources.map((s) => s.id),
    ...memo.derived.map((d) => d.id),
  ])
  check(
    'LLM citations resolve to real memo sources',
    validCites.length > 0 && validCites.every((id) => sourceIds.has(id)),
    `cites=${validCites.join(',')}`,
  )

  // --- [4] Fabricated numbers are removed --------------------------------------
  console.log('\n[4] Fabricated numbers are removed, valid sentences survive')
  const fabricatedReply = JSON.stringify({
    summary: `Token Jupiter (JUP) is priced at ${priceVal} with an FDV of ${fdvVal} [${fdvSrc}]. Top-10 holders hold 123.45% — highly concentrated.`,
    agent_analysis: `The token price is predicted to rise to $987.65 next week. The top pool reserve of ${reserveVal} equals ${ratioVal} of FDV [${reserveSrc}].`,
  })
  const fabricated = stubClient(fabricatedReply)
  const analysisFab = await synthesizeAnalysis(memo, fabricated.client)
  check(
    'fabricated sentences are replaced by the marker',
    analysisFab.narrative.includes(REMOVED_SENTENCE_MARKER) &&
      analysisFab.agentAnalysis.includes(REMOVED_SENTENCE_MARKER),
  )
  check('fabricated sentences counted', analysisFab.removedSentences === 2, `got=${analysisFab.removedSentences}`)
  check(
    'valid sentences survive next to removed ones',
    analysisFab.narrative.includes(priceVal) &&
      analysisFab.agentAnalysis.includes(reserveVal),
  )
  check(
    'fabricated numbers do not survive in the kept text',
    !analysisFab.narrative.includes('123.45') &&
      !analysisFab.agentAnalysis.includes('987.65'),
  )
  check("mixed reply still counts as 'llm'", analysisFab.source === 'llm')

  // --- [5] Throwing LLM → template ----------------------------------------------
  console.log('\n[5] Throwing LLM → template fallback')
  const analysisDown = await synthesizeAnalysis(memo, throwingClient())
  check("throwing LLM → source 'template'", analysisDown.source === 'template')
  check('template narrative is the memo summary', analysisDown.narrative === memo.summary)
  check('template analysis is non-empty', analysisDown.agentAnalysis.length > 20)
  check('template model is null', analysisDown.model === null)
  check(
    'template fallbackReason recorded (Phase 9 observability)',
    typeof analysisDown.fallbackReason === 'string' &&
      analysisDown.fallbackReason.length > 0,
    `got=${analysisDown.fallbackReason}`,
  )
  const analysisNoKey = await synthesizeAnalysis(memo, null)
  check(
    'no-key fallbackReason names the missing env var',
    analysisNoKey.source === 'template' &&
      (analysisNoKey.fallbackReason ?? '').includes('GEMINI_API_KEY'),
    `got=${analysisNoKey.fallbackReason}`,
  )

  // --- [6] Garbage reply → template ----------------------------------------------
  console.log('\n[6] Garbage (non-JSON) reply → template fallback')
  const garbage = stubClient('this is not JSON at all, price $1.00.')
  const analysisGarbage = await synthesizeAnalysis(memo, garbage.client)
  check("garbage reply → source 'template'", analysisGarbage.source === 'template')

  // --- [7] All-fabricated reply → template ---------------------------------------
  console.log('\n[7] All-fabricated reply → template fallback')
  const allFab = stubClient(
    JSON.stringify({
      summary: 'This token is priced at $987.65 and will rise 500% tomorrow.',
      agent_analysis: 'Top-10 holders hold 123.45% and the reserve is $777.77 billion.',
    }),
  )
  const analysisAllFab = await synthesizeAnalysis(memo, allFab.client)
  check("all-fabricated → source 'template'", analysisAllFab.source === 'template')
  // 2 sentences total (1 summary + 1 analysis), both fabricated.
  check('all-fabricated sentences counted', analysisAllFab.removedSentences === 2, `got=${analysisAllFab.removedSentences}`)

  // --- [8] Template text validates clean ------------------------------------------
  console.log('\n[8] Template text validates clean')
  const template = renderTemplateAnalysis(memo, facts)
  const allowed = allowedNumbers(facts)
  const vNarr = validateAnalysisText(template.narrative, memo, allowed)
  const vAgent = validateAnalysisText(template.agentAnalysis, memo, allowed)
  check('template narrative: 0 removed', vNarr.removed === 0, `removed=${vNarr.removed}`)
  check('template analysis: 0 removed', vAgent.removed === 0, `removed=${vAgent.removed}`)

  // --- [9] One call per memo --------------------------------------------------------
  console.log('\n[9] One LLM call per memo (end-to-end handleDd)')
  clearDdCache()
  const counted = stubClient(validReply)
  const ddOne = await handleDd({ query: MINT }, fixtureSources(), counted.client, null)
  check('handleDd ok with stub LLM', ddOne.ok === true)
  if (ddOne.ok) {
    check('generate() called exactly once', counted.calls() === 1, `calls=${counted.calls()}`)
    check(
      "memo.analysis source is 'llm'",
      ddOne.memo.analysis?.source === 'llm',
      `got=${ddOne.memo.analysis?.source}`,
    )
    const ddCites = [
      ...citationsOf(ddOne.memo.analysis?.narrative ?? ''),
      ...citationsOf(ddOne.memo.analysis?.agentAnalysis ?? ''),
    ]
    const ddSourceIds = new Set([
      ...ddOne.memo.sources.map((s) => s.id),
      ...ddOne.memo.derived.map((d) => d.id),
    ])
    check(
      'end-to-end analysis citations resolve',
      ddCites.every((id) => ddSourceIds.has(id)),
      `cites=${ddCites.join(',')}`,
    )
  }
  clearDdCache()
  const ddTemplate = await handleDd({ query: MINT }, fixtureSources(), null, null)
  check(
    'handleDd with null client → template analysis',
    ddTemplate.ok === true && ddTemplate.memo.analysis?.source === 'template',
  )

  // --- [9b] Gemini client: alias models + combined error ------------------------
  // Phase 9 regression: pinned gemini-2.5-* models answered 404 for the
  // dashboard key and the primary error was swallowed. The client must
  // call the *-latest aliases and report BOTH failures.
  console.log('\n[9b] Gemini client (mocked fetch)')
  const realFetch = globalThis.fetch
  const calledUrls: string[] = []
  globalThis.fetch = (async (url: string) => {
    calledUrls.push(String(url))
    return new Response('{}', { status: 404 })
  }) as typeof fetch
  try {
    const client = createGeminiClient('test-key-not-real')
    let combined = ''
    try {
      await client.generate({ system: 's', user: 'u' })
    } catch (err) {
      combined = err instanceof Error ? err.message : ''
    }
    check(
      'both models failing → combined error names both',
      combined.includes('gemini-flash-latest') &&
        combined.includes('gemini-flash-lite-latest') &&
        combined.includes('404'),
      `got=${combined}`,
    )
    check(
      'client calls *-latest alias models (lite primary)',
      calledUrls.length === 2 &&
        calledUrls[0].includes('/gemini-flash-lite-latest:generateContent') &&
        calledUrls[1].includes('/gemini-flash-latest:generateContent'),
      `urls=${calledUrls.join(' | ')}`,
    )
    // Google's error message detail is carried into the combined error.
    calledUrls.length = 0
    globalThis.fetch = (async (url: string) => {
      calledUrls.push(String(url))
      return new Response(
        JSON.stringify({ error: { message: 'model not found for project' } }),
        { status: 400 },
      )
    }) as typeof fetch
    let detailMsg = ''
    try {
      await client.generate({ system: 's', user: 'u' })
    } catch (err) {
      detailMsg = err instanceof Error ? err.message : ''
    }
    check(
      'HTTP error detail from Google is recorded',
      detailMsg.includes('400') && detailMsg.includes('model not found'),
      `got=${detailMsg}`,
    )
    // A primary timeout must NOT trigger the fallback call (30 s budget).
    calledUrls.length = 0
    globalThis.fetch = (async (url: string) => {
      calledUrls.push(String(url))
      const abort = new Error('aborted')
      abort.name = 'AbortError'
      throw abort
    }) as typeof fetch
    let timeoutMsg = ''
    try {
      await client.generate({ system: 's', user: 'u' })
    } catch (err) {
      timeoutMsg = err instanceof Error ? err.message : ''
    }
    check(
      'primary timeout skips fallback (function time budget)',
      calledUrls.length === 1 && timeoutMsg.includes('timeout'),
      `calls=${calledUrls.length} got=${timeoutMsg}`,
    )
  } finally {
    globalThis.fetch = realFetch
  }

  // --- [10] Live mode — one real Gemini call ----------------------------------------
  if (LIVE) {
    console.log('\n[10] Live mode (one Gemini call via helper, free tier)')
    clearDdCache()
    const live = await handleDd({ query: 'JUP' }, undefined, null)
    check('live handleDd returns ok for JUP', live.ok === true)
    if (live.ok) {
      const liveMemo = live.memo
      const liveFacts = buildFacts(liveMemo)
      const prompt = buildAnalysisPrompt(liveMemo, liveFacts)
      // The helper has no system-instruction channel, so system + user
      // are concatenated into one prompt for this live check.
      const fullPrompt = `${prompt.system}\n\n${prompt.user}`
      const helper = join(
        process.env.HOME ?? '',
        'workspace',
        'custom-connectors',
        'custom.gemini-api',
        'bin',
        'gemini_api.py',
      )
      // Phase 8 QA: the live Gemini call occasionally 503s (transient
      // upstream overload) — retry ONCE after 5 s. Two failures in a row
      // fail the check honestly; the product itself never depends on
      // this call (template fallback), only this live check does.
      let raw: string | null = null
      let lastErr: unknown = null
      for (let attempt = 0; attempt < 2 && raw === null; attempt++) {
        try {
          raw = execFileSync(
            'python3',
            [helper, 'generate', '--model', 'gemini-flash-latest', fullPrompt],
            { encoding: 'utf-8', timeout: 60_000 },
          )
        } catch (err) {
          lastErr = err
          if (attempt === 0) await new Promise((r) => setTimeout(r, 5000))
        }
      }
      if (raw === null) throw lastErr
      const out = JSON.parse(raw) as {
        model: string
        text: string
        usage?: Record<string, unknown>
      }
      console.log(`  live model: ${out.model} | usage: ${JSON.stringify(out.usage ?? {})}`)
      const parsed = parseAnalysisResponse(out.text)
      check(
        'live reply parses as JSON with summary + agent_analysis',
        parsed.summary !== null && parsed.agentAnalysis !== null,
        `reply=${out.text.slice(0, 200)}`,
      )
      if (parsed.summary && parsed.agentAnalysis) {
        const liveAllowed = allowedNumbers(liveFacts)
        const vR = validateAnalysisText(parsed.summary, liveMemo, liveAllowed)
        const vA = validateAnalysisText(parsed.agentAnalysis, liveMemo, liveAllowed)
        console.log(`  live removed sentences: summary=${vR.removed}, analysis=${vA.removed}`)
        const finalText = `${vR.kept} ${vA.kept}`
        const remaining = validateAnalysisText(finalText, liveMemo, liveAllowed)
        check(
          'validated live text has no unvalidated numbers left',
          remaining.removed === 0,
        )
        check(
          'validated live text is non-empty',
          finalText.replaceAll(REMOVED_SENTENCE_MARKER, '').trim().length > 20,
        )
        const liveCites = citationsOf(finalText)
        const liveSourceIds = new Set([
          ...liveMemo.sources.map((s) => s.id),
          ...liveMemo.derived.map((d) => d.id),
        ])
        check(
          'live citations resolve (after stripping bad ones)',
          liveCites.every((id) => liveSourceIds.has(id)),
          `cites=${liveCites.join(',')}`,
        )
      }
    }
  }

  console.log(`\n${passed} passed, ${failed} failed${failures.length > 0 ? ` — ${failures.join(', ')}` : ''}`)
  process.exit(failed > 0 ? 1 : 0)
}

main().catch((err) => {
  console.error('test-phase6 crashed:', err)
  process.exit(1)
})
