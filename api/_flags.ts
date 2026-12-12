/**
 * Deterministic risk engine (SPEC §5.3, Phase 3).
 *
 * Every flag is computed by CODE from the fetched data — never by the LLM.
 * Thresholds are product rules (listed in SPEC §5.3 and in README), not
 * industry standards; judges may disagree with a threshold, but the
 * computation must be honest.
 *
 * Honesty rules (SPEC §5.3, mandatory):
 *   - Null = unknown, never 0. When the value that decides a flag is null,
 *     the flag is emitted with status 'unknown' and observed
 *     'unavailable' — never green, never 0.
 *   - Holder count is a neutral statistic, never a green flag.
 *   - Every flag shows: trigger condition, observed value, threshold, status
 *     and a note with its interpretation limits.
 *   - Labels come from CoinGecko; a label is not proof an address belongs
 *     to the team or a distributor.
 */
import type { TokenBundle } from './_pipeline.ts'
import type { SellWatchResult } from './_sellwatch.ts'
import { sourceIdsForKey } from './_evidence.ts'
import { compareAuthority, type RpcMintCheck } from './_solana.ts'

export type FlagStatus = 'red' | 'yellow' | 'green' | 'neutral' | 'unknown'

export interface RiskFlag {
  id: string
  name: string
  status: FlagStatus
  observed: string
  threshold: string
  note: string
  sourceIds: string[]
}

const MS_PER_DAY = 86_400_000

function sourceIdFor(bundle: TokenBundle, key: string): string[] {
  return sourceIdsForKey(bundle.sources, key)
}

function flag(
  id: string,
  name: string,
  status: FlagStatus,
  observed: string,
  threshold: string,
  note: string,
  sourceIds: string[],
): RiskFlag {
  return { id, name, status, observed, threshold, note, sourceIds }
}

