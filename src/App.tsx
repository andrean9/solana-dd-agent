import { useState } from 'react'
import './App.css'

function App() {
  const [input, setInput] = useState('')

  return (
    <main className="page">
      <header className="header">
        <h1>🔍 Solana Token Due-Diligence Agent</h1>
        <p className="sub">
          Memo berbasis data — tiap angka tertaut ke sumbernya · Data by
          CoinGecko API
        </p>
      </header>

      <section className="input-row">
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ticker atau alamat mint Solana (mis. JUP)"
          aria-label="Ticker atau alamat mint Solana"
        />
        <button type="button" disabled title="Fase 2 — pipeline belum dibangun">
          Analisis
        </button>
      </section>

      <p className="note">
        Fase 0 — skeleton. Contoh cepat: JUP · BONK · RAY. Memo, bendera risiko,
        dan panel Sumber hadir di fase 1–5.
      </p>
      <p className="disclaimer">
        Memo ini berisi informasi, bukan nasihat finansial.
      </p>
    </main>
  )
}

export default App
