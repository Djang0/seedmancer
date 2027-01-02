import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { clientChange, isValidUpdate, type Author, type Change, type ClientChange, type Cursor, type DocMeta, type PushResult, type RejectReason } from '@seedmancer/core'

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
  // Fichiers déjà cités par une note. Un fichier n'est effacé du disque que si plus aucune note ne le cite.
  `CREATE TABLE doc_files (
     doc_id TEXT NOT NULL,
     hash TEXT NOT NULL,
     PRIMARY KEY (doc_id, hash)
   ) STRICT, WITHOUT ROWID;
   CREATE INDEX doc_files_hash ON doc_files (hash);`,
  // Une génération par remise à zéro. La dernière est l'actuelle, les autres sont périmées.
  `CREATE TABLE generations (
     position INTEGER PRIMARY KEY,
     id TEXT NOT NULL UNIQUE
   ) STRICT;
   INSERT INTO generations (position, id) VALUES (1, '');`,
]

const PAGE_ITEMS = 500
const PAGE_BYTES = 8_000_000

type Row = { seq: number; body: string; author: string; device_id: string; received_at: string }

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

export class Store {
  readonly #db: DatabaseSync
  readonly #files: string

  constructor(path: string) {
    this.#files = join(dirname(path), 'files')
    mkdirSync(this.#files, { recursive: true, mode: 0o700 })
    this.#db = new DatabaseSync(path)
    // FULL : un changement confirmé à l'appareil survit à une coupure de courant.
    // secure_delete : une note purgée est réellement effacée du fichier.
    this.#db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA secure_delete = ON; PRAGMA busy_timeout = 5000;`)
    const { user_version: from } = this.#db.prepare('PRAGMA user_version').get() as { user_version: number }
    if (from > MIGRATIONS.length) throw new Error('Cette base vient d\'une version plus récente de Seedmancer.')
    MIGRATIONS.slice(from).forEach((sql, i) => this.#tx(() => this.#db.exec(`${sql} PRAGMA user_version = ${from + i + 1};`)))
    for (const { doc_id } of this.#db.prepare("SELECT DISTINCT doc_id FROM doc_files JOIN docs ON docs.id = doc_id WHERE state = 'purged'").all() as { doc_id: string }[]) this.#dropFiles(doc_id)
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

  /* Fichiers, rangés sous leur empreinte : un même contenu n'est gardé qu'une fois. */

  filePath(hash: string): string | null {
    const path = /^[0-9a-f]{64}$/.test(hash) ? join(this.#files, hash) : null
    return path && existsSync(path) ? path : null
  }

  putFile(bytes: Uint8Array): string {
    const hash = createHash('sha256').update(bytes).digest('hex')
    if (this.filePath(hash)) return hash
    const draft = join(this.#files, `${randomUUID()}.tmp`)
    const fd = openSync(draft, 'wx', 0o600)
    try {
      for (let at = 0; at < bytes.length; ) at += writeSync(fd, bytes, at)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(draft, join(this.#files, hash))
    return hash
  }

  /** Ce que le journal sait d'une note, ou null si elle n'existe pas. */
  docInfo(docId: string): { state: 'active' | 'trashed' | 'purged'; updates: string[]; meta: DocMeta; onlyImported: boolean } | null {
    const doc = this.#db.prepare('SELECT state FROM docs WHERE id = ?').get(docId) as { state: 'active' | 'trashed' | 'purged' } | undefined
    if (!doc) return null
    const rows = this.#db.prepare('SELECT body, author FROM changes WHERE doc_id = ? ORDER BY seq').all(docId) as { body: string; author: string }[]
    const changes = rows.map((r) => JSON.parse(r.body) as ClientChange)
    return {
      state: doc.state,
      updates: changes.flatMap((c) => (c.kind === 'edit' ? [c.update] : [])),
      meta: Object.assign({}, ...changes.flatMap((c) => (c.kind === 'meta' ? [c.set] : []))) as DocMeta,
      onlyImported: rows.every((r) => (JSON.parse(r.author) as Author).kind === 'import'),
    }
  }

  /* Remise à zéro */

  generation(): string {
    return (this.#db.prepare('SELECT id FROM generations ORDER BY position DESC LIMIT 1').get() as { id: string }).id
  }

  /** Vrai si l'appareil date d'avant une remise à zéro. Une génération inconnue n'efface jamais rien. */
  isRetired(generation: string | null): boolean {
    return generation !== null && generation !== this.generation() && this.#db.prepare('SELECT 1 FROM generations WHERE id = ?').get(generation) !== undefined
  }

  /** Efface toutes les notes et tous les fichiers, garde les clés d'accès. Les appareils suivront à leur prochaine synchro. */
  wipe(): number {
    const { n } = this.#db.prepare('SELECT count(*) AS n FROM docs').get() as { n: number }
    this.#tx(() => {
      this.#db.exec('DELETE FROM changes; DELETE FROM docs; DELETE FROM doc_files;')
      this.#db.prepare('INSERT INTO generations (id) VALUES (?)').run(randomUUID())
    })
    for (const name of readdirSync(this.#files)) rmSync(join(this.#files, name), { force: true })
    this.#db.exec('VACUUM; PRAGMA wal_checkpoint(TRUNCATE)')
    return n
  }

  /* Journal */

  knows(cursor: Cursor): boolean {
    if (cursor.seq === 0) return true
    const row = this.#db.prepare('SELECT id FROM changes WHERE seq = ?').get(cursor.seq) as { id: string } | undefined
    return row !== undefined && row.id === cursor.id
  }

  push(changes: unknown[], author: Author, deviceId: string): PushResult[] {
    const purged: string[] = []
    const results = this.#tx(() =>
      changes.map((raw): PushResult => {
        const parsed = clientChange.safeParse(raw)
        if (!parsed.success) return { id: String((raw as { id?: unknown } | null)?.id ?? ''), status: 'rejected', reason: 'invalid' }
        const result = this.#apply(parsed.data, author, deviceId)
        if (result.status === 'accepted' && parsed.data.kind === 'purge') purged.push(parsed.data.docId)
        return result
      }),
    )
    // Le journal d'écriture (WAL) garderait sinon une copie du contenu purgé.
    if (purged.length > 0) {
      for (const docId of purged) this.#dropFiles(docId)
      this.#db.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    }
    return results
  }

  /** Tout ou rien, pour les changements produits par le serveur lui-même. */
  pushAll(changes: ClientChange[], author: Author, deviceId: string) {
    this.#tx(() => {
      for (const change of changes) {
        const result = this.#apply(clientChange.parse(change), author, deviceId)
        if (result.status === 'rejected') throw new Error(`Changement « ${change.kind} » refusé : ${result.reason}`)
      }
    })
  }

  /** Les fichiers d'abord, puis leur trace : une coupure entre les deux se rattrape au prochain démarrage. */
  #dropFiles(docId: string) {
    const only = this.#db
      .prepare('SELECT hash FROM doc_files a WHERE doc_id = ? AND NOT EXISTS (SELECT 1 FROM doc_files b WHERE b.hash = a.hash AND b.doc_id <> a.doc_id)')
      .all(docId) as { hash: string }[]
    for (const { hash } of only) rmSync(join(this.#files, hash), { force: true })
    this.#db.prepare('DELETE FROM doc_files WHERE doc_id = ?').run(docId)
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
    if (kind === 'meta') {
      const files = change.set.files ?? []
      if (files.some((f) => !this.filePath(f.hash))) return reject('invalid')
      const add = this.#db.prepare('INSERT INTO doc_files (doc_id, hash) VALUES (?, ?) ON CONFLICT DO NOTHING')
      for (const f of files) add.run(docId, f.hash)
    }
    if (kind === 'purge') {
      if (state !== 'trashed') return reject('not_trashed')
      this.#db.prepare('DELETE FROM changes WHERE doc_id = ?').run(docId)
    }

    this.#db
      .prepare('INSERT INTO changes (id, doc_id, kind, body, author, device_id, received_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, docId, kind, JSON.stringify(change), JSON.stringify(author), deviceId, new Date().toISOString())
    const next = { create: 'active', restore: 'active', trash: 'trashed', purge: 'purged', edit: null, meta: null }[kind]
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
