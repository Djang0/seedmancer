import { SCHEMA, type SyncRequest, type SyncResponse } from '@seedmancer/core'
import { keptFile } from './files.ts'
import type { LocalStore } from './local.ts'

export type SyncState = 'idle' | 'syncing' | 'offline' | 'unauthorized' | 'outdated' | 'error'
export type Send = (path: string, init: RequestInit) => Promise<Response>

/** Un échange complet : envoie tout, reçoit tout. Peut être coupé et relancé à n'importe quel moment. */
export async function exchange(store: LocalStore, token: string, send: Send = (p, i) => fetch(p, i), kept = keptFile): Promise<SyncState> {
  const deviceId = await store.deviceId()
  let resets = 0
  for (;;) {
    const { cursor, changes, rest, generation } = await store.outgoing()
    const body: SyncRequest = { schema: SCHEMA, deviceId, generation, cursor, changes }
    let response: Response
    let data: SyncResponse
    try {
      response = await send('/api/sync', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      })
      if (response.status === 401 || response.status === 403) return 'unauthorized'
      // L'app et le serveur n'ont pas la même version : rien n'est échangé, rien n'est perdu.
      if (response.status === 426) return 'outdated'
      if (!response.ok) return response.status >= 502 ? 'offline' : 'error'
      data = (await response.json()) as SyncResponse
    } catch {
      return 'offline'
    }
    if ('wiped' in data) {
      if (++resets > 1) return 'error'
      await store.wipe(data.generation)
      continue
    }
    if (data.reset) {
      if (++resets > 1) return 'error'
      // Les fichiers d'abord : le serveur refuse une note dont il n'a pas le fichier.
      if (!(await returnFiles(store, token, send, kept))) return 'offline'
      await store.startOver()
      continue
    }
    await store.receive(data.results, data.changes, data.cursor, data.generation)
    if (!data.more && !rest) return 'idle'
  }
}

/** Rend au serveur les fichiers que l'appareil a gardés. Faux si le réseau a lâché : tout sera repris au prochain essai. */
async function returnFiles(store: LocalStore, token: string, send: Send, kept: typeof keptFile): Promise<boolean> {
  const hashes = new Set((await store.list()).flatMap((n) => (n.meta?.files ?? []).map((f) => f.hash)))
  for (const hash of hashes) {
    const body = await kept(hash)
    if (!body) continue
    try {
      const r = await send('/api/files', { method: 'POST', headers: { 'content-type': 'application/octet-stream', authorization: `Bearer ${token}` }, body })
      if (r.status === 401 || r.status >= 500) return false
    } catch {
      return false
    }
  }
  return true
}

const MAX_WAIT = 4000

export class Syncer {
  state: SyncState = 'idle'
  readonly #store: LocalStore
  readonly #token: () => string | null
  readonly #onState: (state: SyncState) => void
  #running = false
  #again = false
  #timer: ReturnType<typeof setTimeout> | undefined
  #stopped = false
  #since: number | null = null

  constructor(store: LocalStore, token: () => string | null, onState: (state: SyncState) => void) {
    this.#store = store
    this.#token = token
    this.#onState = onState
  }

  start(): () => void {
    const now = () => this.soon(0)
    const visible = () => document.visibilityState === 'visible' && now()
    addEventListener('online', now)
    // Aussi à la mise en arrière-plan : iOS laisse peu de temps avant de suspendre l'app.
    document.addEventListener('visibilitychange', now)
    const poll = setInterval(visible, 5000)
    now()
    return () => {
      this.#stopped = true
      clearTimeout(this.#timer)
      clearInterval(poll)
      removeEventListener('online', now)
      document.removeEventListener('visibilitychange', now)
    }
  }

  /** Attend une pause dans la frappe, mais jamais plus de `MAX_WAIT` : les brouillons sont alors scellés sur le disque. */
  soon(delay = 1200) {
    const now = Date.now()
    this.#since ??= now
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      this.#since = null
      void this.#run()
    }, Math.max(0, Math.min(delay, this.#since + MAX_WAIT - now)))
  }

  async #run() {
    if (this.#running) {
      this.#again = true
      return
    }
    const token = this.#token()
    if (!token || this.#stopped) return
    this.#running = true
    try {
      // Un seul onglet échange à la fois.
      const go = () => exchange(this.#store, token)
      this.#set(await (navigator.locks ? navigator.locks.request('seedmancer-sync', go) : go()))
    } catch (err) {
      console.error(err)
      this.#set('error')
    } finally {
      this.#running = false
      if (this.#again) {
        this.#again = false
        this.soon(0)
      }
    }
  }

  #set(state: SyncState) {
    this.state = state
    if (!this.#stopped) this.#onState(state)
  }
}
