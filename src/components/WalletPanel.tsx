/**
 * Wallet panel (SPEC §3.2 + §2.7, Fase 5 + Fase 7).
 *
 * Read-only wallet connect via @solana/wallet-adapter (Phantom + Solflare).
 * The app only ever reads the connected PUBLIC ADDRESS — it never calls
 * signTransaction, signMessage or sendTransaction, never asks for funds,
 * and never stores a private key or seed phrase.
 *
 * Fase 7: when a wallet is connected AND a token memo is on screen, the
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
            error: 'Server mengembalikan respons yang tidak dapat dibaca.',
          })
          return
        }
        setFetchState({ key, result: data })
      })
      .catch((err) => {
        if (err instanceof Error && err.name === 'AbortError') return
        setFetchState({
          key,
          error: 'Tidak dapat memuat kepemilikan. Periksa koneksi lalu coba lagi.',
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
      <h2>Kepemilikan Wallet</h2>
      {connected && publicKey !== null ? (
        <div>
          <p>
            Wallet terhubung:{' '}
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
            Hanya alamat publik yang dibaca. Aplikasi ini tidak pernah meminta
            tanda tangan, transaksi, atau dana.
          </p>
          <WalletDisconnectButton />

          {ownership.kind === 'no-memo' && (
            <p className="muted">
              Analisis token dulu untuk melihat apakah Anda memegang token itu.
            </p>
          )}
          {ownership.kind === 'loading' && (
            <p className="muted" role="status">
              Memuat kepemilikan…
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
                Kepemilikan tidak dapat ditampilkan: {ownership.result.reason}
              </p>
            ))}
        </div>
      ) : (
        <div>
          <p className="muted">
            Hubungkan wallet Solana (Phantom / Solflare) untuk melihat apakah
            Anda memegang token ini — read-only, tanpa tanda tangan.
          </p>
          <WalletMultiButton />
        </div>
      )}
    </section>
  )
}
