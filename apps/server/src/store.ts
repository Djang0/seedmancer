import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { clientChange, isValidUpdate, type Author, type Change, type ClientChange, type Cursor, type PushResult, type RejectReason } from '@seedmancer/core'

/** Seule couche qui parle à la base : changer de moteur ne touche que ce fichier. */

const MIGRATIONS = [
  `CREATE TABLE changes (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     id TEXT NOT NULL UNIQUE,
     doc_id TEXT NOT NULL,
     kind TEXT NOT NULL,
     body TEXT NOT NULL,
     author TEXT NOT NULL,
     device_id TEXT NOT NULL,
     received_at TEXT NOT NULL
   ) STRICT;
   CREATE INDEX changes_doc ON changes (doc_id, seq);
   CREATE TABLE docs (
     id TEXT PRIMARY KEY,
     state TEXT NOT NULL CHECK (state IN ('active', 'trashed', 'purged'))
   ) STRICT, WITHOUT ROWID;
   CREATE TABLE tokens (
     id TEXT PRIMARY KEY,
     hash TEXT NOT NULL UNIQUE,
     author TEXT NOT NULL,
     created_at TEXT NOT NULL
   ) STRICT;`,
]

const PAGE_ITEMS = 500
const PAGE_BYTES = 8_000_000

type Row = { seq: number; body: string; author: string; device_id: string; received_at: string }

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export class Store {
  readonly #db: DatabaseSync

  constructor(path: string) {
    this.#db = new DatabaseSync(path)
    // FULL : un changement confirmé à l'appareil survit à une coupure de courant.
    // secure_delete : une note purgée est réellement effacée du fichier.
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;`)
    const { user_version: from } = this.#db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (from > MIGRATIONS.length) throw new Error('Cette base vient d\'une version plus récente de Seedmancer.')
    MIGRATIONS.slice(from).forEach((sql, i) => this.#tx(() => this.#db.exec(`${sql} PRAGMA user_version = ${from + i + 1};`)))
  }

  close() {
    this.#db.close()
  }

  #tx<T>(fn: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.#db.exec('COMMIT')
      return out
    } catch (err) {
      this.#db.exec('ROLLBACK')
      throw err
    }
  }

  /* Jetons : seule l'empreinte est conservée. */

  hasTokens(): boolean {
    return this.#db.prepare('SELECT 1 FROM tokens LIMIT 1').get() !== undefined
  }

  addToken(author: Author, token = `sm_${randomBytes(32).toString('base64url')}`): string {
    this.#db
      .prepare('INSERT INTO tokens (id, hash, author, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (hash) DO NOTHING')
      .run(randomUUID(), sha256(token), JSON.stringify(author), new Date().toISOString())
    return token
  }

  authorOf(token: string): Author | null {
    const row = this.#db.prepare('SELECT author FROM tokens WHERE hash = ?').get(sha256(token)) as { author: string } | undefined
    return row ? (JSON.parse(row.author) as Author) : null
  }

  /* Journal */

  knows(cursor: Cursor): boolean {
    if (cursor.seq === 0) return true
    const row = this.#db.prepare('SELECT id FROM changes WHERE seq = ?').get(cursor.seq) as { id: string } | undefined
    return row !== undefined && row.id === cursor.id
  }

  push(changes: unknown[], author: Author, deviceId: string): PushResult[] {
    let purged = false
    const results = this.#tx(() =>
      changes.map((raw): PushResult => {
        const parsed = clientChange.safeParse(raw)
        if (!parsed.success) return { id: String((raw as { id?: unknown } | null)?.id ?? ''), status: 'rejected', reason: 'invalid' }
        const result = this.#apply(parsed.data, author, deviceId)
        if (result.status === 'accepted' && parsed.data.kind === 'purge') purged = true
        return result
      }),
    )
    // Le journal d'écriture (WAL) garderait sinon une copie du contenu purgé.
    if (purged) this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    return results
  }

  #apply(change: ClientChange, author: Author, deviceId: string): PushResult {
    const { id, docId, kind } = change
    const reject = (reason: RejectReason): PushResult => ({ id, status: 'rejected', reason })

    if (this.#db.prepare('SELECT 1 FROM changes WHERE id = ?').get(id)) return { id, status: 'duplicate' }
    const state = (this.#db.prepare('SELECT state FROM docs WHERE id = ?').get(docId) as { state: string } | undefined)?.state
    if (state === 'purged') return reject('purged')
    if (kind === 'create') {
      if (state) return reject('invalid')
    } else if (!state) return reject('unknown_doc')
    if (kind === 'edit' && !isValidUpdate(change.update)) return reject('invalid')
    if (kind === 'purge') {
      if (state !== 'trashed') return reject('not_trashed')
      this.#db.prepare('DELETE FROM changes WHERE doc_id = ?').run(docId)
    }

    this.#db
      .prepare('INSERT INTO changes (id, doc_id, kind, body, author, device_id, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, docId, kind, JSON.stringify(change), JSON.stringify(author), deviceId, new Date().toISOString())
    const next = { create: 'active', restore: 'active', trash: 'trashed', purge: 'purged', edit: null }[kind]
    if (next) this.#db.prepare('INSERT INTO docs (id, state) VALUES (?, ?) ON CONFLICT (id) DO UPDATE SET state = excluded.state').run(docId, next)
    return { id, status: 'accepted' }
  }

  pull(after: Cursor): { changes: Change[]; cursor: Cursor; more: boolean } {
    const changes: Change[] = []
    let bytes = 0
    let more = false
    for (const row of this.#db.prepare('SELECT seq, body, author, device_id, received_at FROM changes WHERE seq > ? ORDER BY seq').iterate(after.seq) as Iterable<Row>) {
      if (changes.length === PAGE_ITEMS || (changes.length > 0 && bytes + row.body.length > PAGE_BYTES)) {
        more = true
        break
      }
      bytes += row.body.length
      changes.push({
        ...(JSON.parse(row.body) as ClientChange),
        seq: row.seq,
        author: JSON.parse(row.author) as Author,
        deviceId: row.device_id,
        receivedAt: row.received_at,
      })
    }
    const last = changes.at(-1)
    return { changes, cursor: last ? { seq: last.seq, id: last.id } : after, more }
  }
}
