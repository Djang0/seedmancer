import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { updateYFragment } from '@tiptap/y-tiptap'
import type { Node as DocNode } from '@tiptap/pm/model'
import * as Y from 'yjs'
import { BODY, TITLE, replay, toBase64, type ClientChange, type DocMeta, type FileRef, type ImportReport } from '@seedmancer/core'
import type { Store } from '../store.ts'
import { codeDoc, convert, emptyDoc, type Target } from './convert.ts'

/**
 * Import d'une sauvegarde Trilium. La base source est ouverte en lecture seule.
 *
 * L'identifiant de chaque note et de chaque changement est calculé à partir de celui de Trilium :
 * relancer l'import ne crée jamais de doublon, même après une interruption.
 */

type NoteRow = { noteId: string; title: string; type: string; mime: string; isProtected: number; blobId: string; created: string; modified: string }
type BranchRow = { noteId: string; parentNoteId: string; notePosition: number; prefix: string | null }
type AttributeRow = { noteId: string; type: string; name: string; value: string }
type AttachmentRow = { attachmentId: string; ownerId: string; role: string; mime: string; title: string; isProtected: number; blobId: string }
type RevisionRow = { revisionId: string; noteId: string; type: string; mime: string; title: string; isProtected: number; blobId: string; date: string }

