import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import { SCHEMA, spaceName, syncRequest, type Author, type SyncResponse } from '@seedmancer/core'
import { createMcp } from './mcp.ts'
import type { Store } from './store.ts'
import type { TriliumJob } from './trilium/job.ts'

export function createApp(store: Store, trilium?: TriliumJob) {
  const app = new Hono<{ Variables: { author: Author } }>()

  app.use(
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'none'"],
      },
    }),
  )

  app.get('/api/health', (c) => c.json({ ok: true }))

  const authorOf = (header: string | undefined) => {
    const token = header?.match(/^Bearer (\S+)$/i)?.[1]
    return token ? store.authorOf(token) : null
  }

  // Les IA n'ont que cette porte. La clé de l'utilisateur n'y est pas acceptée : elle ouvrirait tous les espaces.
  const mcp = createMcp(store)
  app.all('/mcp', bodyLimit({ maxSize: 1_000_000 }), async (c) => {
    const author = authorOf(c.req.header('authorization'))
    if (!author) return c.json({ error: 'unauthorized' }, 401)
    if (author.kind !== 'ai' || !author.project) return c.json({ error: 'forbidden' }, 403)
    return mcp(c.req.raw, { ...author, project: author.project })
  })

  app.use('/api/*', async (c, next) => {
    const author = authorOf(c.req.header('authorization'))
    if (!author) return c.json({ error: 'unauthorized' }, 401)
    c.set('author', author)
    await next()
  })

  app.get('/api/me', (c) => c.json(c.var.author))

  // La suite donne accès à toutes les notes : elle est réservée à l'utilisateur.
  // Les agents IA passent par MCP, avec des droits limités à leur espace.
  app.use('/api/*', async (c, next) => {
    if (c.var.author.kind !== 'user') return c.json({ error: 'forbidden' }, 403)
    await next()
  })

  app.post('/api/sync', bodyLimit({ maxSize: 50_000_000 }), async (c) => {
    const raw = (await c.req.json().catch(() => null)) as { schema?: unknown } | null
    if (raw && raw.schema !== SCHEMA) return c.json({ error: 'outdated' }, 426)
    const body = syncRequest.safeParse(raw)
    if (!body.success) return c.json({ error: 'invalid_request' }, 400)
    const { deviceId, generation, cursor, changes } = body.data

    if (store.isRetired(generation)) return c.json<SyncResponse>({ wiped: true, generation: store.generation() })

    if (!store.knows(cursor)) return c.json<SyncResponse>({ reset: true })
    const results = store.push(changes, c.var.author, deviceId)
    return c.json<SyncResponse>({ reset: false, generation: store.generation(), results, ...store.pull(cursor) })
  })

  // L'image arrive avant la note qui la cite : une note n'est jamais créée sans son fichier.
  app.post('/api/files', bodyLimit({ maxSize: 50_000_000 }), async (c) => {
    const bytes = new Uint8Array(await c.req.arrayBuffer())
    if (bytes.length === 0) return c.json({ error: 'invalid_request' }, 400)
    return c.json({ hash: store.putFile(bytes), size: bytes.length }, 201)
  })

  app.get('/api/accesses', (c) => c.json(store.accesses()))
  app.post('/api/accesses', async (c) => {
    const project = spaceName.safeParse(((await c.req.json().catch(() => null)) as { project?: unknown } | null)?.project)
    if (!project.success) return c.json({ error: 'invalid_request' }, 400)
    return c.json({ token: store.addToken({ kind: 'ai', name: 'Claude', project: project.data }) }, 201)
  })
  app.delete('/api/accesses/:id', (c) => (store.revoke(c.req.param('id')) ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404)))

  app.get('/api/files/:hash', (c) => {
    const path = store.filePath(c.req.param('hash'))
    if (!path) return c.json({ error: 'not_found' }, 404)
    // Jamais interprété par le navigateur : c'est l'app qui décide quoi en faire.
    c.header('content-type', 'application/octet-stream')
    c.header('content-disposition', 'attachment')
    c.header('cache-control', 'private, max-age=31536000, immutable')
    return c.body(Readable.toWeb(createReadStream(path)) as ReadableStream)
  })

  app.get('/api/import/trilium', (c) => c.json(trilium?.state() ?? { backups: [], configured: false, running: null, report: null, error: null }))
  app.post('/api/import/trilium', async (c) => {
    const body = (await c.req.json().catch(() => null)) as { backup?: unknown; dryRun?: unknown } | null
    if (typeof body?.backup !== 'string' || typeof body.dryRun !== 'boolean') return c.json({ error: 'invalid_request' }, 400)
    return trilium?.start(body.backup, body.dryRun) ? c.json({ ok: true }, 202) : c.json({ error: 'unavailable' }, 409)
  })

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))
  return app
}
