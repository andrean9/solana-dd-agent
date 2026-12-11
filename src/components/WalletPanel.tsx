/**
 * Wallet panel (SPEC §3.2, Fase 5).
 *
 * Read-only wallet connect via @solana/wallet-adapter (Phantom + Solflare).
 * The app only ever reads the connected PUBLIC ADDRESS — it never calls
 * signTransaction, signMessage or sendTransaction, never asks for funds,
 * and never stores a private key or seed phrase. The ownership panel
 * (balances via W1) lands in Fase 7; this phase proves the connect itself
 * works without crashing the Vite bundle (polyfills + RPC).
 */
import { useWallet } from '@solana/wallet-adapter-react'
import {
  WalletDisconnectButton,
  WalletMultiButton,
} from '@solana/wallet-adapter-react-ui'
import { shortAddress } from '../lib/format.ts'

export function WalletPanel() {
  const { publicKey, connected } = useWallet()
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
          <p className="muted small">
            Panel "Apakah saya memegang token ini?" (saldo via API) hadir di
            Fase 7.
          </p>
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
