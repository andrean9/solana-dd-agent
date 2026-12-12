/**
 * Solana RPC cross-check (SPEC §3.3, Phase 11).
 *
 * The memo's mint/freeze authority used to come from CoinGecko alone
 * (token info I1). This module verifies the SAME fields directly from
 * the chain via the public Solana RPC (`getAccountInfo` on the mint
 * address) and parses Token-2022 extensions. When chain and CoinGecko
 * disagree, the CHAIN wins (see `compareAuthority` + api/_flags.ts) and
 * the disagreement is shown honestly — never hidden.
 *
 * Layouts verified 11 Dec 2026 against the program source:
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
 * VM it did not answer within 60 s on 11 Dec 2026) — so the check has
 * a short timeout and NEVER blocks the memo: on any failure the memo
 * still issues with the RPC section "unavailable" + the reason.
 *
 * NO @solana/web3.js here, on purpose (Phase 9, 12 Dec 2026): the
 * package is CJS and does a dynamic `require("buffer")`, which crashes
 * the Vercel serverless function at invocation when bundled as ESM
 * (package.json is "type": "module") — proven locally by bundling
 * api/dd.ts with esbuild: `Dynamic require of "buffer" is not
 * supported` from @solana/web3.js/lib/index.cjs.js. The local tsx dev
 * adapter hides this. This module only needs `getAccountInfo` + base58,
 * so both are implemented directly: JSON-RPC over fetch, and a small
 * pure base58 codec below. web3.js stays a browser-only dependency
 * (wallet adapter in src/).
 */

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

/** One account as the cross-check needs it: raw bytes + owner (base58). */
export interface RpcAccountInfo {
  data: Uint8Array
  owner: string
}

/** Minimal connection surface — the fetch transport below, or a stub in tests. */
export interface RpcConnection {
  getAccountInfo(address: string): Promise<RpcAccountInfo | null>
}

const B58_ALPHABET =
  '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** Pure base58 encode (Bitcoin alphabet) — replaces PublicKey.toBase58(). */
export function base58Encode(bytes: Uint8Array): string {
  let zeros = 0
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++
  const digits: number[] = []
  for (let i = zeros; i < bytes.length; i++) {
    let carry = bytes[i]
    for (let j = 0; j < digits.length; j++) {
      carry += digits[j] << 8
      digits[j] = carry % 58
      carry = (carry / 58) | 0
    }
    while (carry > 0) {
      digits.push(carry % 58)
      carry = (carry / 58) | 0
    }
  }
  let out = '1'.repeat(zeros)
  for (let i = digits.length - 1; i >= 0; i--) out += B58_ALPHABET[digits[i]]
  return out
}

/** Pure base58 decode. Null on any non-alphabet character or empty input. */
export function base58Decode(str: string): Uint8Array | null {
  if (str.length === 0) return null
  let zeros = 0
  while (zeros < str.length && str[zeros] === '1') zeros++
  const bytes: number[] = []
  for (let i = zeros; i < str.length; i++) {
    const val = B58_ALPHABET.indexOf(str[i])
    if (val === -1) return null
    let carry = val
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j] * 58
      bytes[j] = carry & 0xff
      carry >>= 8
    }
    while (carry > 0) {
      bytes.push(carry & 0xff)
      carry >>= 8
    }
  }
  const out = new Uint8Array(zeros + bytes.length)
  for (let i = 0; i < bytes.length; i++) {
    out[zeros + i] = bytes[bytes.length - 1 - i]
  }
  return out
}

/** A valid Solana pubkey string decodes to exactly 32 bytes. */
export function isValidPubkey(address: string): boolean {
  const decoded = base58Decode(address)
  return decoded !== null && decoded.length === 32
}

/**
 * Default transport: JSON-RPC `getAccountInfo` over fetch — the same
 * call web3.js Connection made, without the dependency. Throws on
 * HTTP/JSON-RPC error; the caller wraps it as RpcError. The timeout
 * race in checkMintOnChain bounds the wait (the orphaned fetch settles
 * on its own, exactly as the old Connection call did).
 */
async function fetchAccountInfo(
  address: string,
): Promise<RpcAccountInfo | null> {
  const res = await fetch(SOLANA_RPC_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'getAccountInfo',
      params: [address, { encoding: 'base64', commitment: 'confirmed' }],
    }),
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  const json = (await res.json()) as {
    result?: {
      value?: { data?: [string, string]; owner?: string } | null
    }
    error?: { message?: string }
  }
  if (json.error) throw new Error(json.error.message ?? 'RPC error')
  const value = json.result?.value
  if (!value) return null
  const b64 = value.data?.[0] ?? ''
  return {
    data: new Uint8Array(Buffer.from(b64, 'base64')),
    owner: value.owner ?? '',
  }
}

const defaultConnection: RpcConnection = {
  getAccountInfo: fetchAccountInfo,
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
  return base58Encode(data.subarray(off, off + 32))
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
      name: EXTENSION_NAMES[type] ?? `Extension ${type}`,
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
  if (!isValidPubkey(mint)) {
    throw new RpcError('Invalid Solana mint address.')
  }
  const conn: RpcConnection = connection ?? defaultConnection
  let timer: ReturnType<typeof setTimeout> | undefined
  let info: RpcAccountInfo | null
  try {
    info = await Promise.race([
      conn.getAccountInfo(mint),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new RpcError(
                `Solana RPC did not answer within ${timeoutMs / 1000} seconds.`,
              ),
            ),
          timeoutMs,
        )
      }),
    ])
  } catch (err) {
    if (err instanceof RpcError) throw err
    throw new RpcError(
      `Solana RPC failed: ${err instanceof Error ? err.message : 'unknown'}`,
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
      reason: 'Mint account not found on the Solana chain.',
    }
  }
  const owner = info.owner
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
      reason: 'Mint account is not a token account (owner is not a Solana token program).',
    }
  }
  const parsed = parseMintAccountData(info.data)
  if (parsed === null) {
    return {
      ...empty,
      status: 'failed',
      reason: 'Mint account data is invalid (too short or malformed).',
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
