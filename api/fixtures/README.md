# Fixtures — real API responses, captured 11 Dec 2026

All fixtures are real responses for Jupiter (JUP,
`JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN`), captured 11 Dec 2026
~21:40 WIB. They contain public market data only — no API keys. The
directory is allowlisted in the repo-root `.gitleaks.toml` because public
Solana addresses (mints, pools, wallets, tx hashes) trip gitleaks'
generic-api-key rule; never put a real key in a fixture.

## Layout

- `pro/` — CoinGecko Pro API (`pro-api.coingecko.com/api/v3`, Analyst key).
  Trimmed for size: pool lists keep the first 3, markets keep the first 8,
  trades keep the first 5, market-chart series are downsampled to one point
  per day, holders-chart keeps the last 30 points, coin description is
  truncated to 200 chars.
- `demo/` — CoinGecko Demo API (`api.coingecko.com/api/v3`) without a key.
- `geckoterminal/` — GeckoTerminal (`api.geckoterminal.com/api/v2`), keyless.

## Verified facts (live, 11 Dec 2026)

- Pro: every endpoint answers 200, including Analyst+ `top_holders`,
  `holders_chart`, `wallets/balances` and `trades` (R-2 closed: trades works).
- `holders=max` returns only 10 holders; `holders=40` returns 40. The
  adapters always request 40 for Solana. Pinned by fixtures:
  `pro/top-holders-max10.json` (original `holders=max` response, 10 holders)
  vs `pro/top-holders-jup.json` (40 holders).
- `/key` answers 200: plan "Other", 500 RPM, 500.000/month, 1 call used
  (fixture `pro/key.json`); quota is read via `/key`, never from headers.
- Top-10 JUP = 64.71%, exactly the SPEC example. All top-10 labels are null.
- `total_value_usd`, holder `amount`/`percentage`/`value` and
  GeckoTerminal `price_usd` arrive as strings, not numbers.
- Demo keyless: `/search`, `/coins/{id}`, `/market_chart`,
  `/coins/categories/list`, `/coins/markets` answer 200. Demo **onchain**
  endpoints answer 401 ("Requests without API key are not allowed for this
  endpoint") — the Demo adapter therefore exposes coin-level methods only.
  The SPEC's "Jalur A via Demo without a key" does not hold for onchain
  data; GeckoTerminal is the only keyless onchain source.
- `/coins/jupiter` (Demo, keyless) returns a different coin ("Jupiter
  Project", Ethereum) than the Solana JUP token. Never guess a coin id from
  a ticker — always use `coingecko_coin_id` from token info/data.
- No response carries rate-limit headers; quota is read via `/key`.
- Fase 7 (wallet, live 11 Des 2026): W1 `wallets/balances` and W2 `wallets/pnl`
  both answer 200 for the top-1 JUP holder
  (`EXJHiMkj6NRFDfhWBMKccHNwdSpCT7tdvQeRf87yHm6T`, from the real
  top-holders response). W1: 73 holdings, total $318.981.884,29; the JUP
  holding is 1.700.000.000,10888 JUP ($318.981.527,61). **Parser fix:**
  the real field names are `price_usd` and `h24_price_change_percentage`
  — the Fase 1 parser read `price` / `price_change_24h`, which the real
  API never sends (those were silently null). Pinned by fixture
  `pro/wallet-balances-jup-holder.json` (trimmed to the first 3 holdings).
  W2: answers 200 with totals 0 and `token_stats: []` for a wallet without
  trade history — that is "PnL tidak dapat dihitung", never a PnL of 0
  (fixture `pro/wallet-pnl-empty.json`, verbatim). The per-token
  `token_stats` shape is pinned by `pro/wallet-pnl-docs-sample.json`
  (the published example from docs.coingecko.com/reference/wallet-pnl:
  `realized_pnl_usd`, `unrealized_pnl_usd`, `average_buy_price_usd`,
  buy/sell counts and USD totals per token).
- Fase 2 (resolution, live 11 Des 2026): `/search` exact-symbol matches
  must be verified via `detail_platforms.solana.contract_address`
  (fixtures `pro/coin-jupiter-exchange-solana.json`,
  `pro/coin-bonk.json`, `pro/coin-dogecoin.json`,
  `pro/coin-official-trump.json`). Live: JUP resolves to
  `jupiter-exchange-solana`; BONK to `bonk`; TRUMP to `official-trump`;
  DOG is genuinely ambiguous (two Solana DOG coins — picker, never
  auto-pick); DOGE resolves to the Solana memecoin
  `department-of-government-efficiency` (Dogecoin itself has no Solana
  contract). M1's included top pools already carry `transactions.h24`,
  so L1 is only a fallback when M1 returns no pools.
