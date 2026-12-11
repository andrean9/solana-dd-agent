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
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
    })
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} from ${url}`)
    }
    return await res.json()
  } finally {
    clearTimeout(timer)
  }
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
