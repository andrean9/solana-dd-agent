import { StrictMode, useMemo } from 'react'
import { createRoot } from 'react-dom/client'
import { ConnectionProvider, WalletProvider } from '@solana/wallet-adapter-react'
import { WalletModalProvider } from '@solana/wallet-adapter-react-ui'
import {
  PhantomWalletAdapter,
  SolflareWalletAdapter,
} from '@solana/wallet-adapter-wallets'
import '@solana/wallet-adapter-react-ui/styles.css'
import './index.css'
// Phase 8 QA: App.css holds the whole app layout (page, header, grid,
// panels, dark mode). It was rewritten in Phase 5 but never imported —
// the page rendered unstyled until this import was added.
import './App.css'
import App from './App.tsx'

// Public Solana RPC (SPEC §3.2): read-only connect only — the app never
// sends a transaction, so this endpoint is only used to establish the
// connection context the wallet adapter requires.
const RPC_ENDPOINT = 'https://api.mainnet-beta.solana.com'

function Root() {
  const wallets = useMemo(
    () => [new PhantomWalletAdapter(), new SolflareWalletAdapter()],
    [],
  )
  return (
    <ConnectionProvider endpoint={RPC_ENDPOINT}>
      <WalletProvider wallets={wallets}>
        <WalletModalProvider>
          <App />
        </WalletModalProvider>
      </WalletProvider>
    </ConnectionProvider>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
)
