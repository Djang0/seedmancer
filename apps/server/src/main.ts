import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createApp } from './app.ts'
import { Store } from './store.ts'
import { TriliumJob } from './trilium/job.ts'

const env = process.env
const dataDir = resolve(env.SEEDMANCER_DATA_DIR ?? 'data')
const webDir = resolve(env.SEEDMANCER_WEB_DIR ?? 'apps/web/dist')
const port = Number(env.PORT ?? 8787)
const hostname = env.HOST ?? '127.0.0.1'
const user = { kind: 'user', name: env.SEEDMANCER_USER ?? 'Moi' } as const

mkdirSync(dataDir, { recursive: true, mode: 0o700 })
const store = new Store(join(dataDir, 'seedmancer.db'))

if (process.argv[2] === 'vider-les-notes') {
  const count = store.wipe()
  store.close()
  console.log(`${count} notes effacées. Les clés d'accès sont gardées. Chaque appareil se videra à sa prochaine synchro.`)
  process.exit(0)
}

if (env.SEEDMANCER_TOKEN) {
  if (env.SEEDMANCER_TOKEN.length < 32) throw new Error('SEEDMANCER_TOKEN doit contenir au moins 32 caractères.')
  store.addToken(user, env.SEEDMANCER_TOKEN)
} else if (!store.hasTokens()) {
  console.log(`\nPremier démarrage. Votre clé d'accès, affichée une seule fois :\n\n  ${store.addToken(user)}\n`)
}

const app = createApp(store, new TriliumJob(store, env.SEEDMANCER_TRILIUM_BACKUPS ?? null, join(dataDir, 'import')))
if (existsSync(join(webDir, 'index.html'))) {
  const index = readFileSync(join(webDir, 'index.html'), 'utf8')
  app.use('*', serveStatic({ root: webDir }))
  app.get('*', (c) => c.html(index))
}

const server = serve({ fetch: app.fetch, port, hostname }, (info) => console.log(`Seedmancer écoute sur http://${hostname}:${info.port}`))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    server.close(() => {
      store.close()
      process.exit(0)
    })
    if ('closeIdleConnections' in server) server.closeIdleConnections()
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
