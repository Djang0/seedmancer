import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { secureHeaders } from 'hono/secure-headers'
import { syncRequest, type Author, type SyncResponse } from '@seedmancer/core'
import type { Store } from './store.ts'

export function createApp(store: Store) {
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

  app.use('/api/*', async (c, next) => {
    const token = c.req.header('authorization')?.match(/^Bearer (\S+)$/)?.[1]
    const author = token ? store.authorOf(token) : null
    if (!author) return c.json({ error: 'unauthorized' }, 401)
    c.set('author', author)
    await next()
  })

  app.get('/api/me', (c) => c.json(c.var.author))

  app.post('/api/sync', bodyLimit({ maxSize: 50_000_000 }), async (c) => {
    // La synchro donne accès à toutes les notes : elle est réservée à l'utilisateur.
    // Les agents IA passeront par MCP, avec des droits limités à leur espace.
    if (c.var.author.kind !== 'user') return c.json({ error: 'forbidden' }, 403)
    const body = syncRequest.safeParse(await c.req.json().catch(() => null))
    if (!body.success) return c.json({ error: 'invalid_request' }, 400)
    const { deviceId, cursor, changes } = body.data

    if (!store.knows(cursor)) return c.json<SyncResponse>({ reset: true })
    const results = store.push(changes, c.var.author, deviceId)
    return c.json<SyncResponse>({ reset: false, results, ...store.pull(cursor) })
  })

  app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404))
  return app
}
