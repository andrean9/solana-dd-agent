/**
 * Verdict headline — one 0–100 score for the memo (SPEC §5.3.1, Phase 11).
 *
 * The score is computed ONLY from the deterministic risk flags the agent
 * already produced (api/_flags.ts) — it adds no new judgement, it just
 * makes the flag mix readable in one number for a judge scanning the
 * memo. Weights are product rules, published in SPEC + README so anyone
 * can recompute the score from the flag list:
 *
 *   red flag     −20 points
 *   yellow flag  −5 points
 *   unknown flag −2 points
 *   green / neutral flag  0 points (a green flag never offsets a red one)
 *
 * score = clamp(100 − 20·R − 5·Y − 2·U, 0, 100). The deduction list
 * names every flag that lowered the score, so the number is always
 * auditable against the Flags panel.
 */
import type { RiskFlag } from './_flags.ts'

export const VERDICT_WEIGHTS = {
  red: 20,
  yellow: 5,
  unknown: 2,
  green: 0,
  neutral: 0,
} as const

export interface VerdictDeduction {
  flagId: string
  name: string
  status: 'red' | 'yellow' | 'unknown'
  points: number
}

export interface MemoVerdict {
  score: number
  /** Risk level read off the score (agent's own scale, not CoinGecko's). */
  label: string
  /** One-line verdict, generated from the flag counts. */
  verdict: string
  deductions: VerdictDeduction[]
}

export function verdictLabel(score: number): string {
  if (score >= 80) return 'Low risk'
  if (score >= 60) return 'Moderate risk'
  if (score >= 40) return 'High risk'
  return 'Very high risk'
}

export function computeVerdict(flags: RiskFlag[]): MemoVerdict {
  const deductions: VerdictDeduction[] = []
  let score = 100
  let reds = 0
  let yellows = 0
  let unknowns = 0
  for (const flag of flags) {
    if (flag.status === 'red') {
      reds += 1
      score -= VERDICT_WEIGHTS.red
      deductions.push({
        flagId: flag.id,
        name: flag.name,
        status: 'red',
        points: VERDICT_WEIGHTS.red,
      })
    } else if (flag.status === 'yellow') {
      yellows += 1
      score -= VERDICT_WEIGHTS.yellow
      deductions.push({
        flagId: flag.id,
        name: flag.name,
        status: 'yellow',
        points: VERDICT_WEIGHTS.yellow,
      })
    } else if (flag.status === 'unknown') {
      unknowns += 1
      score -= VERDICT_WEIGHTS.unknown
      deductions.push({
        flagId: flag.id,
        name: flag.name,
        status: 'unknown',
        points: VERDICT_WEIGHTS.unknown,
      })
    }
  }
  score = Math.max(0, Math.min(100, score))
  const verdict =
    reds > 0
      ? `Found ${reds} red flag${reds === 1 ? '' : 's'} — check each red flag below before deciding anything.`
      : yellows > 0
        ? `No red flags. Found ${yellows} yellow flag${yellows === 1 ? '' : 's'} to check.`
        : unknowns > 0
          ? `No red or yellow flags; ${unknowns} unknown item${unknowns === 1 ? '' : 's'}.`
          : 'No red flags, yellow flags, or unknowns were found in the data above.'
  return { score, label: verdictLabel(score), verdict, deductions }
}
