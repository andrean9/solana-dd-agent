/**
 * Local dev server — the SINGLE local mechanism (SPEC §4.2, R4).
 *
 * Express adapter: runs the Vite dev server in middleware mode and mounts the
 * SAME `api/*.ts` handlers that Vercel runs in production, so `npm run dev`
 * serves the frontend and `/api/*` from one command. No `vercel dev`, no
 * second backend implementation.
 *
 * Handlers are written in the Vercel-compatible style (req.query / req.body /
 * res.status(n).json(...)), which Express also supports — one implementation,
 * two runtimes.
 *
 * Phase 0: no `api/` handlers exist yet, so /api/* answers 501 (expected).
 * Handlers land in phases 1+ and are picked up automatically.
 */
import express from 'express'
import { createServer as createViteServer } from 'vite'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const PORT = Number(process.env.PORT ?? 5173)
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const app = express()
app.use(express.json())

app.all('/api/:name', async (req, res) => {
  const name = req.params.name
  const file = path.join(root, 'api', `${name}.ts`)
  if (!/^[a-zA-Z0-9_-]+$/.test(name) || !existsSync(file)) {
    res.status(501).json({ error: `api/${name} not available yet` })
    return
  }
  const mod = await import(file)
  const handler = mod.default ?? mod.handler
  if (typeof handler !== 'function') {
    res.status(500).json({ error: `api/${name} does not export a handler` })
    return
  }
  await handler(req, res)
})

const vite = await createViteServer({
  root,
  server: { middlewareMode: true },
  appType: 'spa',
})
app.use(vite.middlewares)

app.listen(PORT, () => {
  console.log(`dev server: http://localhost:${PORT} (Express adapter)`)
})