function fmtPct(v: number): string {
  return `${v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}

function fmtUsd(v: number): string {
  if (v >= 1_000_000_000) {
    return `$${(v / 1_000_000_000).toLocaleString('en-US', { maximumFractionDigits: 2 })} billion`
  }
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('en-US', { maximumFractionDigits: 1 })}M`
  }
  return `$${v.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
}

export function computeFlags(
  bundle: TokenBundle,
  sellWatch: SellWatchResult | null,
  rpcCheck?: RpcMintCheck | null,
): RiskFlag[] {
  const flags: RiskFlag[] = []
  const identity = bundle.identity
  const infoSrc = sourceIdFor(bundle, 'info')
  const marketSrc = sourceIdFor(bundle, 'market')
  // The RPC call is recorded in the memo's source log (api/dd.ts) before
  // flags are computed, so the RPC flags can cite it like any other call.
  const rpcSrc = sourceIdFor(bundle, 'rpc')

  // --- Effective authorities: the chain wins (SPEC §3.3, Phase 11). --------
  // CoinGecko reports "no" (revoked), an address (active) or null
  // (unknown). When the RPC check succeeded, the chain value replaces
  // the CoinGecko value for the mint/freeze flags below — including
  // resolving a CoinGecko "unknown" into a definite answer.
  const rpcOk = rpcCheck?.status === 'ok'
  const cgToEff = (cg: string | null): string | null | undefined =>
    cg === null ? undefined : cg === 'no' ? null : cg
  const effMint: string | null | undefined = rpcOk
    ? (rpcCheck?.mintAuthority ?? null)
    : cgToEff(identity?.mintAuthority ?? null)
  const effFreeze: string | null | undefined = rpcOk
    ? (rpcCheck?.freezeAuthority ?? null)
    : cgToEff(identity?.freezeAuthority ?? null)
  const authorityOrigin = rpcOk
    ? 'per onchain data (Solana RPC)'
    : 'per CoinGecko'
  // M1's included top pools come from the token-data call, so when no
  // separate /pools call was made the pools data is sourced from it.
  const poolsSrc =
    sourceIdFor(bundle, 'pools').length > 0
      ? sourceIdFor(bundle, 'pools')
      : marketSrc

  // --- Identity-dependent flags --------------------------------------------
  if (!identity) {
    flags.push(
      flag(
        'identity',
        'Token identity data unavailable',
        'unknown',
        'unavailable',
        '—',
        'Security flags (mint/freeze authority, honeypot, holder concentration, GT Score) cannot be computed because the identity data failed to load. The memo still issues; the security section shows the reason.',
        infoSrc,
      ),
    )
  } else {
    // Mint authority: address = active (red); null = revoked (covered by
    // the green controls flag below); undefined = unknown. The value is
    // the EFFECTIVE one — the chain's when the RPC check succeeded.
    if (effMint === undefined) {
      flags.push(
        flag(
          'mint-authority',
          'Mint authority: status unknown',
          'unknown',
          'unavailable',
          '—',
          'Mint authority status is not reported by the API — it cannot be confirmed whether minting is still possible.',
          infoSrc,
        ),
      )
    } else if (effMint !== null) {
      flags.push(
        flag(
          'mint-authority',
          'Mint authority still active',
          'red',
          effMint,
          'mint_authority = "no"',
          `The mint authority holder can still mint new tokens. The address shown is the authority address ${authorityOrigin}.`,
          infoSrc,
        ),
      )
    }

    // Freeze authority: same shape as mint authority.
    if (effFreeze === undefined) {
      flags.push(
        flag(
          'freeze-authority',
          'Freeze authority: status unknown',
          'unknown',
          'unavailable',
          '—',
          'Freeze authority status is not reported by the API — it cannot be confirmed whether holder accounts can still be frozen.',
          infoSrc,
        ),
      )
    } else if (effFreeze !== null) {
      flags.push(
        flag(
          'freeze-authority',
          'Freeze authority still active',
          'red',
          effFreeze,
          'freeze_authority = "no"',
          `The freeze authority holder can still freeze this token's holder accounts. The address shown is the authority address ${authorityOrigin}.`,
          infoSrc,
        ),
      )
    }

    // Honeypot: 'yes' = red; 'unknown'/null = neutral (a verdict is not
    // available, and "unknown" is an answer, not a failure); 'no' = no flag.
    if (identity.isHoneypot === 'yes') {
      flags.push(
        flag(
          'honeypot',
          'Honeypot detected',
          'red',
          'yes',
          'is_honeypot = true',
          'Token is reported as a honeypot by the security data — selling may not be possible.',
          infoSrc,
        ),
      )
    } else if (identity.isHoneypot === 'unknown' || identity.isHoneypot === null) {
      flags.push(
        flag(
          'honeypot',
          'Honeypot: unknown',
          'neutral',
          'unknown',
          '—',
          'Honeypot status is unknown — this is neither a safe verdict nor a dangerous one; reported as-is.',
          infoSrc,
        ),
      )
    }

    // Holder concentration (top-10 distribution from token info).
    const top10 = identity.holdersDistribution.top10
    if (top10 === null) {
      flags.push(
        flag(
          'top10-concentration',
          'Top-10 concentration: unavailable',
          'unknown',
          'unavailable',
          '—',
          'Holder distribution is not reported by the API — top-10 concentration cannot be assessed.',
          infoSrc,
        ),
      )
    } else if (top10 > 70) {
      flags.push(
        flag(
          'top10-concentration',
          'Top-10 holder concentration very high',
          'red',
          fmtPct(top10),
          'top_10 > 70%',
          'The top 10 hold most of the supply. This figure includes labeled addresses and does not automatically mean it is all in independent investors\' hands.',
          infoSrc,
        ),
      )
    } else if (top10 >= 50) {
      flags.push(
        flag(
          'top10-concentration',
          'Top-10 holder concentration high',
          'yellow',
          fmtPct(top10),
          '50% ≤ top_10 ≤ 70%',
          'The top 10 hold half or more of the supply. Check each holder\'s label — some labeled addresses may belong to the team/vesting, but a label is not proof of ownership.',
          infoSrc,
        ),
      )
    }

    // Developer holding.
    const dev = identity.developerHoldingPercentage
    if (dev === null) {
      flags.push(
        flag(
          'dev-holding',
          'Developer holding: unavailable',
          'unknown',
          'unavailable',
          '—',
          'Developer holding percentage is not reported by the API.',
          infoSrc,
        ),
      )
    } else if (dev > 10) {
      flags.push(
        flag(
          'dev-holding',
          'Developer holding high',
          'yellow',
          fmtPct(dev),
          'developer_holding > 10%',
          'The developer holds a large share of the supply; developer selling could pressure the price.',
          infoSrc,
        ),
      )
    }

    // Launchpad graduation.
    if (identity.launchpadCompleted === false) {
      flags.push(
        flag(
          'launchpad',
          'Token has not graduated from the launchpad',
          'yellow',
          'not graduated',
          'launchpad_details.completed = true',
          'Token is still in the launchpad stage; liquidity and distribution can change at graduation.',
          infoSrc,
        ),
      )
    } else if (identity.launchpadCompleted === null) {
      flags.push(
        flag(
          'launchpad',
          'Launchpad status: unavailable',
          'unknown',
          'unavailable',
          '—',
          'Launchpad data is not reported by the API.',
          infoSrc,
        ),
      )
    }

    // GT Score.
    if (identity.gtScore === null) {
      flags.push(
        flag(
          'gt-score',
          'GT Score: unavailable',
          'unknown',
          'unavailable',
          '—',
          'GT Score is not reported by the API.',
          infoSrc,
        ),
      )
    } else if (identity.gtScore < 50) {
      flags.push(
        flag(
          'gt-score',
          'GT Score low',
          'yellow',
          identity.gtScore.toLocaleString('en-US', { maximumFractionDigits: 2 }),
          'gt_score < 50',
          'GT Score is a CoinGecko score, not a security audit. A low score indicates weak liquidity/activity/trust by CoinGecko\'s metrics.',
          infoSrc,
        ),
      )
    }

    // Green: both authorities revoked (effective values — the chain's
    // when the RPC check succeeded). Positive label only — NOT a verdict
    // that the token is "safe".
    if (effMint === null && effFreeze === null) {
      flags.push(
        flag(
          'controls-revoked',
          'Mint/freeze controls revoked',
          'green',
          'mint: none, freeze: none',
          'mint_authority = "no" and freeze_authority = "no"',
          rpcOk
            ? 'Positive label, NOT a "safe token" verdict: authorities verified directly from the chain (Solana RPC); it does not prove freedom from other risks, safe liquidity, or unconcentrated holders.'
            : 'Positive label, NOT a "safe token" verdict: it does not prove freedom from other risks, safe liquidity, or unconcentrated holders.',
          infoSrc,
        ),
      )
    }

    // Green: GT Verified.
    if (identity.gtVerified === true) {
      flags.push(
        flag(
          'gt-verified',
          'GT Verified',
          'green',
          'verified',
          'gt_verified = true',
          'Token is verified by CoinGecko. Verification is not a security audit.',
          infoSrc,
        ),
      )
    } else if (identity.gtVerified === null) {
      flags.push(
        flag(
          'gt-verified',
          'GT Verified: unavailable',
          'unknown',
          'unavailable',
          '—',
          'CoinGecko verification status is not reported by the API.',
          infoSrc,
        ),
      )
    }
  }

  // --- RPC cross-check + Token-2022 extensions (SPEC §3.3, Phase 11) -----
  if (rpcCheck !== undefined && rpcCheck !== null) {
    if (rpcCheck.status === 'ok' && identity) {
      const mintCmp = compareAuthority(identity.mintAuthority, rpcCheck.mintAuthority)
      const freezeCmp = compareAuthority(identity.freezeAuthority, rpcCheck.freezeAuthority)
      const fmtAuth = (v: string | null | undefined): string =>
        v === undefined ? 'not reported' : v === null ? 'revoked' : v
      if (mintCmp.match === false) {
        flags.push(
          flag(
            'rpc-mint-mismatch',
            'Mint authority on chain differs from CoinGecko',
            'red',
            `CoinGecko: ${fmtAuth(mintCmp.cg)}; chain: ${fmtAuth(mintCmp.chain)}`,
            'chain = CoinGecko',
            'The chain is used as the source of truth — the authority shown in the memo is the chain version. This difference may mean CoinGecko\'s data is stale or the token changed after the data was fetched.',
            rpcSrc,
          ),
        )
      }
      if (freezeCmp.match === false) {
        flags.push(
          flag(
            'rpc-freeze-mismatch',
            'Freeze authority on chain differs from CoinGecko',
            'red',
            `CoinGecko: ${fmtAuth(freezeCmp.cg)}; chain: ${fmtAuth(freezeCmp.chain)}`,
            'chain = CoinGecko',
            'The chain is used as the source of truth — the authority shown in the memo is the chain version. This difference may mean CoinGecko\'s data is stale or the token changed after the data was fetched.',
            rpcSrc,
          ),
        )
      }
      if (mintCmp.match === true && freezeCmp.match === true) {
        flags.push(
          flag(
            'rpc-verified',
            'Authorities verified via Solana RPC',
            'green',
            'mint + freeze match CoinGecko',
            'chain = CoinGecko',
            'The mint and freeze authorities reported by CoinGecko match the mint account data on chain.',
            rpcSrc,
          ),
        )
      }
      for (const ext of rpcCheck.extensions) {
        if (ext.type === 12) {
          const delegate =
            (ext.detail?.delegate as string | undefined) ?? 'unknown'
          flags.push(
            flag(
              'token2022-permanent-delegate',
              'Permanent delegate active (Token-2022)',
              'red',
              delegate,
              'no permanent delegate',
              'A permanent delegate can transfer or burn tokens from any holder\'s wallet, and cannot be revoked while the mint exists.',
              rpcSrc,
            ),
          )
        } else if (ext.type === 14) {
          const program =
            (ext.detail?.programId as string | undefined) ?? 'unknown'
          flags.push(
            flag(
              'token2022-transfer-hook',
              'Transfer hook active (Token-2022)',
              'yellow',
              program,
              'no transfer hook',
              'Every transfer calls this hook program — that program can reject transfers, including sells.',
              rpcSrc,
            ),
          )
        } else if (ext.type === 1) {
          const maxBps =
            typeof ext.detail?.maxFeeBps === 'number'
              ? ext.detail.maxFeeBps
              : null
          flags.push(
            flag(
              'token2022-transfer-fee',
              'Transfer fee active (Token-2022)',
              'yellow',
              maxBps !== null
                ? `max fee ${maxBps.toLocaleString('en-US')} bps (${(maxBps / 100).toLocaleString('en-US', { maximumFractionDigits: 2 })}%)`
                : 'fee active (amount unreadable)',
              'no transfer fee',
              'Every transfer is charged a fee up to that cap; the fee authority can change the rate within the cap.',
              rpcSrc,
            ),
          )
        } else if (ext.type === 9) {
          flags.push(
            flag(
              'token2022-non-transferable',
              'Token is non-transferable (Token-2022)',
              'red',
              'non-transferable',
              'token is transferable',
              'Tokens from this mint cannot move between wallets — selling on a DEX is not possible.',
              rpcSrc,
            ),
          )
        } else if (
          ext.type === 6 &&
          (ext.detail?.state as string | undefined) === 'frozen'
        ) {
          flags.push(
            flag(
              'token2022-default-frozen',
              'New accounts start frozen (Token-2022)',
              'red',
              'default account state: frozen',
              'default account state is not frozen',
              'New token accounts from this mint start frozen — holders cannot transfer until their account is thawed.',
              rpcSrc,
            ),
          )
        } else if (ext.type === 3) {
          const authority =
            (ext.detail?.authority as string | undefined) ?? 'unknown'
          flags.push(
            flag(
              'token2022-mint-close',
              'Mint close authority active (Token-2022)',
              'yellow',
              authority,
              'no mint close authority',
              'The mint close authority holder can close the mint account (not holder accounts) — the risk to holders is small, but it is still recorded.',
              rpcSrc,
            ),
          )
        }
      }
    } else if (rpcCheck.status !== 'ok') {
      flags.push(
        flag(
          'rpc-check',
          'Onchain verification (RPC): unavailable',
          'unknown',
          'unavailable',
          '—',
          rpcCheck.reason ??
            'The onchain check could not be performed — the authorities shown come from CoinGecko alone, without a chain cross-check.',
          rpcSrc,
        ),
      )
    }
  }

  // --- Pool / market flags ---------------------------------------------------
  const topPool = bundle.pools[0]
  if (!topPool) {
    flags.push(
      flag(
        'low-liquidity',
        'Top pool liquidity: unavailable',
        'unknown',
        'unavailable',
        '—',
        'No pool data — liquidity cannot be assessed.',
        poolsSrc,
      ),
    )
    flags.push(
      flag(
        'pool-age',
        'Pool age: unavailable',
        'unknown',
        'unavailable',
        '—',
        'No pool data — pool age cannot be assessed.',
        poolsSrc,
      ),
    )
  } else {
    if (topPool.reserveUsd === null) {
      flags.push(
        flag(
          'low-liquidity',
          'Top pool liquidity: unavailable',
          'unknown',
          'unavailable',
          '—',
          'Pool reserve is not reported by the API.',
          poolsSrc,
        ),
      )
    } else if (topPool.reserveUsd < 10_000) {
      flags.push(
        flag(
          'low-liquidity',
          'Top pool liquidity low',
          'red',
          fmtUsd(topPool.reserveUsd),
          'pool #1 reserve < $10,000',
          'Pool reserve is very small; slippage can be large and liquidity can be pulled quickly. Reserve is the pool\'s reserve value, not a guarantee of liquidity depth for any given trade.',
          poolsSrc,
        ),
      )
    }

    if (topPool.poolCreatedAt === null) {
      flags.push(
        flag(
          'pool-age',
          'Pool age: unavailable',
          'unknown',
          'unavailable',
          '—',
          'Pool creation date is not reported by the API.',
          poolsSrc,
        ),
      )
    } else {
      const ageMs = Date.now() - Date.parse(topPool.poolCreatedAt)
      if (!Number.isNaN(ageMs) && ageMs < 7 * MS_PER_DAY) {
        const ageDays = Math.max(0, ageMs / MS_PER_DAY)
        flags.push(
          flag(
            'pool-age',
            'Pool is still very new',
            'yellow',
            `${ageDays.toLocaleString('en-US', { maximumFractionDigits: 1 })} days`,
            'pool age < 7 days',
            'A new pool is untested; liquidity and price can change quickly.',
            poolsSrc,
          ),
        )
      }
    }
  }

  // 24h volume (token level, M1).
  const volume24h = bundle.market?.volume24hUsd ?? null
  if (volume24h === null) {
    flags.push(
      flag(
        'low-volume',
        '24h volume: unavailable',
        'unknown',
        'unavailable',
        '—',
        '24h volume is not reported by the API.',
        marketSrc,
      ),
    )
  } else if (volume24h < 10_000) {
    flags.push(
      flag(
        'low-volume',
        '24h volume low',
        'yellow',
        fmtUsd(volume24h),
        'volume_usd.h24 < $10,000',
        'Daily volume is small — the price can move sharply on a few trades.',
        marketSrc,
      ),
    )
  }

  // --- Sell Watch flags (only when a diff actually ran and found sales) -----
  if (sellWatch && sellWatch.status === 'ok') {
    const bigEvents = sellWatch.events.filter((e) => e.size === 'large')
    const swSrc = sourceIdFor(bundle, 'holders')
    if (bigEvents.length > 0) {
      flags.push(
        flag(
          'sell-big',
          'Large top-holder selling — indication',
          'yellow',
          `${bigEvents.length} wallet${bigEvents.length === 1 ? '' : 's'} selling large`,
          'decrease ≥ 25% of wallet balance OR ≥ 5% of pool reserve',
          'Indication of selling, not certainty — a balance decrease can also be a transfer between own wallets, a wallet migration, or a move to custody/an exchange.',
          swSrc,
        ),
      )
    }
    if (sellWatch.coordinated) {
      flags.push(
        flag(
          'sell-coordinated',
          'Coordinated top-holder selling — indication',
          'red',
          `${sellWatch.sellingWallets} wallets selling in one window`,
          '≥ 3 top-10 wallets selling in the same window',
          'Indication of selling, not certainty — several wallets may belong to the same party or move for the same reason.',
          swSrc,
        ),
      )
    }
    if (sellWatch.totalBig) {
      const observed =
        sellWatch.totalDecreasePctOfTop10 !== null
          ? `total decrease ${fmtPct(sellWatch.totalDecreasePctOfTop10)} of top-10 holdings`
          : sellWatch.totalDecreasePctOfReserve !== null
            ? `total decrease ${fmtPct(sellWatch.totalDecreasePctOfReserve)} of pool reserve`
            : 'large total decrease'
      flags.push(
        flag(
          'sell-total',
          'Large total top-10 decrease — indication',
          'red',
          observed,
          'total decrease ≥ 10% of top-10 holdings OR ≥ 5% of pool reserve',
          'Indication of selling, not certainty — see each event in the Sell Watch section for per-wallet detail.',
          swSrc,
        ),
      )
    }
  }

  return flags
}
