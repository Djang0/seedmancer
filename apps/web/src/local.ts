import { openDB, type DBSchema, type IDBPDatabase, type IDBPTransaction } from 'idb'
import * as Y from 'yjs'
import { START, fromBase64, openProposals, plainText, replay, spaceOf, titleOf, toBase64, type Author, type Change, type ClientChange, type Cursor, type DocMeta, type PushResult, type RejectReason } from '@seedmancer/core'

/**
 * Copie locale des notes.
 *
 * Une frappe suit toujours ce chemin, chaque étape étant une transaction :
 *   drafts  → enregistrée sur l'appareil, immédiatement
 *   outbox  → regroupée en un changement identifié, prêt à partir
 *   log     → confirmée par le serveur, avec son auteur et son rang
 * Une entrée n'est retirée d'une étape que dans la transaction qui l'inscrit à la suivante.
 */

export type Summary = {
  id: string
  type: string
  space: string
  title: string
  excerpt: string
  createdAt: string
  updatedAt: string
  trashed: boolean
  /** Absent des notes enregistrées par la première version de l'app. */
  meta?: DocMeta
  /** Propositions d'IA en attente d'une réponse. */
  proposals?: number
}
/** `author` est absent tant que le serveur ne l'a pas confirmé. */
export type Proposal = { id: string; at: string; update: string; author: Author; reason?: string }
type Draft = { docId: string; update: Uint8Array; at: string; reason?: string }
type Outgoing = { change: ClientChange; docId: string; sent: boolean; rejected?: RejectReason }

interface Schema extends DBSchema {
  drafts: { key: number; value: Draft; indexes: { docId: string } }
  outbox: { key: number; value: Outgoing; indexes: { docId: string } }
  log: { key: number; value: Change; indexes: { docId: string } }
  docs: { key: string; value: Summary }
  meta: { key: string; value: unknown }
}
const ALL = ['drafts', 'outbox', 'log', 'docs', 'meta'] as const
type Tx = IDBPTransaction<Schema, typeof ALL, 'readwrite'>

export type Version = { id: string; at: string; author: Author | null; reason?: string; /** IA dont l'utilisateur a accepté la proposition. */ proposedBy?: Author }

/** `elsewhere` : un autre onglet ou le serveur, donc du contenu que l'écran n'a pas encore. */
export type Listener = (docIds: string[], from: 'here' | 'elsewhere') => void

const now = () => new Date().toISOString()
const excerptOf = (doc: Y.Doc) => plainText(doc).replace(/\s+/g, ' ').slice(0, 140)

export class LocalStore {
  readonly #db: IDBPDatabase<Schema>
  readonly #listeners = new Set<Listener>()
  readonly #channel: BroadcastChannel | null

  private constructor(db: IDBPDatabase<Schema>, name: string) {
    this.#db = db
    this.#channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(name)
    this.#channel?.addEventListener('message', (e: MessageEvent<string[]>) => this.#listeners.forEach((fn) => fn(e.data, 'elsewhere')))
  }

  static async open(name = 'seedmancer'): Promise<LocalStore> {
    const db = await openDB<Schema>(name, 1, {
      upgrade(db) {
        for (const store of ['drafts', 'outbox'] as const) db.createObjectStore(store, { autoIncrement: true }).createIndex('docId', 'docId')
        db.createObjectStore('log', { keyPath: 'seq' }).createIndex('docId', 'docId')
        db.createObjectStore('docs', { keyPath: 'id' })
        db.createObjectStore('meta')
      },
    })
    return new LocalStore(db, name)
  }

  close() {
    this.#channel?.close()
    this.#db.close()
  }

  subscribe(fn: Listener): () => void {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }

