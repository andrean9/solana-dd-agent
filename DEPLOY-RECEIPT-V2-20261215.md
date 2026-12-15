# Long Tail v2 deploy receipt — 15 Dec 2026

Approved by Andrean 15 Dec 2026 14:51 WIB: deploy to the same live demo.
Submission link unchanged. Winners announced 22 Dec 2026 — no win claimed.

- Commit: `2b998f1aa5ecf08305777d61c151ba3aea599f6f` pushed to
  `andrean9/solana-dd-agent` main (c71f517..2b998f1)
- Changes: proof-first hero (hook + proof strip: 8 sections · 0–100
  published weights · 538 fixture checks · 0 signatures), proof flow 1–4,
  judge-in-60-seconds guide, Watchlist/Wallet moved below the memo,
  README proof block + honest scheduled-run claim
- Pre-deploy: `npm run build` green, `test:phase11` 106/106,
  gitleaks no leaks
- Vercel project: `solana-dd-agent` (prj_WcXcizAH5UmpUQ185zDCeXvwP3n3),
  team Musang King, target production
- Deployment: `dpl_FuuAgCuCesBSDeZTjALTyjJgZawr`, readyState READY,
  aliasError null, aliases include solana-dd-agent-five.vercel.app
- Deployment URL: https://solana-dd-agent-bss2t5ypi-musang-king.vercel.app
- Live demo (unchanged): https://solana-dd-agent-five.vercel.app

## Live verification (15 Dec 2026 ~14:55 WIB)
- `GET /` 200; JS bundle contains "538 fixture checks",
  "Judge in 60 seconds", "weights published", "never invented"
- `GET /watch-alerts.json` 200, generatedAt 2026-12-14T15:42:07Z,
  source github-actions run 49324883794
- `POST /api/dd {"query":"JUP"}` 200 in 5.4s, ok true,
  verdict score 93, analysis.source llm

## Honest gaps
- Demo video still shows the pre-v2 hero (narration claim about scheduled
  watchlist is now proven by run history, but proof strip not in video)
- README screenshots not retaken with the new hero
- No blind G9 audit vs real competitor entries (not public pre-deadline)

## Fold + screenshot deploy (15 Dec 2026 ~15:05 WIB)
- Commit e9131b4: Watchlist & Wallet folded (<details>) on first screen,
  hero v2 screenshot docs/screenshots/hero-v2.png embedded in README
- Deployment dpl_9xignzdeNjeENeGVMijQqJC3gLKg production READY, aliasError null
- Live GET / 200, bundle contains fold summaries; POST /api/dd JUP 93/100
