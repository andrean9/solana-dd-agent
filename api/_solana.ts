/**
 * Solana RPC cross-check (SPEC §3.3, Fase 11).
 *
 * The memo's mint/freeze authority used to come from CoinGecko alone
 * (token info I1). This module verifies the SAME fields directly from
 * the chain via the public Solana RPC (`getAccountInfo` on the mint
 * address) and parses Token-2022 extensions. When chain and CoinGecko
 * disagree, the CHAIN wins (see `compareAuthority` + api/_flags.ts) and
 * the disagreement is shown honestly — never hidden.
 *
 * Layouts verified 11 Des 2026 against the program source:
 *   - Mint account (spl_token_interface::state::Mint, LEN 82):
 *     mint_authority COption<Pubkey> [0..36] (u32 tag + 32-byte pubkey),
 *     supply u64 [36..44], decimals u8 [44], is_initialized u8 [45],
 *     freeze_authority COption<Pubkey> [46..82].
 *   - Token-2022 extensions: TLV region starting at byte 82, entries
 *     [type u16 LE][length u16 LE][data]; type numbers from the
 *     ExtensionType enum (docs.rs + @eco-incorp/sauce, verified):
 *     TransferFeeConfig = 1, MintCloseAuthority = 3,
 *     DefaultAccountState = 6, NonTransferable = 9,
 *     PermanentDelegate = 12, TransferHook = 14.
 *
 * The public RPC is slow or unreachable from some networks (from this
 * VM it did not answer within 60 s on 11 Des 2026) — so the check has
 * a short timeout and NEVER blocks the memo: on any failure the memo
 * still issues with the RPC section "tidak tersedia" + the reason.
 */
import {
  Connection,
  PublicKey,
  type AccountInfo,
  type Commitment,
} from '@solana/web3.js'

export const SOLANA_RPC_URL = 'https://api.mainnet-beta.solana.com'
export const TOKEN_PROGRAM_ID =
  'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
export const TOKEN_2022_PROGRAM_ID =
  'TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb'
export const RPC_TIMEOUT_MS = 8000

export class RpcError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'RpcError'
  }
}

/** Minimal connection surface — a real Connection, or a stub in tests. */
export interface RpcConnection {
  getAccountInfo(
    address: PublicKey,
    commitment?: Commitment,
  ): Promise<AccountInfo<Buffer> | null>
}

export interface RpcExtension {
  type: number
  name: string
  /** Structured detail for the extensions the memo flags; null when the
   * extension data is too short to parse (malformed tail). */
  detail: Record<string, unknown> | null
}

export interface RpcMintCheck {
  status: 'ok' | 'unavailable' | 'failed'
  reason: string | null
  program: 'spl-token' | 'token-2022' | null
  /** Null = authority revoked/absent on chain. */
  mintAuthority: string | null
  freezeAuthority: string | null
  extensions: RpcExtension[]
  fetchedAt: string
}

export interface ParsedMint {
  mintAuthority: string | null
  freezeAuthority: string | null
  supply: bigint
  decimals: number
  extensions: RpcExtension[]
}

const EXTENSION_NAMES: Record<number, string> = {
  0: 'Uninitialized',
  1: 'TransferFeeConfig',
  2: 'TransferFeeAmount',
  3: 'MintCloseAuthority',
  4: 'ConfidentialTransferMint',
  5: 'ConfidentialTransferAccount',
  6: 'DefaultAccountState',
  7: 'ImmutableOwner',
  8: 'MemoTransfer',
  9: 'NonTransferable',
  10: 'InterestBearingConfig',
  11: 'CpiGuard',
  12: 'PermanentDelegate',
  13: 'NonTransferableAccount',
  14: 'TransferHook',
  15: 'TransferHookAccount',
  16: 'ConfidentialTransferFeeConfig',
  17: 'ConfidentialTransferFeeAmount',
  18: 'MetadataPointer',
  19: 'TokenMetadata',
  20: 'GroupPointer',
  21: 'TokenGroup',
  22: 'GroupMemberPointer',
  23: 'TokenGroupMember',
  24: 'ConfidentialMintBurn',
}

