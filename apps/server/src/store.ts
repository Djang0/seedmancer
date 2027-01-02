import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, writeSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { clientChange, fold, isEmptyQuery, isValidUpdate, parseQuery, plainText, replay, spaceOf, titleOf, type Access, type Author, type Change, type ClientChange, type Cursor, type DocMeta, type PushResult, type RejectReason } from '@seedmancer/core'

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
  // Index de recherche des IA. Il ne contient que ce qu'elles ont le droit de lire :
  // ni corbeille, ni note « locale uniquement ». Il se reconstruit à partir du journal.
  `CREATE TABLE search_docs (
     id INTEGER PRIMARY KEY,
     doc_id TEXT NOT NULL UNIQUE,
     space TEXT NOT NULL,
     type TEXT NOT NULL,
     updated_at TEXT NOT NULL,
     unreviewed INTEGER NOT NULL,
     labels TEXT NOT NULL
   ) STRICT;
   CREATE INDEX search_docs_space ON search_docs (space);
   CREATE VIRTUAL TABLE search_text USING fts5(title, body, labels, tokenize = 'unicode61 remove_diacritics 2');
   INSERT INTO search_text (search_text, rank) VALUES ('secure-delete', 1);`,
]

export type Found = { id: string; title: string; excerpt: string; type: string; updatedAt: string; unreviewed: boolean }
export type Readable = { type: string; unreviewed: boolean; meta: DocMeta; updates: string[] }

const PAGE_ITEMS = 500
const PAGE_BYTES = 8_000_000

type Row = { seq: number; body: string; author: string; device_id: string; received_at: string }

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')

