/**
 * Deterministic risk engine (SPEC §5.3, Fase 3).
 *
 * Every flag is computed by CODE from the fetched data — never by the LLM.
 * Thresholds are product rules (listed in SPEC §5.3 and in README), not
 * industry standards; judges may disagree with a threshold, but the
 * computation must be honest.
 *
 * Honesty rules (SPEC §5.3, mandatory):
 *   - Null = unknown, never 0. When the value that decides a flag is null,
 *     the flag is emitted with status 'unknown' and observed 'tidak
 *     tersedia' — never green, never 0.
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
  return `${v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}%`
}

function fmtUsd(v: number): string {
  if (v >= 1_000_000_000) {
    return `$${(v / 1_000_000_000).toLocaleString('id-ID', { maximumFractionDigits: 2 })} miliar`
  }
  if (v >= 1_000_000) {
    return `$${(v / 1_000_000).toLocaleString('id-ID', { maximumFractionDigits: 1 })} jt`
  }
  return `$${v.toLocaleString('id-ID', { maximumFractionDigits: 2 })}`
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

  // --- Effective authorities: the chain wins (SPEC §3.3, Fase 11). --------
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
    ? 'menurut data onchain (RPC Solana)'
    : 'menurut CoinGecko'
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
        'Data identitas token tidak tersedia',
        'unknown',
        'tidak tersedia',
        '—',
        'Bendera keamanan (mint/freeze authority, honeypot, konsentrasi holder, GT Score) tidak dapat dihitung karena data identitas gagal diambil. Memo tetap terbit; bagian keamanan menampilkan alasannya.',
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
          'Mint authority: status tidak diketahui',
          'unknown',
          'tidak tersedia',
          '—',
          'Status mint authority tidak dilaporkan API — tidak dapat dipastikan apakah mint masih bisa dilakukan.',
          infoSrc,
        ),
      )
    } else if (effMint !== null) {
      flags.push(
        flag(
          'mint-authority',
          'Mint authority masih aktif',
          'red',
          effMint,
          'mint_authority = "no"',
          `Pemegang mint authority masih bisa mencetak token baru. Alamat yang ditampilkan adalah alamat authority ${authorityOrigin}.`,
          infoSrc,
        ),
      )
    }

    // Freeze authority: same shape as mint authority.
    if (effFreeze === undefined) {
      flags.push(
        flag(
          'freeze-authority',
          'Freeze authority: status tidak diketahui',
          'unknown',
          'tidak tersedia',
          '—',
          'Status freeze authority tidak dilaporkan API — tidak dapat dipastikan apakah akun holder masih bisa dibekukan.',
          infoSrc,
        ),
      )
    } else if (effFreeze !== null) {
      flags.push(
        flag(
          'freeze-authority',
          'Freeze authority masih aktif',
          'red',
          effFreeze,
          'freeze_authority = "no"',
          `Pemegang freeze authority masih bisa membekukan akun holder token ini. Alamat yang ditampilkan adalah alamat authority ${authorityOrigin}.`,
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
          'Honeypot terdeteksi',
          'red',
          'ya',
          'is_honeypot = true',
          'Token dilaporkan sebagai honeypot oleh data keamanan — penjualan kemungkinan tidak bisa dilakukan.',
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
          'Status honeypot tidak diketahui — ini bukan vonis aman dan bukan vonis berbahaya; dilaporkan apa adanya.',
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
          'Konsentrasi top-10: tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          'Distribusi holder tidak dilaporkan API — konsentrasi top-10 tidak dapat dinilai.',
          infoSrc,
        ),
      )
    } else if (top10 > 70) {
      flags.push(
        flag(
          'top10-concentration',
          'Konsentrasi top-10 holder sangat tinggi',
          'red',
          fmtPct(top10),
          'top_10 > 70%',
          'Top-10 memegang sebagian besar suplai. Angka ini mencakup alamat berlabel dan tidak otomatis berarti semuanya di tangan investor independen.',
          infoSrc,
        ),
      )
    } else if (top10 >= 50) {
      flags.push(
        flag(
          'top10-concentration',
          'Konsentrasi top-10 holder tinggi',
          'yellow',
          fmtPct(top10),
          '50% ≤ top_10 ≤ 70%',
          'Top-10 memegang setengah atau lebih suplai. Periksa label tiap holder — sebagian alamat berlabel bisa milik tim/vesting, tetapi label bukan bukti kepemilikan.',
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
          'Developer holding: tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          'Persentase kepemilikan developer tidak dilaporkan API.',
          infoSrc,
        ),
      )
    } else if (dev > 10) {
      flags.push(
        flag(
          'dev-holding',
          'Developer holding tinggi',
          'yellow',
          fmtPct(dev),
          'developer_holding > 10%',
          'Developer memegang sebagian besar suplai; penjualan developer dapat menekan harga.',
          infoSrc,
        ),
      )
    }

    // Launchpad graduation.
    if (identity.launchpadCompleted === false) {
      flags.push(
        flag(
          'launchpad',
          'Token belum graduasi launchpad',
          'yellow',
          'belum graduasi',
          'launchpad_details.completed = true',
          'Token masih dalam tahap launchpad; likuiditas dan distribusi bisa berubah saat graduasi.',
          infoSrc,
        ),
      )
    } else if (identity.launchpadCompleted === null) {
      flags.push(
        flag(
          'launchpad',
          'Status launchpad: tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          'Data launchpad tidak dilaporkan API.',
          infoSrc,
        ),
      )
    }

    // GT Score.
    if (identity.gtScore === null) {
      flags.push(
        flag(
          'gt-score',
          'GT Score: tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          'GT Score tidak dilaporkan API.',
          infoSrc,
        ),
      )
    } else if (identity.gtScore < 50) {
      flags.push(
        flag(
          'gt-score',
          'GT Score rendah',
          'yellow',
          identity.gtScore.toLocaleString('id-ID', { maximumFractionDigits: 2 }),
          'gt_score < 50',
          'GT Score adalah skor CoinGecko, bukan audit keamanan. Skor rendah menandakan likuiditas/aktivitas/kepercayaan yang lemah menurut metrik CoinGecko.',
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
          'Kontrol mint/freeze dicabut',
          'green',
          'mint: tidak ada, freeze: tidak ada',
          'mint_authority = "no" dan freeze_authority = "no"',
          rpcOk
            ? 'Label positif, BUKAN vonis "token aman": otoritas terverifikasi langsung dari chain (RPC Solana); tidak membuktikan bebas risiko lain, likuiditas aman, atau holder tidak terkonsentrasi.'
            : 'Label positif, BUKAN vonis "token aman": tidak membuktikan bebas risiko lain, likuiditas aman, atau holder tidak terkonsentrasi.',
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
          'terverifikasi',
          'gt_verified = true',
          'Token terverifikasi oleh CoinGecko. Verifikasi bukan audit keamanan.',
          infoSrc,
        ),
      )
    } else if (identity.gtVerified === null) {
      flags.push(
        flag(
          'gt-verified',
          'GT Verified: tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          'Status verifikasi CoinGecko tidak dilaporkan API.',
          infoSrc,
        ),
      )
    }
  }

  // --- RPC cross-check + Token-2022 extensions (SPEC §3.3, Fase 11) -----
  if (rpcCheck !== undefined && rpcCheck !== null) {
    if (rpcCheck.status === 'ok' && identity) {
      const mintCmp = compareAuthority(identity.mintAuthority, rpcCheck.mintAuthority)
      const freezeCmp = compareAuthority(identity.freezeAuthority, rpcCheck.freezeAuthority)
      const fmtAuth = (v: string | null | undefined): string =>
        v === undefined ? 'tidak dilaporkan' : v === null ? 'dicabut' : v
      if (mintCmp.match === false) {
        flags.push(
          flag(
            'rpc-mint-mismatch',
            'Mint authority di chain berbeda dari CoinGecko',
            'red',
            `CoinGecko: ${fmtAuth(mintCmp.cg)}; chain: ${fmtAuth(mintCmp.chain)}`,
            'chain = CoinGecko',
            'Chain dipakai sebagai sumber kebenaran — otoritas yang ditampilkan di memo adalah versi chain. Perbedaan ini bisa berarti data CoinGecko kedaluwarsa atau token berubah setelah data diambil.',
            rpcSrc,
          ),
        )
      }
      if (freezeCmp.match === false) {
        flags.push(
          flag(
            'rpc-freeze-mismatch',
            'Freeze authority di chain berbeda dari CoinGecko',
            'red',
            `CoinGecko: ${fmtAuth(freezeCmp.cg)}; chain: ${fmtAuth(freezeCmp.chain)}`,
            'chain = CoinGecko',
            'Chain dipakai sebagai sumber kebenaran — otoritas yang ditampilkan di memo adalah versi chain. Perbedaan ini bisa berarti data CoinGecko kedaluwarsa atau token berubah setelah data diambil.',
            rpcSrc,
          ),
        )
      }
      if (mintCmp.match === true && freezeCmp.match === true) {
        flags.push(
          flag(
            'rpc-verified',
            'Otoritas terverifikasi via RPC Solana',
            'green',
            'mint + freeze sesuai CoinGecko',
            'chain = CoinGecko',
            'Mint dan freeze authority yang dilaporkan CoinGecko cocok dengan data akun mint di chain.',
            rpcSrc,
          ),
        )
      }
      for (const ext of rpcCheck.extensions) {
        if (ext.type === 12) {
          const delegate =
            (ext.detail?.delegate as string | undefined) ?? 'tidak diketahui'
          flags.push(
            flag(
              'token2022-permanent-delegate',
              'Permanent delegate aktif (Token-2022)',
              'red',
              delegate,
              'tidak ada permanent delegate',
              'Permanent delegate bisa memindahkan atau membakar token dari dompet holder mana pun, dan tidak bisa dicabut selama mint ada.',
              rpcSrc,
            ),
          )
        } else if (ext.type === 14) {
          const program =
            (ext.detail?.programId as string | undefined) ?? 'tidak diketahui'
          flags.push(
            flag(
              'token2022-transfer-hook',
              'Transfer hook aktif (Token-2022)',
              'yellow',
              program,
              'tidak ada transfer hook',
              'Setiap transfer memanggil program hook ini — program itu bisa menolak transfer, termasuk penjualan.',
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
              'Transfer fee aktif (Token-2022)',
              'yellow',
              maxBps !== null
                ? `fee maks ${maxBps.toLocaleString('id-ID')} bps (${(maxBps / 100).toLocaleString('id-ID', { maximumFractionDigits: 2 })}%)`
                : 'fee aktif (besaran tidak terbaca)',
              'tidak ada transfer fee',
              'Setiap transfer dipotong fee sampai batas itu; fee authority bisa mengubah tarif di dalam batas.',
              rpcSrc,
            ),
          )
        } else if (ext.type === 9) {
          flags.push(
            flag(
              'token2022-non-transferable',
              'Token tidak dapat ditransfer (Token-2022)',
              'red',
              'non-transferable',
              'token dapat ditransfer',
              'Token dari mint ini tidak bisa dipindahkan antar-dompet — penjualan di DEX tidak dimungkinkan.',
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
              'Akun baru berstatus frozen (Token-2022)',
              'red',
              'default account state: frozen',
              'default account state bukan frozen',
              'Akun token baru dari mint ini mulai dalam keadaan frozen — holder tidak bisa transfer sampai akunnya dicairkan.',
              rpcSrc,
            ),
          )
        } else if (ext.type === 3) {
          const authority =
            (ext.detail?.authority as string | undefined) ?? 'tidak diketahui'
          flags.push(
            flag(
              'token2022-mint-close',
              'Mint close authority aktif (Token-2022)',
              'yellow',
              authority,
              'tidak ada mint close authority',
              'Pemegang mint close authority bisa menutup akun mint (bukan akun holder) — risikonya kecil untuk holder, tetapi tetap dicatat.',
              rpcSrc,
            ),
          )
        }
      }
    } else if (rpcCheck.status !== 'ok') {
      flags.push(
        flag(
          'rpc-check',
          'Verifikasi onchain (RPC): tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          rpcCheck.reason ??
            'Pemeriksaan onchain tidak dapat dilakukan — otoritas yang ditampilkan berasal dari CoinGecko saja, tanpa cross-check chain.',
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
        'Likuiditas pool teratas: tidak tersedia',
        'unknown',
        'tidak tersedia',
        '—',
        'Tidak ada data pool — likuiditas tidak dapat dinilai.',
        poolsSrc,
      ),
    )
    flags.push(
      flag(
        'pool-age',
        'Umur pool: tidak tersedia',
        'unknown',
        'tidak tersedia',
        '—',
        'Tidak ada data pool — umur pool tidak dapat dinilai.',
        poolsSrc,
      ),
    )
  } else {
    if (topPool.reserveUsd === null) {
      flags.push(
        flag(
          'low-liquidity',
          'Likuiditas pool teratas: tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          'Reserve pool tidak dilaporkan API.',
          poolsSrc,
        ),
      )
    } else if (topPool.reserveUsd < 10_000) {
      flags.push(
        flag(
          'low-liquidity',
          'Likuiditas pool teratas rendah',
          'red',
          fmtUsd(topPool.reserveUsd),
          'reserve pool #1 < $10.000',
          'Reserve pool sangat kecil; slippage bisa besar dan likuiditas bisa ditarik dengan cepat. Reserve adalah nilai cadangan pool, bukan jaminan kedalaman likuiditas untuk transaksi tertentu.',
          poolsSrc,
        ),
      )
    }

    if (topPool.poolCreatedAt === null) {
      flags.push(
        flag(
          'pool-age',
          'Umur pool: tidak tersedia',
          'unknown',
          'tidak tersedia',
          '—',
          'Tanggal pembuatan pool tidak dilaporkan API.',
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
            'Pool masih sangat baru',
            'yellow',
            `${ageDays.toLocaleString('id-ID', { maximumFractionDigits: 1 })} hari`,
            'umur pool < 7 hari',
            'Pool baru belum teruji; likuiditas dan harga bisa berubah cepat.',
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
        'Volume 24 jam: tidak tersedia',
        'unknown',
        'tidak tersedia',
        '—',
        'Volume 24 jam tidak dilaporkan API.',
        marketSrc,
      ),
    )
  } else if (volume24h < 10_000) {
    flags.push(
      flag(
        'low-volume',
        'Volume 24 jam rendah',
        'yellow',
        fmtUsd(volume24h),
        'volume_usd.h24 < $10.000',
        'Volume harian kecil — harga bisa bergerak tajam dari sedikit transaksi.',
        marketSrc,
      ),
    )
  }

  // --- Sell Watch flags (only when a diff actually ran and found sales) -----
  if (sellWatch && sellWatch.status === 'ok') {
    const bigEvents = sellWatch.events.filter((e) => e.size === 'besar')
    const swSrc = sourceIdFor(bundle, 'holders')
    if (bigEvents.length > 0) {
      flags.push(
        flag(
          'sell-big',
          'Penjualan top holder besar — indikasi',
          'yellow',
          `${bigEvents.length} dompet menjual besar`,
          'penurunan ≥ 25% saldo dompet ATAU ≥ 5% pool reserve',
          'Indikasi penjualan, bukan kepastian — penurunan saldo bisa juga transfer antar-dompet sendiri, migrasi wallet, atau pemindahan ke custody/exchange.',
          swSrc,
        ),
      )
    }
    if (sellWatch.coordinated) {
      flags.push(
        flag(
          'sell-coordinated',
          'Penjualan top holder terkoordinasi — indikasi',
          'red',
          `${sellWatch.sellingWallets} dompet menjual dalam satu jendela`,
          '≥ 3 dompet top-10 menjual dalam jendela yang sama',
          'Indikasi penjualan, bukan kepastian — beberapa dompet bisa milik pihak yang sama atau bergerak karena alasan yang sama.',
          swSrc,
        ),
      )
    }
    if (sellWatch.totalBig) {
      const observed =
        sellWatch.totalDecreasePctOfTop10 !== null
          ? `total penurunan ${fmtPct(sellWatch.totalDecreasePctOfTop10)} dari kepemilikan top-10`
          : sellWatch.totalDecreasePctOfReserve !== null
            ? `total penurunan ${fmtPct(sellWatch.totalDecreasePctOfReserve)} dari pool reserve`
            : 'total penurunan besar'
      flags.push(
        flag(
          'sell-total',
          'Total penurunan top-10 besar — indikasi',
          'red',
          observed,
          'total penurunan ≥ 10% kepemilikan top-10 ATAU ≥ 5% pool reserve',
          'Indikasi penjualan, bukan kepastian — lihat tiap event di bagian Sell Watch untuk detail per dompet.',
          swSrc,
        ),
      )
    }
  }

  return flags
}
