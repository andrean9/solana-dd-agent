/**
 * Wallet panel (SPEC §3.2 + §2.7, Phase 5 + Phase 7).
 *
 * Read-only wallet connect via @solana/wallet-adapter (Phantom + Solflare).
 * The app only ever reads the connected PUBLIC ADDRESS — it never calls
 * signTransaction, signMessage or sendTransaction, never asks for funds,
 * and never stores a private key or seed phrase.
 *
 * Phase 7: when a wallet is connected AND a token memo is on screen, the
 * panel fetches POST /api/wallet (server-side W1 balances + W2 PnL) and
 * renders the ownership summary via OwnershipView. Disconnect clears the
 * panel (the connected=false branch renders the connect prompt again);
 * the wallet address is sent only to our own /api/wallet endpoint, which
 * forwards it to CoinGecko and never stores it.
 *
 * The fetch state is derived during render from the request key
 * (`address|mint`): a result only renders when its key matches the
 * current wallet + token, so stale responses can never paint. No
 * synchronous setState inside the effect.
 */
import { useEffect, useState } from 'react'
import { useWallet } from '@solana/wallet-adapter-react'
import {
  WalletDisconnectButton,
  WalletMultiButton,
} from '@solana/wallet-adapter-react-ui'
import { shortAddress } from '../lib/format.ts'
import type { WalletResult } from '../../api/wallet.ts'
import { OwnershipView } from './OwnershipView.tsx'

interface FetchState {
  key: string
  result?: WalletResult
  error?: string
}

export function WalletPanel({ mint }: { mint: string | null }) {
  const { publicKey, connected } = useWallet()
  const [fetchState, setFetchState] = useState<FetchState | null>(null)

  const address = connected && publicKey !== null ? publicKey.toBase58() : null
  const requestKey = address !== null && mint !== null ? `${address}|${mint}` : null

  useEffect(() => {
    if (requestKey === null || address === null || mint === null) return
    const key = requestKey
    const controller = new AbortController()
    fetch('/api/wallet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ walletAddress: address, mint }),
      signal: controller.signal,
    })
      .then(async (res) => {
        let data: WalletResult
        try {
          data = (await res.json()) as WalletResult
        } catch {
          setFetchState({
            key,
            error: 'The server returned an unreadable response.',
          })
          return
        }
        setFetchState({ key, result: data })
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setFetchState({
          key,
          error: 'Could not load ownership. Check your connection and try again.',
        })
      })
    return () => {
      controller.abort()
    }
  }, [requestKey, address, mint])

  // Phase derived during render: a fetch result only applies to the
  // wallet + token it was requested for.
  const ownership =
    !connected || address === null
      ? { kind: 'idle' as const }
      : mint === null
        ? { kind: 'no-memo' as const }
        : fetchState !== null && fetchState.key === requestKey && fetchState.result !== undefined
          ? { kind: 'loaded' as const, result: fetchState.result }
          : fetchState !== null && fetchState.key === requestKey && fetchState.error !== undefined
            ? { kind: 'error' as const, message: fetchState.error }
            : { kind: 'loading' as const }

  return (
    <section className="wallet-panel" aria-label="Wallet">
      <h2>Wallet Ownership</h2>
      {connected && publicKey !== null ? (
        <div>
          <p>
            Connected wallet:{' '}
            <a
              href={`https://solscan.io/account/${publicKey.toBase58()}`}
              target="_blank"
              rel="noreferrer"
              title={publicKey.toBase58()}
            >
              {shortAddress(publicKey.toBase58())}
            </a>
          </p>
          <p className="muted small">
            Only the public address is read. This app never asks for a
            signature, a transaction, or funds.
          </p>
          <WalletDisconnectButton />

          {ownership.kind === 'no-memo' && (
            <p className="muted">
              Analyze a token first to see whether you hold it.
            </p>
          )}
          {ownership.kind === 'loading' && (
            <p className="muted" role="status">
              Loading ownership…
            </p>
          )}
          {ownership.kind === 'error' && (
            <p className="muted" role="alert">
              {ownership.message}
            </p>
          )}
          {ownership.kind === 'loaded' &&
            (ownership.result.ok ? (
              <OwnershipView summary={ownership.result.ownership} />
            ) : (
              <p className="muted" role="alert">
                Ownership cannot be shown: {ownership.result.reason}
              </p>
            ))}
        </div>
      ) : (
        <div>
          <p className="muted">
            Connect a Solana wallet (Phantom / Solflare) to see whether you
            hold this token — read-only, no signature.
          </p>
          <WalletMultiButton />
        </div>
      )}
    </section>
  )
}
