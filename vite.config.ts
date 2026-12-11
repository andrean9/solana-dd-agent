import react from '@vitejs/plugin-react'
import { nodePolyfills } from 'vite-plugin-node-polyfills'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    // @solana/wallet-adapter (and its deps) expect Node globals
    // (Buffer, process) — polyfilled for the browser (SPEC §3.2, Fase 5).
    nodePolyfills(),
  ],
})
