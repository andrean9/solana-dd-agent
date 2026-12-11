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
 * Handlers land in phases 2+ and are picked up automatically; /api/* answers
 * 501 until then (expected). Each request has a 30 s timeout, matching
 * Vercel maxDuration (vercel.json), so a slow handler cannot hang `npm run dev`.
 */
import express from 'express'
import { createServer as createViteServer } from 'vite'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const PORT = Number(process.env.PORT ?? 5173)
// Per-request timeout (dev-only): a slow handler must not hang `npm run dev`.
// 30 s matches Vercel maxDuration in vercel.json.
const REQUEST_TIMEOUT_MS = 30_000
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
  const timer = setTimeout(() => {
    if (!res.headersSent) {
      res.status(504).json({ error: `api/${name} timed out after 30s` })
    }
  }, REQUEST_TIMEOUT_MS)
  try {
    const mod = await import(file)
    const handler = mod.default ?? mod.handler
    if (typeof handler !== 'function') {
      if (!res.headersSent) {
        res.status(500).json({ error: `api/${name} does not export a handler` })
      }
      return
    }
    await handler(req, res)
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: `api/${name} failed` })
    } else {
      console.error(`api/${name} failed after response started:`, err)
    }
  } finally {
    clearTimeout(timer)
  }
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