function pubkeyHex(data: Uint8Array, off: number): string {
  return new PublicKey(data.subarray(off, off + 32)).toBase58()
}

function isZeroPubkey(data: Uint8Array, off: number): boolean {
  for (let i = off; i < off + 32; i++) {
    if (data[i] !== 0) return false
  }
  return true
}

/** Read a COption<Pubkey> (u32 tag + 32-byte pubkey) at `off`. Returns
 * `undefined` when the tag is neither 0 nor 1 (malformed data). */
function readCOptionKey(
  view: DataView,
  data: Uint8Array,
  off: number,
): string | null | undefined {
  const tag = view.getUint32(off, true)
  if (tag === 0) return null
  if (tag === 1) return pubkeyHex(data, off + 4)
  return undefined
}

/**
 * Parse one TransferFeeConfig extension body (108 bytes):
 * config authority (32) | withdraw authority (32) | withheld u64 (8) |
 * older fee {epoch u64, max fee u64, bps u16} (18) | newer fee (18).
 */
function parseTransferFeeConfig(
  data: Uint8Array,
  off: number,
): Record<string, unknown> | null {
  if (data.length - off < 108) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const olderBps = view.getUint16(off + 88, true)
  const newerBps = view.getUint16(off + 106, true)
  return {
    transferFeeConfigAuthority: pubkeyHex(data, off),
    withdrawWithheldAuthority: pubkeyHex(data, off + 32),
    withheldAmount: view.getBigUint64(off + 64, true).toString(),
    olderFeeBps: olderBps,
    newerFeeBps: newerBps,
    // The fee in effect depends on the current epoch; report the
    // ceiling (max of the two schedules) so the flag never understates it.
    maxFeeBps: Math.max(olderBps, newerBps),
  }
}

function parseTransferHook(
  data: Uint8Array,
  off: number,
): Record<string, unknown> | null {
  if (data.length - off < 64) return null
  return {
    authority: isZeroPubkey(data, off) ? null : pubkeyHex(data, off),
    programId: pubkeyHex(data, off + 32),
  }
}

function parseExtensionDetail(
  type: number,
  data: Uint8Array,
  off: number,
  length: number,
): Record<string, unknown> | null {
  switch (type) {
    case 1:
      return parseTransferFeeConfig(data, off)
    case 3:
      return length >= 32 ? { authority: pubkeyHex(data, off) } : null
    case 6: {
      if (length < 1) return null
      const state = data[off]
      return {
        state:
          state === 0
            ? 'uninitialized'
            : state === 1
              ? 'initialized'
              : state === 2
                ? 'frozen'
                : `unknown(${state})`,
      }
    }
    case 9:
      return {}
    case 12:
      return length >= 32 ? { delegate: pubkeyHex(data, off) } : null
    case 14:
      return parseTransferHook(data, off)
    default:
      return null
  }
}

/**
 * Parse raw mint account bytes (pure — no network). Returns null when
 * the data is shorter than the 82-byte Mint struct or a COption tag is
 * invalid. A truncated TLV tail stops extension parsing (the base
 * fields are still returned); unknown extension types are kept with
 * their type number and a null detail.
 */
export function parseMintAccountData(data: Uint8Array): ParsedMint | null {
  if (data.length < 82) return null
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const mintAuthority = readCOptionKey(view, data, 0)
  const freezeAuthority = readCOptionKey(view, data, 46)
  if (mintAuthority === undefined || freezeAuthority === undefined) {
    return null
  }
  const extensions: RpcExtension[] = []
  let off = 82
  while (off + 4 <= data.length) {
    const type = view.getUint16(off, true)
    const length = view.getUint16(off + 2, true)
    // Zero-filled padding after the last extension.
    if (type === 0 && length === 0) break
    // Truncated tail — stop, keep what parsed so far.
    if (off + 4 + length > data.length) break
    extensions.push({
      type,
      name: EXTENSION_NAMES[type] ?? `Ekstensi ${type}`,
      detail: parseExtensionDetail(type, data, off + 4, length),
    })
    off += 4 + length
  }
  return {
    mintAuthority,
    freezeAuthority,
    supply: view.getBigUint64(36, true),
    decimals: data[44],
    extensions,
  }
}

