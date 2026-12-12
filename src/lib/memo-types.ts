/**
 * Frontend types — re-exported from the server-side memo contract
 * (api/_memo.ts, api/dd.ts, api/_resolve.ts). `import type` is fully erased
 * at compile time, so no server code is bundled into the browser.
 */
import type { MemoDocument } from '../../api/_memo.ts'
import type { DdResult } from '../../api/dd.ts'
import type { ResolvedCandidate } from '../../api/_resolve.ts'

export type { MemoDocument, DdResult, ResolvedCandidate }

/** One-click demo example: a real Solana token that is NOT listed on
 * CoinGecko (coingecko_coin_id = null, verified live 11 Des 2026).
 * Its coin-level sections render as "tidak tersedia" while the onchain
 * sections work — the long-tail split the demo must prove (SPEC §6.2). */
export const EXAMPLE_MINT_BOB =
  'A3H3i6NApqJhuW17dXV6jdfKcJPmrRdz9dyAufWBXqnD'
