# Solana Token Due-Diligence Agent

One-page web agent: paste a Solana token ticker or mint address, get a due-diligence
memo where **every number links back to its data source**. Built for the
[Long Tail hackathon](https://superteam.fun/earn/hackathon/long-tail) (CoinGecko API ×
Superteam), track **AI Agents**.

> **Status: Phase 5 done — UI + demo + wallet connect.** The memo renders
> in the browser with clickable `[n]` citations, a Sources panel, Sell
> Watch, and read-only wallet connect (Phantom/Solflare, no signing).
> Next: Phase 6 (LLM synthesis). Submission deadline:
> **16 Dec 2026, 06:59 WIB** (15 Dec 2026, 23:59 UTC).

## Demo

Open http://localhost:5173, paste a ticker (`JUP`) or a mint address, and
press **Analisis**. The memo shows all six sections (Identitas, Harga &
Riwayat, Likuiditas & Pool, Konsentrasi Holder, Keamanan & Risiko,
Pembanding Se-Kategori), a 30-day price sparkline, risk flags, the Top
Holder Sell Watch, and a Sources panel — every number carries a clickable
`[n]` citation that jumps to the exact API call behind it (endpoint,
fetch time, raw value). A section whose data is missing says "tidak
tersedia" with the reason; no number is ever invented.

**One-click example — `bob`, a real token that is NOT listed on
CoinGecko** (`A3H3i6NApqJhuW17dXV6jdfKcJPmrRdz9dyAufWBXqnD`, verified
11 Dec 2026 via the Pro API: `coingecko_coin_id = null`; price
$0,00012227, FDV $118.258, 1.982 holders, top-10 31,21%, mint/freeze
authority revoked, GT Score 71,95; pool created 10 Dec 2026 16:28 UTC).
Its memo shows the onchain sections working while the coin-level sections
honestly say "tidak tersedia" — that is the intended demo of the
unlisted-token path. If the token dies before the demo, pick a replacement
the same way (GeckoTerminal trending pools → `coingecko_coin_id` null →
token data + top holders 200).

**Keyless demo:** without a Pro key the dev server runs on the Demo +
GeckoTerminal adapters. Top holders and Sell Watch then show "unavailable"
with the reason — that is correct behaviour, not a bug (those endpoints
need the Analyst key). The Demo API is rate-limited, so a burst of memos
can 429 a call; the memo still issues, with the affected section marked
`failed` and the 429 reason shown.

**Wallet connect:** the "Kepemilikan Wallet" panel connects Phantom or
Solflare and reads **only the public address** — the app never calls
`signTransaction`, `signMessage`, or `sendTransaction` (verified by
`npm run test:phase5`, which renders the panel with a dummy read-only
adapter). The per-token ownership check ("do I hold this token?") lands
in Phase 7; connecting here proves the wiring without asking for funds.


## Quick start

```bash
npm install
npm run dev      # local dev server (Express adapter + Vite) on http://localhost:5173
npm run build    # typecheck + production build
```

Copy `.env.example` to `.env` for local development. **Never commit `.env`
or any real key.** All CoinGecko/Gemini calls happen server-side in `api/`;
the browser never receives an API key.

## Local development (single mechanism)

Local runs use **one mechanism only: the Express adapter** (`server/dev.ts`).
It runs the Vite dev server in middleware mode and mounts the same `api/*.ts`
handlers that Vercel runs in production, so `npm run dev` serves both the
frontend and `/api/dd` from one command. `vercel dev` is intentionally not
used — one backend implementation, two runtimes.

## Deploy (Vercel)

`vercel.json` is ready (SPA rewrites + `maxDuration: 30` for `/api/dd`).
The owner's Vercel account is ready (team "Musang King", slug
`musang-king`, Hobby/free). Deployment still needs the owner's separate
go-ahead (phase 9); when it happens, set the environment variables in the
Vercel dashboard (never in the repo):

- `COINGECKO_API_KEY` — CoinGecko Analyst key (hackathon)
- `GEMINI_API_KEY` — Gemini API key (Google AI Studio, free tier)

## How CoinGecko API is used

The memo is built entirely from CoinGecko API data through three adapters in
`api/coingecko.ts`, all mapping into one internal model (`api/types.ts`):

- **Pro** (`pro-api.coingecko.com`, Analyst key): onchain search, token info
  & data, token price, pools, OHLCV, `top_holders` (`holders=40` — `max`
  returns only 10), `holders_chart`, coin data, market chart, categories,
  category peers, wallet balances/PnL, token trades.
- **Demo** (`api.coingecko.com`, keyless): coin-level endpoints only
  (`/search`, `/coins/{id}`, `/market_chart`, `/categories/list`,
  `/coins/markets`). Onchain endpoints answer 401 without a Demo key, so the
  Demo adapter refuses them with a typed `not_available` error.