const AUTHOR = { kind: 'import', name: 'Trilium' } as const
const sha256 = (...parts: (string | Uint8Array)[]) => {
  const h = createHash('sha256')
  for (const p of parts) h.update(p).update('\0')
  return h.digest('hex')
}
/** UUID stable, au format version 8 (contenu libre). */
export function stableId(...parts: string[]): string {
  const h = sha256('seedmancer', 'trilium', ...parts)
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`
}
const DEVICE = stableId('device')
const OUTSIDE = 'hors-arborescence'

const iso = (date: string | null) => {
  const d = new Date((date ?? '').replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? new Date(0).toISOString() : d.toISOString()
}
const clip = (s: string, max: number) => (s.length > max ? s.slice(0, max) : s)
const LANGUAGES: Record<string, string> = { javascript: 'javascript', json: 'json', html: 'html', css: 'css', typescript: 'typescript', 'x-python': 'python', 'x-sh': 'bash', 'x-sql': 'sql', markdown: 'markdown', 'x-markdown': 'markdown', xml: 'xml', 'x-yaml': 'yaml' }
const languageOf = (type: string, mime: string) => (type === 'mermaid' ? 'mermaid' : (LANGUAGES[mime.split(';')[0]!.split('/')[1] ?? ''] ?? null))

export async function importTrilium(path: string, store: Store, options: { dryRun: boolean; backup: ImportReport['backup']; onProgress?: (done: number, total: number) => void }): Promise<ImportReport> {
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    return await new Importer(db, store, options).run()
  } finally {
    db.close()
  }
}

class Importer {
  readonly #db: DatabaseSync
  readonly #store: Store
  readonly #dryRun: boolean
  readonly #onProgress: (done: number, total: number) => void
  readonly #report: ImportReport
  readonly #simplified = new Map<string, number>()
  readonly #notes = new Map<string, NoteRow>()
  readonly #branches = new Map<string, BranchRow[]>()
  readonly #attributes: Map<string, AttributeRow[]>
  readonly #revisions: Map<string, RevisionRow[]>
  /** Pièces jointes par note, celles des révisions comprises. */
  readonly #attachments = new Map<string, AttachmentRow[]>()
  readonly #orphans: AttachmentRow[] = []
  readonly #fileById = new Map<string, FileRef | null>()
  readonly #attachmentById = new Map<string, AttachmentRow>()
  readonly #reachable = new Set<string>()

  constructor(db: DatabaseSync, store: Store, { dryRun, backup, onProgress }: { dryRun: boolean; backup: ImportReport['backup']; onProgress?: (done: number, total: number) => void }) {
    this.#db = db
    this.#store = store
    this.#dryRun = dryRun
    this.#onProgress = onProgress ?? (() => {})
    this.#report = {
      backup, dryRun,
      notes: { found: 0, created: 0, updated: 0, unchanged: 0, skipped: 0 },
      byType: {},
      versions: { found: 0, kept: 0, identical: 0, skipped: 0 },
      files: { found: 0, kept: 0, skipped: 0, bytes: 0 },
      links: { labels: 0, relations: 0, brokenRelations: 0, clones: 0 },
      simplified: [], issues: [],
    }

    const all = <T>(sql: string) => db.prepare(sql).all() as T[]
    // Les notes dont l'identifiant commence par « _ » appartiennent à l'interface de Trilium.
    for (const n of all<NoteRow>(`SELECT noteId, title, type, mime, isProtected, blobId, utcDateCreated AS created, utcDateModified AS modified FROM notes WHERE isDeleted = 0 AND noteId <> 'root' AND substr(noteId, 1, 1) <> '_' ORDER BY utcDateCreated, noteId`)) this.#notes.set(n.noteId, n)
    const branches = all<BranchRow>(`SELECT noteId, parentNoteId, notePosition, prefix FROM branches WHERE isDeleted = 0 ORDER BY notePosition, branchId`)
    for (const b of branches) push(this.#branches, b.noteId, b)
    this.#attributes = groupBy(all<AttributeRow>(`SELECT noteId, type, name, value FROM attributes WHERE isDeleted = 0 ORDER BY position, attributeId`), (a) => a.noteId)
    const revisions = all<RevisionRow>(`SELECT revisionId, noteId, type, mime, title, isProtected, blobId, coalesce(nullif(utcDateLastEdited, ''), utcDateCreated) AS date FROM revisions ORDER BY date, utcDateCreated, revisionId`)
    this.#revisions = groupBy(revisions, (r) => r.noteId)
    const ownerOf = new Map(revisions.map((r) => [r.revisionId, r.noteId]))
    for (const a of all<AttachmentRow>(`SELECT attachmentId, ownerId, role, mime, title, isProtected, blobId FROM attachments WHERE isDeleted = 0 ORDER BY position, attachmentId`)) {
      this.#attachmentById.set(a.attachmentId, a)
      const owner = this.#notes.has(a.ownerId) ? a.ownerId : ownerOf.get(a.ownerId)
      if (owner && this.#notes.has(owner)) push(this.#attachments, owner, a)
      else this.#orphans.push(a)
    }
    for (const r of revisions) if (!this.#notes.has(r.noteId)) this.#report.versions.skipped++
    this.#report.versions.found = revisions.length
    this.#report.files.found = this.#attachmentById.size
    this.#report.notes.found = this.#notes.size

    const children = groupBy(branches, (b) => b.parentNoteId)
    const visit = ['root']
    while (visit.length > 0) for (const b of children.get(visit.pop()!) ?? []) {
      if (this.#notes.has(b.noteId) && !this.#reachable.has(b.noteId)) {
        this.#reachable.add(b.noteId)
        visit.push(b.noteId)
      }
    }
  }

  async run(): Promise<ImportReport> {
    const report = this.#report
    let done = 0
    if (this.#reachable.size < this.#notes.size || this.#orphans.length > 0) this.#outsideFolder()
    for (const note of this.#notes.values()) {
      report.byType[note.type] = (report.byType[note.type] ?? 0) + 1
      try {
        this.#note(note)
      } catch (err) {
        report.notes.skipped++
        report.issues.push({ title: note.title, kind: 'failed', detail: String(err) })
      }
      this.#onProgress(++done, this.#notes.size)
      // Laisse le serveur répondre aux autres requêtes.
      await new Promise((resolve) => setImmediate(resolve))
    }
    report.simplified = [...this.#simplified].map(([element, count]) => ({ element, count })).sort((a, b) => b.count - a.count)
    return report
  }

  #content(blobId: string): Uint8Array | null {
    const row = this.#db.prepare('SELECT content FROM blobs WHERE blobId = ?').get(blobId) as { content: string | Uint8Array | null } | undefined
    if (!row) return null
    return typeof row.content === 'string' ? Buffer.from(row.content) : (row.content ?? new Uint8Array())
  }
  #text = (blobId: string) => Buffer.from(this.#content(blobId) ?? []).toString('utf8')

  #file(bytes: Uint8Array, name: string, mime: string, role: FileRef['role']): FileRef {
    const hash = this.#dryRun ? createHash('sha256').update(bytes).digest('hex') : this.#store.putFile(bytes)
    return { hash, name: clip(name || 'Sans nom', 500), mime: clip(mime, 200), size: bytes.length, role }
  }

  /** Fichier d'une pièce jointe ou d'une note image, par identifiant Trilium. */
  #fileFor(id: string): FileRef | null {
    const known = this.#fileById.get(id)
    if (known !== undefined) return known
    const a = this.#attachmentById.get(id)
    const n = this.#notes.get(id)
    let ref: FileRef | null = null
    const source = a ?? (n && ['image', 'file', 'canvas', 'mermaid', 'mindMap'].includes(n.type) ? n : undefined)
    if (source && !source.isProtected) {
      const isDrawing = !a && n && !['image', 'file'].includes(n.type)
      const preview = isDrawing ? (this.#attachments.get(id) ?? []).find((x) => x.role === 'image') : undefined
      if (preview) ref = this.#fileFor(preview.attachmentId)
      else if (!isDrawing) {
        const bytes = this.#content(source.blobId)
        if (bytes) ref = this.#file(bytes, source.title, source.mime, a ? (a.role === 'image' ? 'image' : 'attachment') : 'main')
      }
    }
    this.#fileById.set(id, ref)
    return ref
  }

  #body(note: { type: string; mime: string; title: string; blobId: string }, noteId: string, issues: boolean, cited: FileRef[]): DocNode {
    const labels = (this.#attributes.get(noteId) ?? []).filter((a) => a.type === 'label')
    switch (note.type) {
      case 'text': {
        const target: Target = {
          note: (id) => {
            const n = this.#notes.get(id)
            return n ? { href: `#/n/${stableId('note', id)}`, title: n.title } : null
          },
          file: (id) => {
            const ref = this.#fileFor(id)
            if (ref) cited.push({ ...ref, role: ref.role === 'main' ? 'image' : ref.role })
            return ref
          },
        }
        const out = convert(this.#text(note.blobId), target)
        if (issues) {
          for (const s of out.simplified) this.#simplified.set(s, (this.#simplified.get(s) ?? 0) + 1)
          const docId = stableId('note', noteId)
          for (const detail of new Set(out.missing)) this.#report.issues.push({ title: note.title, docId, kind: 'missing', detail })
          if (out.lostText.length > 0) this.#report.issues.push({ title: note.title, docId, kind: 'text', detail: `Passages à vérifier : ${out.lostText.slice(0, 3).map((t) => `« ${t} »`).join(', ')}${out.lostText.length > 3 ? ` et ${out.lostText.length - 3} autres` : ''}` })
        }
        return out.doc
      }
      case 'code':
      case 'mermaid':
      case 'render':
        return codeDoc(this.#text(note.blobId), languageOf(note.type, note.mime))
      case 'search':
        return codeDoc(labels.find((l) => l.name === 'searchString')?.value ?? this.#text(note.blobId), null)
      case 'webView': {
        const src = labels.find((l) => l.name === 'webViewSrc')?.value
        return src ? codeDoc(src, null) : emptyDoc()
      }
      case 'book': {
        const text = this.#text(note.blobId)
        return text.trim() ? convert(text, { note: () => null, file: () => null }).doc : emptyDoc()
      }
      default:
        return emptyDoc()
    }
  }

  #note(note: NoteRow) {
    const report = this.#report
    const docId = stableId('note', note.noteId)
    const revisions = this.#revisions.get(note.noteId) ?? []
    const attachments = this.#attachments.get(note.noteId) ?? []
    const skip = () => {
      report.notes.skipped++
      report.versions.skipped += revisions.length
      report.files.skipped += attachments.length
    }
    if (note.isProtected) {
      report.issues.push({ title: note.title || '(titre chiffré)', kind: 'protected', detail: 'Note chiffrée par Trilium. Retirez sa protection, refaites une sauvegarde, puis relancez.' })
      return skip()
    }

    // Empreinte de tout ce qui est repris : si elle n'a pas changé, il n'y a rien à refaire.
    const meta = this.#meta(note)
    const fingerprint = sha256(note.title, note.type, note.mime, note.blobId, JSON.stringify([meta.parents, meta.root, meta.labels, meta.relations]), ...attachments.map((a) => `${a.attachmentId}:${a.blobId}:${a.title}`), ...revisions.map((r) => r.revisionId))
    const existing = this.#store.docInfo(docId)
    if (existing?.state === 'purged') {
      report.issues.push({ title: note.title, kind: 'purged', detail: "Effacée définitivement dans Seedmancer : elle n'est pas réimportée." })
      return skip()
    }
    const unchanged = existing?.meta.origin?.fingerprint === fingerprint
    if (existing && !unchanged && !existing.onlyImported) {
      report.issues.push({ title: note.title, docId, kind: 'conflict', detail: 'Modifiée dans Trilium et dans Seedmancer depuis le premier import. La version de Seedmancer est gardée telle quelle.' })
      return skip()
    }

    const files: FileRef[] = []
    for (const a of attachments) {
      const ref = this.#fileFor(a.attachmentId)
      if (!ref) {
        report.files.skipped++
        report.issues.push({ title: note.title, docId, kind: 'missing', detail: `Pièce jointe illisible : ${a.title}` })
        continue
      }
      report.files.kept++
      report.files.bytes += ref.size
      files.push(a.title.startsWith('canvas-export') || a.title.startsWith('mermaid-export') || a.title.startsWith('mindmap-export') ? { ...ref, role: 'preview' } : ref)
    }

    const isText = !['file', 'image', 'canvas', 'relationMap', 'noteMap', 'mindMap', 'geoMap', 'doc', 'launcher', 'contentWidget', 'aiChat', 'spreadsheet'].includes(note.type)
    const source = this.#content(note.blobId)
    if (!source) report.issues.push({ title: note.title, docId, kind: 'missing', detail: 'Contenu absent de la sauvegarde.' })
    if (['file', 'image'].includes(note.type) && source) files.push({ ...this.#fileFor(note.noteId)!, name: clip(this.#label(note.noteId, 'originalFileName') ?? note.title, 500), role: 'main' })
    else if (source && source.length > 0) files.push(this.#file(source, `${note.title}.${note.type === 'text' || note.type === 'book' ? 'html' : note.mime.includes('json') ? 'json' : 'txt'}`, note.mime || 'text/plain', 'original'))

    // Versions : l'historique de Trilium, puis l'état actuel.
    const doc = replay(existing?.updates ?? [])
    const changes: ClientChange[] = []
    const write = (at: string, key: string, title: string, body: DocNode, reason: string) => {
      const before = Y.encodeStateVector(doc)
      let changed = false
      const seen = () => { changed = true }
      doc.on('update', seen)
      doc.transact(() => {
        const t = doc.getText(TITLE)
        if (t.toString() !== title) {
          t.delete(0, t.length)
          t.insert(0, title)
        }
        updateYFragment(doc, doc.getXmlFragment(BODY), body, { mapping: new Map(), isOMark: new Map() })
      })
      doc.off('update', seen)
      if (changed) changes.push({ id: stableId('edit', note.noteId, key), docId, at, kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc, before)), reason })
      return changed
    }
    const cited: FileRef[] = []
    for (const r of revisions) {
      if (r.isProtected) {
        report.versions.skipped++
        report.issues.push({ title: note.title, docId, kind: 'protected', detail: `Version du ${iso(r.date).slice(0, 10)} chiffrée, non reprise.` })
      } else if (!isText) {
        const bytes = this.#content(r.blobId)
        if (bytes) files.push({ ...this.#file(bytes, `${r.title} (${iso(r.date).slice(0, 10)})`, r.mime, 'version') })
        report.versions[bytes ? 'kept' : 'skipped']++
      } else if (existing) {
        report.versions.identical++ // déjà dans le journal
      } else {
        const body = this.#body({ ...r }, note.noteId, false, cited)
        report.versions[write(iso(r.date), `revision:${r.revisionId}`, r.title, body, 'Version reprise de Trilium') ? 'kept' : 'identical']++
      }
    }
    write(iso(note.modified), `current:${fingerprint}`, note.title, this.#body(note, note.noteId, true, cited), existing ? 'Mise à jour depuis Trilium' : 'Import depuis Trilium')
    doc.destroy()
    for (const ref of cited) if (!files.some((f) => f.hash === ref.hash)) files.push(ref)

    const notice: DocMeta['notice'] | undefined = note.type === 'canvas' ? 'canvas' : note.type === 'search' ? 'search' : note.type === 'render' || note.type === 'webView' || note.mime.includes('env=') ? 'script' : !isText && !['file', 'image'].includes(note.type) ? 'unsupported' : undefined
    if (notice) report.issues.push({ title: note.title, docId, kind: 'readonly', detail: { canvas: 'Canevas consultable, modifiable après la v1.', search: 'Recherche enregistrée : sa requête est gardée, à recréer plus tard.', script: 'Page ou script : le contenu est gardé, jamais exécuté.', unsupported: `Type « ${note.type} » non pris en charge : le fichier original est gardé.` }[notice] })

    if (unchanged) {
      report.notes.unchanged++
      return
    }
    report.notes[existing ? 'updated' : 'created']++
    if (this.#dryRun) return
    const set: DocMeta = { ...meta, files: dedupe(files), origin: { app: 'trilium', id: note.noteId, type: note.type, mime: note.mime, fingerprint }, ...(notice ? { notice } : {}) }
    this.#write([
      ...(existing ? [] : [{ id: stableId('create', note.noteId), docId, at: iso(note.created), kind: 'create' as const, doc: { type: ['file', 'image'].includes(note.type) ? 'file' : note.type === 'canvas' ? 'canvas' : 'note', space: 'perso' } }]),
      { id: stableId('meta', note.noteId, fingerprint), docId, at: iso(note.modified), kind: 'meta', set },
      ...changes,
    ])
  }

  #label = (noteId: string, name: string) => this.#attributes.get(noteId)?.find((a) => a.type === 'label' && a.name === name)?.value

  #meta(note: NoteRow): DocMeta {
    const links = this.#report.links
    const branches = this.#branches.get(note.noteId) ?? []
    const parents = branches
      .filter((b) => this.#notes.has(b.parentNoteId))
      .map((b) => ({ doc: stableId('note', b.parentNoteId), position: b.notePosition ?? 0, ...(b.prefix ? { prefix: clip(b.prefix, 500) } : {}) }))
    if (!this.#reachable.has(note.noteId) && parents.length === 0) parents.push({ doc: stableId(OUTSIDE), position: 0 })
    const atRoot = branches.find((b) => b.parentNoteId === 'root')
    if (branches.length > 1) links.clones++

    const attributes = this.#attributes.get(note.noteId) ?? []
    const labels = attributes.filter((a) => a.type === 'label').map((a) => ({ name: clip(a.name, 500), value: clip(a.value ?? '', 100_000) }))
    const relations = attributes.filter((a) => a.type === 'relation')
    links.labels += labels.length
    links.relations += relations.length
    links.brokenRelations += relations.filter((r) => !this.#notes.has(r.value)).length
    return {
      parents,
      ...(atRoot ? { root: { position: atRoot.notePosition ?? 0 } } : {}),
      labels,
      relations: relations.map((r) => ({ name: clip(r.name, 500), to: stableId('note', r.value) })),
    }
  }

  /** Rien n'est écarté en silence : ce qui n'a pas de place dans l'arborescence arrive dans ce dossier. */
  #outsideFolder() {
    const docId = stableId(OUTSIDE)
    const files: FileRef[] = []
    for (const a of this.#orphans) {
      const ref = this.#fileFor(a.attachmentId)
      if (!ref) {
        this.#report.files.skipped++
        continue
      }
      this.#report.files.kept++
      this.#report.files.bytes += ref.size
      files.push(ref)
    }
    if (this.#dryRun || this.#store.docInfo(docId)) return
    const doc = new Y.Doc()
    doc.getText(TITLE).insert(0, 'Trilium : hors arborescence')
    const at = new Date().toISOString()
    this.#write([
      { id: stableId('create', OUTSIDE), docId, at, kind: 'create', doc: { type: 'note', space: 'perso' } },
      { id: stableId('meta', OUTSIDE), docId, at, kind: 'meta', set: { root: { position: 1e9 }, files: dedupe(files) } },
      { id: stableId('edit', OUTSIDE), docId, at, kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc)), reason: 'Import depuis Trilium' },
    ])
  }

  /** Une note entière par transaction : elle est importée complètement, ou pas du tout. */
  #write(changes: ClientChange[]) {
    this.#store.pushAll(changes, AUTHOR, DEVICE)
  }
}

function dedupe(files: FileRef[]): FileRef[] {
  const seen = new Set<string>()
  return files.filter((f) => {
    const key = `${f.hash}:${f.name}`
    return !seen.has(key) && seen.add(key)
  })
}
function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key)
  if (list) list.push(value)
  else map.set(key, [value])
}
function groupBy<K, V>(values: V[], key: (v: V) => K): Map<K, V[]> {
  const out = new Map<K, V[]>()
  for (const v of values) push(out, key(v), v)
  return out
}