const updatesOf = (changes: ClientChange[]) => changes.flatMap((c) => (c.kind === 'edit' ? [c.update] : []))
const metaOf = (changes: ClientChange[]) => Object.assign({}, ...changes.flatMap((c) => (c.kind === 'meta' ? [c.set] : []))) as DocMeta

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
    // Après une mise à jour, les notes déjà là rejoignent l'index. Une coupure ici se rattrape au démarrage suivant.
    const missing = this.#db.prepare("SELECT id FROM docs WHERE state = 'active' AND id NOT IN (SELECT doc_id FROM search_docs)").all() as { id: string }[]
    if (missing.length > 0) this.#tx(() => missing.forEach(({ id }) => this.#index(id)))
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

  /** Clés des IA. Celles de l'utilisateur ne sont ni listées ni révocables d'ici : il perdrait son propre accès. */
  accesses(): Access[] {
    const rows = this.#db.prepare("SELECT id, author, created_at FROM tokens WHERE json_extract(author, '$.kind') = 'ai' ORDER BY created_at, id").all() as { id: string; author: string; created_at: string }[]
    return rows.map((r) => ({ id: r.id, project: (JSON.parse(r.author) as { project?: string }).project ?? '', createdAt: r.created_at }))
  }

  revoke(id: string): boolean {
    return this.#db.prepare("DELETE FROM tokens WHERE id = ? AND json_extract(author, '$.kind') = 'ai'").run(id).changes > 0
  }

  /* Recherche et lecture par une IA, toujours dans un seul espace */

  /** Remet l'index d'une note en accord avec le journal. */
  #index(docId: string) {
    const old = this.#db.prepare('SELECT id FROM search_docs WHERE doc_id = ?').get(docId) as { id: number } | undefined
    if (old) {
      this.#db.prepare('DELETE FROM search_text WHERE rowid = ?').run(old.id)
      this.#db.prepare('DELETE FROM search_docs WHERE id = ?').run(old.id)
    }
    if ((this.#db.prepare('SELECT state FROM docs WHERE id = ?').get(docId) as { state: string } | undefined)?.state !== 'active') return
    const changes = this.#changesOf(docId)
    const created = changes.find((c) => c.kind === 'create')
    const meta = metaOf(changes)
    if (!created || meta.localOnly) return
    const labels = meta.labels ?? []
    let title = ''
    let text = ''
    try {
      const doc = replay(updatesOf(changes))
      title = titleOf(doc)
      text = plainText(doc)
      doc.destroy()
    } catch (err) {
      // Une note illisible reste dans le journal : la recherche ne doit jamais empêcher d'enregistrer.
      console.error(`Note ${docId} absente de la recherche`, err)
    }
    const updatedAt = changes.reduce((max, c) => (c.kind === 'edit' && c.at > max ? c.at : max), created.at)
    const { lastInsertRowid } = this.#db
      .prepare('INSERT INTO search_docs (doc_id, space, type, updated_at, unreviewed, labels) VALUES (?, ?, ?, ?, ?, ?)')
      .run(docId, spaceOf(created.doc, meta), created.doc.type, updatedAt, meta.unreviewed ? 1 : 0, JSON.stringify(labels.map((l) => ({ name: fold(l.name), value: fold(l.value) }))))
    this.#db.prepare('INSERT INTO search_text (rowid, title, body, labels) VALUES (?, ?, ?, ?)').run(lastInsertRowid, title, text, labels.map((l) => `${l.name} ${l.value}`).join('\n'))
  }

  search(space: string, text: string, filter: { type?: string; after?: string; before?: string; limit?: number } = {}): Found[] {
    const query = parseQuery(text)
    if (isEmptyQuery(query)) return []
    const match = [...query.words.map((w) => `"${w}"*`), ...query.phrases.map((p) => `"${p.join(' ')}"`)].join(' ')
    return this.#find(space, match, query.labels, filter)
  }

  /** Notes dont le titre partage des mots avec celui-ci. */
  similar(space: string, title: string, except: string): Found[] {
    const words = [...new Set(parseQuery(title.replace(/["#]/g, ' ')).words.filter((w) => w.length > 3))].slice(0, 20)
    if (words.length === 0) return []
    return this.#find(space, `title : (${words.map((w) => `"${w}"`).join(' OR ')})`, [], { limit: 4 }).filter((f) => f.id !== except).slice(0, 3)
  }

  #find(space: string, match: string, labels: { name: string; value?: string }[], { type, after, before, limit = 10 }: { type?: string; after?: string; before?: string; limit?: number }): Found[] {
    const where = ['d.space = ?']
    const args: (string | number)[] = [space]
    const add = (sql: string, ...values: string[]) => { where.push(sql); args.push(...values) }
    if (match) add('search_text MATCH ?', match)
    if (type) add('d.type = ?', type)
    if (after) add('d.updated_at >= ?', after)
    if (before) add('d.updated_at < ?', before)
    for (const l of labels) {
      const value = l.value === undefined ? '' : " AND j.value ->> 'value' = ?"
      add(`EXISTS (SELECT 1 FROM json_each(d.labels) j WHERE j.value ->> 'name' = ?${value})`, l.name, ...(l.value === undefined ? [] : [l.value]))
    }
    // bm25 est négatif, et d'autant plus bas que la note convient. Un texte d'IA non relu passe après les autres.
    const order = match ? 'bm25(search_text, 8, 1, 3) * (CASE d.unreviewed WHEN 1 THEN 0.5 ELSE 1 END), d.updated_at DESC' : 'd.unreviewed, d.updated_at DESC'
    const excerpt = match ? "snippet(search_text, 1, '', '', '…', 24)" : 'substr(search_text.body, 1, 160)'
    const rows = this.#db
      .prepare(`SELECT d.doc_id, d.type, d.updated_at, d.unreviewed, search_text.title, ${excerpt} AS excerpt FROM search_text JOIN search_docs d ON d.id = search_text.rowid WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ?`)
      .all(...args, limit) as { doc_id: string; type: string; updated_at: string; unreviewed: number; title: string; excerpt: string }[]
    return rows.map((r) => ({ id: r.doc_id, title: r.title, excerpt: r.excerpt.replace(/\s+/g, ' ').trim(), type: r.type, updatedAt: r.updated_at, unreviewed: r.unreviewed === 1 }))
  }

  /** Une note, seulement si une IA limitée à cet espace a le droit de la lire. */
  readable(docId: string, space: string): Readable | null {
    const row = this.#db.prepare('SELECT type, unreviewed FROM search_docs WHERE doc_id = ? AND space = ?').get(docId, space) as { type: string; unreviewed: number } | undefined
    if (!row) return null
    const changes = this.#changesOf(docId)
    return { type: row.type, unreviewed: row.unreviewed === 1, meta: metaOf(changes), updates: updatesOf(changes) }
  }

  #changesOf(docId: string): ClientChange[] {
    return (this.#db.prepare('SELECT body FROM changes WHERE doc_id = ? ORDER BY seq').all(docId) as { body: string }[]).map((r) => JSON.parse(r.body) as ClientChange)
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
      updates: updatesOf(changes),
      meta: metaOf(changes),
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
      this.#db.exec('DELETE FROM changes; DELETE FROM docs; DELETE FROM doc_files; DELETE FROM search_docs; DELETE FROM search_text;')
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
    const touched = new Set<string>()
    const results = this.#tx(() => {
      const results = changes.map((raw): PushResult => {
        const parsed = clientChange.safeParse(raw)
        if (!parsed.success) return { id: String((raw as { id?: unknown } | null)?.id ?? ''), status: 'rejected', reason: 'invalid' }
        const result = this.#apply(parsed.data, author, deviceId)
        if (result.status === 'accepted' && parsed.data.kind === 'purge') purged.push(parsed.data.docId)
        if (result.status === 'accepted') touched.add(parsed.data.docId)
        return result
      })
      // Dans la même transaction : une note mise à la corbeille ou rendue locale disparaît aussitôt pour les IA.
      touched.forEach((docId) => this.#index(docId))
      return results
    })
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
      for (const docId of new Set(changes.map((c) => c.docId))) this.#index(docId)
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

    // Une IA crée et propose. Jeter, restaurer, effacer ou trancher revient à l'utilisateur.
    if (author.kind === 'ai' && ['trash', 'restore', 'purge', 'dismiss'].includes(kind)) return reject('forbidden')
    if (this.#db.prepare('SELECT 1 FROM changes WHERE id = ?').get(id)) return { id, status: 'duplicate' }
    const state = (this.#db.prepare('SELECT state FROM docs WHERE id = ?').get(docId) as { state: string } | undefined)?.state
    if (state === 'purged') return reject('purged')
    if (kind === 'create') {
      if (state) return reject('invalid')
    } else if (!state) return reject('unknown_doc')
    if ((kind === 'edit' || kind === 'propose') && !isValidUpdate(change.update)) return reject('invalid')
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
    const next = { create: 'active', restore: 'active', trash: 'trashed', purge: 'purged', edit: null, meta: null, propose: null, dismiss: null }[kind]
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
