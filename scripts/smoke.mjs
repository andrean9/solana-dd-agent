#!/usr/bin/env node
/**
 * Smoke test (SPEC §7 Fase 1): call M1 + I1 for JUP via the PUBLIC API
 * (GeckoTerminal, no key) and print a concise JSON summary.
 *
 * Usage: npm run smoke
 * Exit 0 when the token resolves and the essential fields parse;
 * exit 1 with a message on stderr otherwise.
 */
const JUP = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN'
const GT = 'https://api.geckoterminal.com/api/v2'

async function getJson(url, timeoutMs = 10000) {
  // Retry on 429 (keyless public APIs rate-limit bursts): up to 2 retries
  // with backoff, honouring retry-after when present.
  let lastError = null
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      })
      if (res.status === 429 && attempt < 2) {
        const retryAfter = Number(res.headers.get('retry-after') ?? '2')
        const waitMs = Number.isFinite(retryAfter)
          ? Math.min(Math.max(retryAfter, 1), 10) * 1000
          : 2000
        await new Promise((r) => setTimeout(r, waitMs))
        continue
      }
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} from ${url}`)
      }
      return await res.json()
    } catch (err) {
      lastError = err
      const retryable =
        err?.name !== 'AbortError' &&
        (err instanceof TypeError || String(err?.message ?? '').startsWith('HTTP 429'))
      if (attempt < 2 && retryable) {
        await new Promise((r) => setTimeout(r, 2000))
        continue
      }
      throw lastError
    } finally {
      clearTimeout(timer)
    }
  }
  throw lastError ?? new Error(`failed to fetch ${url}`)
}

function num(v) {
  const n = typeof v === 'string' ? Number(v) : v
  return typeof n === 'number' && Number.isFinite(n) ? n : null
}

const failures = []

async function main() {
  const [token, info] = await Promise.all([
    getJson(`${GT}/networks/solana/tokens/${JUP}`),
    getJson(`${GT}/networks/solana/tokens/${JUP}/info`),
  ])
  const tAttrs = token?.data?.attributes ?? {}
  const iAttrs = info?.data?.attributes ?? {}
  const topPools = token?.data?.relationships?.top_pools?.data ?? []

  const out = {
    token: `${tAttrs.name ?? '?'} (${tAttrs.symbol ?? '?'})`,
    mint: tAttrs.address ?? JUP,
    coinId: tAttrs.coingecko_coin_id ?? iAttrs.coingecko_coin_id ?? null,
    priceUsd: num(tAttrs.price_usd),
    marketCapUsd: num(tAttrs.market_cap_usd),
    fdvUsd: num(tAttrs.fdv_usd),
    volume24hUsd: num(tAttrs.volume_usd?.h24),
    gtScore: num(iAttrs.gt_score),
    holdersCount: num(iAttrs.holders?.count),
    topPools: topPools.length,
    fetchedAt: new Date().toISOString(),
    source: 'geckoterminal (public, no key)',
  }

  if (out.priceUsd === null || out.priceUsd <= 0) failures.push('price_usd missing or not positive')
  if (out.marketCapUsd === null || out.marketCapUsd <= 0) failures.push('market_cap_usd missing or not positive')
  if (out.gtScore === null) failures.push('gt_score missing')
  if (out.holdersCount === null || out.holdersCount <= 0) failures.push('holders.count missing or not positive')
  if (out.topPools < 1) failures.push('no top pools in relationships')
  if (out.coinId === null) failures.push('coingecko_coin_id missing')

  // Resolution check (Fase 2, R13): ticker JUP must resolve to
  // jupiter-exchange-solana via detail_platforms.solana — never to the
  // "jupiter" (Jupiter Project, Ethereum) candidate.
  const DEMO = 'https://api.coingecko.com/api/v3'
  try {
    const search = await getJson(`${DEMO}/search?query=JUP`)
    const exact = (search?.coins ?? []).filter((c) => c.symbol === 'JUP')
    let resolvedMint = null
    let resolvedId = null
    for (const c of exact) {
      const coin = await getJson(
        `${DEMO}/coins/${c.id}?localization=false&tickers=false&community_data=false&developer_data=false`,
      )
      const mint = coin?.detail_platforms?.solana?.contract_address ?? coin?.platforms?.solana ?? null
      if (mint) {
        resolvedMint = mint
        resolvedId = c.id
        break
      }
    }
    out.resolution = { coinId: resolvedId, mint: resolvedMint }
    if (resolvedId !== 'jupiter-exchange-solana') failures.push(`resolution picked wrong coin: ${resolvedId}`)
    if (resolvedMint !== JUP) failures.push(`resolution mint mismatch: ${resolvedMint}`)
  } catch (err) {
    failures.push(`resolution check failed: ${err instanceof Error ? err.message : String(err)}`)
  }

  console.log(JSON.stringify(out, null, 2))
  if (failures.length > 0) {
    for (const f of failures) console.error(`smoke FAIL: ${f}`)
    process.exit(1)
  }
}

main().catch((err) => {
  console.error(`smoke FAIL: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