- **GeckoTerminal** (`api.geckoterminal.com`, keyless): the public onchain
  fallback — token info/data, pools, OHLCV. Its token endpoint returns
  relationship ids for top pools, not pool objects.

Adapters are verified against fixtures of real Pro API responses
(`api/fixtures/`, Jupiter/JUP, captured 11 Dec 2026): `npm run test:adapters`
(30 checks, no network, no key) and `npm run smoke` (live GeckoTerminal,
no key). Pro also exposes `/key` (plan + quota) for quota monitoring. Backend hardening (`api/security.ts`, SPEC §4.2): input validation
(mint vs ticker), endpoint allowlist, per-IP rate limit (60/min), TTL cache,
and error sanitization so no key ever reaches a log or the browser. Every
number in the memo carries a citation `[n]` pointing at the exact API call,
fetch time, and raw value in the Sources panel. No number is invented; a
missing value is shown as "not available".

### Core pipeline (phase 2)

`api/resolve.ts` turns user input into a canonical mint address, then
`api/pipeline.ts` fetches the full data bundle for the memo:

- **Resolution (R1/R2/R3):** a mint address is validated via token info
  (404 → "not found"). A ticker goes through `/search`, then each exact
  symbol/name match is verified via `GET /coins/{id}` — the Solana
  contract must come back from `detail_platforms.solana`. A candidate
  with no Solana contract (e.g. coin id `jupiter`, the Ethereum "Jupiter
  Project") is rejected, never auto-picked. One verified match resolves;
  several matches open a picker, never an auto-pick. When search yields
  no Solana candidate, pool search (`network=solana`) checks the base AND
  quote token of the top pools for an exact-symbol match.
- **Fetch bundle:** token info, token data (+ top pools), top holders
  (40), holders chart, coin data, market chart, pools, OHLCV, and
  category peers run in parallel (≤10 calls per memo; categories cached
  1h). M1's included top pools already carry `transactions.h24`, so the
  pools endpoint is only called when M1 returns none. Peers come from
  the coin's first category, paginated until 5 are collected, with
  stablecoins and the token itself filtered out. Every section carries
  its own status (`ok` / `unavailable` / `failed`), so one failing
  endpoint never kills the memo — and a token with no CoinGecko listing
  still gets a full onchain bundle with coin-level sections marked
  unavailable.
- **Tests:** `npm run test:resolve` (10 fixture checks, no network) and
  `npm run test:resolve -- --live` (8 live checks on Demo +
  GeckoTerminal, no key: JUP/BONK/TRUMP resolve, DOG opens the picker,
  DOGE resolves, random mint is not found, JUP bundle + long-tail
  DOGE bundle). `npm run smoke` also verifies JUP resolution live.
- **Tests (phases 3–5):** `npm run test:phase3` (64 fixture + 66 live
  checks: risk engine + Sell Watch), `npm run test:phase4` (48 fixture +
  55 live: evidence & citations), `npm run test:phase5` (48 fixture +
  51 live: UI SSR renders + dummy read-only wallet adapter).

## How Solana is used

Three layers:

1. **Onchain Solana data via CoinGecko (core):** the whole memo is built from
   onchain endpoints with `network=solana`. Without Solana onchain data, the
   memo has no content.
2. **Read-only wallet connect (interaction, phase 5):** Phantom/Solflare
   via `@solana/wallet-adapter-*`, public address only. No signing, no
   transactions, no funds moved — ever. Node polyfills
   (`vite-plugin-node-polyfills`) are needed for the adapter bundle.
   Verified with a dummy read-only adapter + SSR renders
   (`npm run test:phase5`, 48 fixture checks / 51 live).
3. **Onchain verification (trust):** mint/freeze authority, honeypot status,
   developer holding, and launchpad/graduation state are read from onchain
   token data, not opinions.

## Built during the hackathon

Development started **11 Dec 2026** for this hackathon. Core work done during
the hackathon: the due-diligence memo, the deterministic risk engine, the
`[n]` citation system, the "Analisis Agen" synthesis, and the Top Holder Sell
Watch. Endpoint usage patterns were studied from the Long Tail Builder Kit
(`KIT.md` / recipes); **this code is not a reskin of the "24/7 market agent"
recipe** — it takes a per-token input, produces a due-diligence memo, and has
no news brief, no portfolio chart, no recorded-run replay, and no preset
questions.

## Attribution

Data by CoinGecko API. Risk flags are computed by this agent from the data
above — they are not CoinGecko scores (GT Score is a CoinGecko field and is
labelled as such). This memo contains information, not financial advice.

## License

MIT — see [LICENSE](LICENSE).