/**
 * Compare one authority between CoinGecko and the chain. CoinGecko
 * reports "no" (revoked), an address (active), or null (unknown).
 * `match` is null when CoinGecko did not report the authority — there
 * is nothing to compare against, and that is not a disagreement.
 */
export interface AuthorityComparison {
  /** CoinGecko value, normalised: "no" → null (revoked), null → unknown. */
  cg: string | null | undefined
  chain: string | null
  match: boolean | null
}

export function compareAuthority(
  cgAuthority: string | null,
  chainAuthority: string | null,
): AuthorityComparison {
  const cg =
    cgAuthority === null
      ? undefined
      : cgAuthority === 'no'
        ? null
        : cgAuthority
  return {
    cg,
    chain: chainAuthority,
    match: cg === undefined ? null : cg === chainAuthority,
  }
}

/**
 * Verify a mint against the chain. Returns a check object for semantic
 * outcomes (account missing / not a token mint / malformed data) and
 * THROWS RpcError on transport failure (timeout, network) so the caller
 * can record the call as failed in the Sources panel.
 */
export async function checkMintOnChain(
  mint: string,
  connection?: RpcConnection,
  timeoutMs: number = RPC_TIMEOUT_MS,
): Promise<RpcMintCheck> {
  let pubkey: PublicKey
  try {
    pubkey = new PublicKey(mint)
  } catch {
    throw new RpcError('Alamat mint Solana tidak valid.')
  }
  const conn: RpcConnection =
    connection ?? new Connection(SOLANA_RPC_URL, 'confirmed')
  let timer: ReturnType<typeof setTimeout> | undefined
  let info: AccountInfo<Buffer> | null
  try {
    info = await Promise.race([
      conn.getAccountInfo(pubkey, 'confirmed'),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new RpcError(
                `RPC Solana tidak menjawab dalam ${timeoutMs / 1000} detik.`,
              ),
            ),
          timeoutMs,
        )
      }),
    ])
  } catch (err) {
    if (err instanceof RpcError) throw err
    throw new RpcError(
      `RPC Solana gagal: ${err instanceof Error ? err.message : 'unknown'}`,
    )
  } finally {
    if (timer !== undefined) clearTimeout(timer)
  }
  const fetchedAt = new Date().toISOString()
  const empty = {
    program: null as RpcMintCheck['program'],
    mintAuthority: null,
    freezeAuthority: null,
    extensions: [] as RpcExtension[],
    fetchedAt,
  }
  if (info === null) {
    return {
      ...empty,
      status: 'unavailable',
      reason: 'Akun mint tidak ditemukan di chain Solana.',
    }
  }
  const owner = info.owner.toBase58()
  const program: RpcMintCheck['program'] =
    owner === TOKEN_2022_PROGRAM_ID
      ? 'token-2022'
      : owner === TOKEN_PROGRAM_ID
        ? 'spl-token'
        : null
  if (program === null) {
    return {
      ...empty,
      status: 'unavailable',
      reason: 'Akun mint bukan akun token (owner bukan program token Solana).',
    }
  }
  const parsed = parseMintAccountData(info.data)
  if (parsed === null) {
    return {
      ...empty,
      status: 'failed',
      reason: 'Data akun mint tidak valid (terlalu pendek atau rusak).',
    }
  }
  return {
    status: 'ok',
    reason: null,
    program,
    mintAuthority: parsed.mintAuthority,
    freezeAuthority: parsed.freezeAuthority,
    extensions: parsed.extensions,
    fetchedAt,
  }
}