  #changed(docIds: string[], from: 'here' | 'elsewhere' = 'here') {
    if (docIds.length === 0) return
    this.#listeners.forEach((fn) => fn(docIds, from))
    this.#channel?.postMessage(docIds)
  }

  /** Transaction écrite sur le disque avant d'être confirmée. */
  async #write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const tx = this.#db.transaction(ALL, 'readwrite', { durability: 'strict' })
    try {
      const out = await fn(tx)
      await tx.done
      return out
    } catch (err) {
      tx.done.catch(() => {})
      try { tx.abort() } catch { /* déjà terminée */ }
      throw err
    }
  }

  /* Réglages de l'appareil */

  async meta<T>(key: string): Promise<T | undefined> {
    return (await this.#db.get('meta', key)) as T | undefined
  }
  async setMeta(key: string, value: unknown) {
    await this.#db.put('meta', value, key)
  }
  async deviceId(): Promise<string> {
    return this.#write(async (tx) => {
      const meta = tx.objectStore('meta')
      const known = (await meta.get('deviceId')) as string | undefined
      if (known) return known
      const id = crypto.randomUUID()
      await meta.put(id, 'deviceId')
      return id
    })
  }

  /* Lecture */

  list(): Promise<Summary[]> {
    return this.#db.getAll('docs')
  }

  async load(docId: string, into?: Y.Doc): Promise<Y.Doc> {
    const tx = this.#db.transaction(ALL, 'readonly')
    const { updates } = await history(tx as unknown as Tx, docId)
    return replay(updates, into)
  }

  /** Nombre de changements que le serveur n'a pas encore confirmés. */
  async unsynced(): Promise<{ waiting: number; rejected: number }> {
    const tx = this.#db.transaction(['drafts', 'outbox'], 'readonly')
    const [drafts, out] = await Promise.all([tx.objectStore('drafts').count(), tx.objectStore('outbox').getAll()])
    const rejected = out.filter((o) => o.rejected).length
    return { waiting: drafts + out.length - rejected, rejected }
  }

  /** Versions d'une note, de la plus récente à la plus ancienne. */
  async versions(docId: string): Promise<Version[]> {
    const tx = this.#db.transaction(['log', 'outbox'], 'readonly')
    const [log, out] = await Promise.all([tx.objectStore('log').index('docId').getAll(docId), tx.objectStore('outbox').index('docId').getAll(docId)])
    const confirmed = new Set(log.map((c) => c.id))
    return [
      ...log.map((c) => ({ c: c as ClientChange, author: c.author as Author | null })),
      ...out.filter((o) => !confirmed.has(o.change.id)).map((o) => ({ c: o.change, author: null })),
    ]
      .filter(({ c }) => c.kind === 'edit')
      .map(({ c, author }) => {
        const proposedBy = c.kind === 'edit' && c.proposal ? log.find((p) => p.id === c.proposal)?.author : undefined
        return { id: c.id, at: c.at, author, ...(c.reason ? { reason: c.reason } : {}), ...(proposedBy ? { proposedBy } : {}) }
      })
      .reverse()
  }

  async loadVersion(docId: string, changeId: string): Promise<Y.Doc> {
    const tx = this.#db.transaction(['log', 'outbox'], 'readonly')
    const [log, out] = await Promise.all([tx.objectStore('log').index('docId').getAll(docId), tx.objectStore('outbox').index('docId').getAll(docId)])
    const all: ClientChange[] = [...log, ...out.map((o) => o.change)]
    const end = all.findIndex((c) => c.id === changeId)
    if (end < 0) throw new Error('Version introuvable')
    return replay(all.slice(0, end + 1).flatMap((c) => (c.kind === 'edit' ? [c.update] : [])))
  }

  /** Propositions d'IA sans réponse, de la plus ancienne à la plus récente. */
  async proposals(docId: string): Promise<Proposal[]> {
    const { changes } = await history(this.#db.transaction(ALL, 'readonly') as unknown as Tx, docId)
    return openProposals(changes as Change[]).map((p) => ({ id: p.id, at: p.at, update: p.update, author: p.author, ...(p.reason ? { reason: p.reason } : {}) }))
  }

  /* Écriture locale */

  /** `set` est inscrit avec la création : une carte n'existe jamais sans son image. */
  async create(type = 'note', space = 'perso', set?: DocMeta): Promise<string> {
    const docId = crypto.randomUUID()
    await this.#write(async (tx) => {
      const change: ClientChange = { id: crypto.randomUUID(), docId, at: now(), kind: 'create', doc: { type, space } }
      await tx.objectStore('outbox').add({ change, docId, sent: false })
      if (set) await tx.objectStore('outbox').add({ change: { id: crypto.randomUUID(), docId, at: change.at, kind: 'meta', set }, docId, sent: false })
      await refresh(tx, docId)
    })
    this.#changed([docId])
    return docId
  }

  /**
   * Chemin le plus court possible, pour que la frappe survive à un arrêt brutal de l'app.
   * `relaxed` n'attend pas le disque physique : la mise en file d'envoi, `strict`, s'en charge
   * au plus tard quelques secondes après et protège aussi d'une coupure de courant.
   */
  async saveDraft(docId: string, update: Uint8Array, doc: Y.Doc, reason?: string) {
    const tx = this.#db.transaction(['drafts', 'docs'], 'readwrite', { durability: 'relaxed' })
    const docs = tx.objectStore('docs')
    const summary = await docs.get(docId)
    if (summary) {
      const at = now()
      void tx.objectStore('drafts').add({ docId, update, at, ...(reason ? { reason } : {}) })
      void docs.put({ ...summary, title: titleOf(doc), excerpt: excerptOf(doc), updatedAt: at })
    }
    await tx.done
    // Sans résumé, la note a été purgée depuis un autre appareil pendant l'édition.
    if (summary) this.#changed([docId])
  }

  async mark(docId: string, kind: 'trash' | 'restore' | 'purge') {
    await this.#write(async (tx) => {
      await seal(tx)
      const change: ClientChange = { id: crypto.randomUUID(), docId, at: now(), kind }
      await tx.objectStore('outbox').add({ change, docId, sent: false })
      await refresh(tx, docId)
    })
    this.#changed([docId])
  }

  /** Change les informations de plusieurs notes, toutes ou aucune. */
  async describe(docIds: string[], set: DocMeta) {
    await this.#write(async (tx) => {
      for (const docId of docIds) {
        if (!(await tx.objectStore('docs').get(docId))) continue
        const change: ClientChange = { id: crypto.randomUUID(), docId, at: now(), kind: 'meta', set }
        await tx.objectStore('outbox').add({ change, docId, sent: false })
        await refresh(tx, docId)
      }
    })
    this.#changed(docIds)
  }

  /**
   * Répond à une proposition d'IA. L'accepter tient en un seul changement, qui contient le texte
   * et cite la proposition : une coupure ne peut pas laisser l'un sans l'autre.
   */
  async answer(docId: string, proposalId: string, accept: boolean) {
    const done = await this.#write(async (tx) => {
      // Les frappes déjà faites passent avant, pour garder l'ordre de l'historique.
      await seal(tx)
      const proposal = openProposals((await history(tx, docId)).changes).find((p) => p.id === proposalId)
      if (!proposal) return false
      const base = { id: crypto.randomUUID(), docId, at: now(), proposal: proposalId }
      const change: ClientChange = accept
        ? { ...base, kind: 'edit', update: proposal.update, ...(proposal.reason ? { reason: proposal.reason } : {}) }
        : { ...base, kind: 'dismiss' }
      await tx.objectStore('outbox').add({ change, docId, sent: false })
      await refresh(tx, docId)
      return true
    })
    if (!done) return
    // « elsewhere » pour que la note ouverte reçoive le texte accepté, « here » pour que l'envoi parte.
    this.#listeners.forEach((fn) => fn([docId], 'elsewhere'))
    this.#changed([docId])
  }

  /* Échanges avec le serveur */

  /** Regroupe les brouillons et renvoie ce qu'il reste à envoyer, avec la position dans le journal. */
  async outgoing(maxItems = 200, maxChars = 10_000_000): Promise<{ cursor: Cursor; changes: ClientChange[]; rest: boolean; generation: string | null }> {
    return this.#write(async (tx) => {
      await seal(tx)
      const known = (await tx.objectStore('meta').get('cursor')) as Cursor | undefined
      const cursor = known ?? START
      // Les appareils d'avant la remise à zéro ont un curseur, mais pas de génération.
      const generation = ((await tx.objectStore('meta').get('generation')) as string | undefined) ?? (known ? '' : null)
      const waiting = (await tx.objectStore('outbox').getAll()).filter((o) => !o.sent && !o.rejected)
      const changes: ClientChange[] = []
      let size = 0
      for (const { change } of waiting) {
        const length = change.kind === 'edit' ? change.update.length : 200
        if (changes.length === maxItems || (changes.length > 0 && size + length > maxChars)) break
        size += length
        changes.push(change)
      }
      return { cursor, changes, rest: changes.length < waiting.length, generation }
    })
  }

  /** Inscrit une réponse du serveur : tout ou rien. */
  async receive(results: PushResult[], changes: Change[], cursor: Cursor, generation: string) {
    const touched = await this.#write(async (tx) => {
      const outbox = tx.objectStore('outbox')
      const touched = new Set<string>()
      const byId = new Map<string, number>()
      for (let c = await outbox.openCursor(); c; c = await c.continue()) byId.set(c.value.change.id, c.key)

      for (const result of results) {
        const key = byId.get(result.id)
        const item = key === undefined ? undefined : await outbox.get(key)
        if (key === undefined || !item) continue
        if (result.status !== 'rejected') {
          // Gardé jusqu'à son retour dans le journal : il peut arriver dans une page suivante.
          await outbox.put({ ...item, sent: true }, key)
        } else if (result.reason === 'purged') {
          await erase(tx, item.docId)
        } else if (item.change.kind === 'purge' || (result.reason === 'unknown_doc' && item.change.kind === 'trash')) {
          await outbox.delete(key)
        } else {
          await outbox.put({ ...item, rejected: result.reason }, key)
        }
        touched.add(item.docId)
      }

      for (const change of changes) {
        if (change.kind === 'purge') await erase(tx, change.docId)
        await tx.objectStore('log').put(change)
        const key = byId.get(change.id)
        if (key !== undefined) await outbox.delete(key)
        touched.add(change.docId)
      }
      await tx.objectStore('meta').put(cursor, 'cursor')
      await tx.objectStore('meta').put(generation, 'generation')
      for (const docId of touched) await refresh(tx, docId)
      return [...touched]
    })
    this.#changed(touched, 'elsewhere')
  }

  /** L'utilisateur a vidé Seedmancer : la copie locale disparaît, brouillons compris. La clé d'accès reste. */
  async wipe(generation: string) {
    const gone = await this.#write(async (tx) => {
      const ids = await tx.objectStore('docs').getAllKeys()
      for (const name of ['drafts', 'outbox', 'log', 'docs'] as const) await tx.objectStore(name).clear()
      await tx.objectStore('meta').put(START, 'cursor')
      await tx.objectStore('meta').put(generation, 'generation')
      return ids
    })
    this.#changed(gone, 'elsewhere')
  }

  /**
   * Le serveur a été remplacé ou restauré : tout ce que l'appareil connaît repart,
   * le serveur ignorant ce qu'il a déjà.
   */
  async startOver() {
    await this.#write(async (tx) => {
      const outbox = tx.objectStore('outbox')
      const log = await tx.objectStore('log').getAll()
      const waiting = await outbox.getAll()
      const known = new Set(log.map((c) => c.id))
      await outbox.clear()
      for (const { seq: _s, author: _a, deviceId: _d, receivedAt: _r, ...change } of log) {
        // Une sauvegarde ancienne peut contenir la note purgée, encore active.
        if (change.kind === 'purge') {
          await outbox.add({ docId: change.docId, sent: false, change: { id: crypto.randomUUID(), docId: change.docId, at: change.at, kind: 'trash' } })
        }
        await outbox.add({ docId: change.docId, sent: false, change: change as ClientChange })
      }
      for (const item of waiting) if (!known.has(item.change.id)) await outbox.add({ docId: item.docId, change: item.change, sent: false })
      await tx.objectStore('log').clear()
      await tx.objectStore('meta').put(START, 'cursor')
    })
  }
}

/** Tout ce que l'appareil sait d'une note, dans l'ordre : journal, envois en attente, brouillons. */
async function history(tx: Tx, docId: string) {
  const [log, out, drafts] = await Promise.all([
    tx.objectStore('log').index('docId').getAll(docId),
    tx.objectStore('outbox').index('docId').getAll(docId),
    tx.objectStore('drafts').index('docId').getAll(docId),
  ])
  const changes: ClientChange[] = [...log, ...out.map((o) => o.change)]
  const updates = [...changes.flatMap((c) => (c.kind === 'edit' ? [fromBase64(c.update)] : [])), ...drafts.map((d) => d.update)]
  return { changes, updates, lastAt: drafts.at(-1)?.at }
}

async function refresh(tx: Tx, docId: string) {
  const { changes, updates, lastAt } = await history(tx, docId)
  const created = changes.find((c) => c.kind === 'create')
  const state = changes.findLast((c) => ['create', 'trash', 'restore', 'purge'].includes(c.kind))?.kind
  const meta = Object.assign({}, ...changes.flatMap((c) => (c.kind === 'meta' ? [c.set] : []))) as DocMeta
  if (!created || created.kind !== 'create' || state === 'purge') {
    await tx.objectStore('docs').delete(docId)
    return
  }
  const doc = replay(updates)
  const edited = changes.reduce((max, c) => (c.kind === 'edit' && c.at > max ? c.at : max), created.at)
  await tx.objectStore('docs').put({
    id: docId,
    ...created.doc,
    title: titleOf(doc),
    excerpt: excerptOf(doc),
    createdAt: created.at,
    updatedAt: lastAt && lastAt > edited ? lastAt : edited,
    trashed: state === 'trash',
    meta,
    space: spaceOf(created.doc, meta),
    proposals: openProposals(changes).length,
  })
  doc.destroy()
}

async function seal(tx: Tx) {
  const drafts = await tx.objectStore('drafts').getAll()
  if (drafts.length === 0) return
  // Une restauration garde sa propre entrée dans l'historique.
  const groups: Draft[][] = []
  const open = new Map<string, Draft[]>()
  for (const d of drafts) {
    const group = open.get(d.docId)
    if (group && group[0]!.reason === d.reason) group.push(d)
    else {
      const fresh = [d]
      groups.push(fresh)
      open.set(d.docId, fresh)
    }
  }
  for (const group of groups) {
    const { docId, reason } = group[0]!
    const update = toBase64(Y.mergeUpdates(group.map((d) => d.update)))
    const change: ClientChange = { id: crypto.randomUUID(), docId, at: group.at(-1)!.at, kind: 'edit', update, ...(reason ? { reason } : {}) }
    await tx.objectStore('outbox').add({ change, docId, sent: false })
  }
  await tx.objectStore('drafts').clear()
}

async function erase(tx: Tx, docId: string) {
  for (const name of ['drafts', 'outbox', 'log'] as const) {
    const store = tx.objectStore(name)
    for (const key of await store.index('docId').getAllKeys(docId)) await store.delete(key)
  }
  await tx.objectStore('docs').delete(docId)
}
