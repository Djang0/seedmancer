import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test } from 'vitest'
import * as Y from 'yjs'
import { BODY, START, TITLE, plainText, replay, toBase64, type Change, type DocMeta } from '@seedmancer/core'
import { createApp } from '../src/app.ts'
import { Store } from '../src/store.ts'
import { convert } from '../src/trilium/convert.ts'
import { importTrilium, stableId } from '../src/trilium/import.ts'
import { TriliumJob } from '../src/trilium/job.ts'

const user = { kind: 'user', name: 'Ludo' } as const
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const backup = { name: 'b.db', modified: '2027-01-01T00:00:00.000Z', bytes: 1 }
let dir: string
let store: Store
let file: string

/** Base au format Trilium, réduite aux colonnes décrites dans sa documentation. */
function trilium(path: string) {
  const db = new DatabaseSync(path)
  db.exec(`
    CREATE TABLE notes (noteId TEXT PRIMARY KEY, title TEXT, isProtected INT DEFAULT 0, type TEXT, mime TEXT, blobId TEXT, isDeleted INT DEFAULT 0, deleteId TEXT, dateCreated TEXT, dateModified TEXT, utcDateCreated TEXT, utcDateModified TEXT);
    CREATE TABLE branches (branchId TEXT PRIMARY KEY, noteId TEXT, parentNoteId TEXT, notePosition INT, prefix TEXT, isExpanded INT, isDeleted INT DEFAULT 0, deleteId TEXT, utcDateModified TEXT);
    CREATE TABLE attributes (attributeId TEXT PRIMARY KEY, noteId TEXT, type TEXT, name TEXT, value TEXT, position INT, utcDateModified TEXT, isDeleted INT DEFAULT 0, deleteId TEXT, isInheritable INT DEFAULT 0);
    CREATE TABLE attachments (attachmentId TEXT PRIMARY KEY, ownerId TEXT, role TEXT, mime TEXT, title TEXT, isProtected INT DEFAULT 0, position INT DEFAULT 0, blobId TEXT, dateModified TEXT, utcDateModified TEXT, utcDateScheduledForErasureSince TEXT, isDeleted INT DEFAULT 0, deleteId TEXT);
    CREATE TABLE revisions (revisionId TEXT PRIMARY KEY, noteId TEXT, type TEXT, mime TEXT, title TEXT, isProtected INT DEFAULT 0, blobId TEXT, utcDateLastEdited TEXT, utcDateCreated TEXT, utcDateModified TEXT, dateLastEdited TEXT, dateCreated TEXT);
    CREATE TABLE blobs (blobId TEXT PRIMARY KEY, content TEXT, dateModified TEXT, utcDateModified TEXT);`)
  let n = 0
  const blob = (content: string | Uint8Array) => {
    const id = `blob${++n}`
    db.prepare('INSERT INTO blobs (blobId, content) VALUES (?, ?)').run(id, content)
    return id
  }
  return {
    db,
    blob,
    note(id: string, title: string, content: string | Uint8Array, { type = 'text', mime = 'text/html', parents = ['root'], isProtected = 0, isDeleted = 0 } = {}) {
      db.prepare(`INSERT INTO notes (noteId, title, type, mime, blobId, isProtected, isDeleted, utcDateCreated, utcDateModified) VALUES (?, ?, ?, ?, ?, ?, ?, '2024-03-01 10:00:00.000Z', '2025-06-01 12:30:00.000Z')`).run(id, title, type, mime, blob(content), isProtected, isDeleted)
      parents.forEach((p, i) => db.prepare('INSERT INTO branches (branchId, noteId, parentNoteId, notePosition) VALUES (?, ?, ?, ?)').run(`${p}_${id}`, id, p, (i + 1) * 10))
    },
    attachment(id: string, ownerId: string, title: string, content: Uint8Array, role = 'image', mime = 'image/png') {
      db.prepare('INSERT INTO attachments (attachmentId, ownerId, role, mime, title, blobId) VALUES (?, ?, ?, ?, ?, ?)').run(id, ownerId, role, mime, title, blob(content))
    },
    revision(id: string, noteId: string, title: string, content: string, date: string, extra = { type: 'text', mime: 'text/html' }) {
      db.prepare('INSERT INTO revisions (revisionId, noteId, type, mime, title, blobId, utcDateLastEdited, utcDateCreated) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, noteId, extra.type, extra.mime, title, blob(content), date, date)
    },
    attribute(noteId: string, type: string, name: string, value: string) {
      db.prepare('INSERT INTO attributes (attributeId, noteId, type, name, value, position) VALUES (?, ?, ?, ?, ?, 0)').run(`attr${++n}`, noteId, type, name, value)
    },
  }
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seedmancer-'))
  store = new Store(join(dir, 'seedmancer.db'))
  file = join(dir, 'trilium.db')
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true })
})

const journal = () => {
  const out: Change[] = []
  let page = store.pull(START)
  out.push(...page.changes)
  while (page.more) out.push(...(page = store.pull(page.cursor)).changes)
  return out
}
const textOf = (noteId: string) => plainText(replay(store.docInfo(stableId('note', noteId))!.updates))
const run = (dryRun = false) => importTrilium(file, store, { dryRun, backup })

function sample() {
  const t = trilium(file)
  t.note('dossier', 'Parapente', '', { type: 'book', mime: '' })
  t.note('vol', 'Vol à Coo', '<p>Plafond <strong>1800 m</strong>. Voir <a class="reference-link" href="#root/dossier/materiel">Matériel</a>.</p><figure class="image" style="width:50%"><img src="api/attachments/att1/image/carte.png"></figure>', { parents: ['dossier', 'root'] })
  t.note('materiel', 'Matériel', '<ul class="todo-list"><li><label class="todo-list__label"><input type="checkbox" disabled="disabled" checked="checked"><span class="todo-list__label__description">Casque</span></label></li><li><label class="todo-list__label"><input type="checkbox" disabled="disabled"><span class="todo-list__label__description">Radio</span></label></li></ul>', { parents: ['dossier'] })
  t.note('pdf', 'Manuel', Buffer.from('%PDF-1.4 test'), { type: 'file', mime: 'application/pdf', parents: ['materiel'] })
  t.note('dessin', 'Schéma', '{"elements":[]}', { type: 'canvas', mime: 'application/json' })
  t.note('recherche', 'Vols longs', '', { type: 'search', mime: '', parents: ['_search'] })
  t.note('_search', 'Historique', '', { type: 'doc', mime: '', parents: ['_hidden'] })
  t.note('supprimee', 'Supprimée', 'x', { isDeleted: 1 })
  t.note('secret', '…', 'xxxx', { isProtected: 1 })
  t.attachment('att1', 'vol', 'carte.png', PNG)
  t.attachment('exp1', 'dessin', 'canvas-export.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), 'image', 'image/svg+xml')
  t.attachment('perdu', 'supprimee', 'orphelin.txt', Buffer.from('orphelin'), 'file', 'text/plain')
  t.revision('r1', 'vol', 'Vol', '<p>Premier jet</p>', '2024-04-01 08:00:00.000Z')
  t.revision('r2', 'vol', 'Vol', '<p>Premier jet</p>', '2024-04-02 08:00:00.000Z')
  t.revision('r3', 'vol', 'Vol à Coo', '<p>Deuxième jet</p>', '2024-05-01 08:00:00.000Z')
  t.attribute('vol', 'label', 'site', 'Coo')
  t.attribute('vol', 'relation', 'internalLink', 'materiel')
  t.attribute('vol', 'relation', 'voile', 'disparue')
  t.attribute('recherche', 'label', 'searchString', '#site=Coo')
  return t
}

test("l'essai à blanc annonce exactement ce que l'import fera, sans rien écrire", async () => {
  sample().db.close()
  const plan = await run(true)
  expect(journal()).toEqual([])
  expect(store.filePath('0'.repeat(64))).toBeNull()
  const real = await run()
  expect({ ...real, dryRun: true }).toEqual(plan)
  expect(real).toMatchObject({
    notes: { found: 7, created: 6, skipped: 1 },
    versions: { found: 3, kept: 2, identical: 1, skipped: 0 },
    files: { found: 3, kept: 3, skipped: 0 },
    links: { labels: 2, relations: 2, brokenRelations: 1, clones: 1 },
  })
  expect(real.issues.map((i) => i.kind).sort()).toEqual(['protected', 'readonly', 'readonly'])
})

test('texte, mise en forme, liens, images, dossiers, dates et versions sont repris', async () => {
  sample().db.close()
  await run()
  const id = stableId('note', 'vol')
  const info = store.docInfo(id)!
  const doc = replay(info.updates)
  expect(doc.getText(TITLE).toString()).toBe('Vol à Coo')
  const xml = doc.getXmlFragment(BODY).toString()
  expect(xml).toContain('<bold>1800 m</bold>')
  expect(xml).toContain(`#/n/${stableId('note', 'materiel')}`)
  const image = info.meta.files!.find((f) => f.role === 'image')!
  expect(xml).toContain(image.hash)
  expect(xml).toContain('width="50%"')
  expect(store.filePath(image.hash)).not.toBeNull()
  expect(info.meta.parents).toEqual([{ doc: stableId('note', 'dossier'), position: 10 }])
  expect(info.meta.root).toEqual({ position: 20 })
  expect(info.meta.labels).toEqual([{ name: 'site', value: 'Coo' }])

  const changes = journal().filter((c) => c.docId === id)
  expect(changes.every((c) => c.author.kind === 'import')).toBe(true)
  const edits = changes.filter((c) => c.kind === 'edit')
  expect(edits.map((e) => e.at.slice(0, 10))).toEqual(['2024-04-01', '2024-05-01', '2025-06-01'])
  expect(plainText(replay(edits.slice(0, 1).map((e) => e.update)))).toBe('Premier jet')

  expect(replay(store.docInfo(stableId('note', 'materiel'))!.updates).getXmlFragment(BODY).toString()).toMatch(/checked="true".*Casque.*checked="false".*Radio/s)
  const pdf = store.docInfo(stableId('note', 'pdf'))!.meta
  expect(pdf.files).toMatchObject([{ role: 'main', mime: 'application/pdf', size: 13 }])
  expect(store.docInfo(stableId('note', 'dessin'))!.meta.files!.map((f) => f.role).sort()).toEqual(['original', 'preview'])
  // Ce qui n'est pas dans l'arborescence n'est pas perdu.
  const outside = store.docInfo(stableId('hors-arborescence'))!
  expect(outside.meta.files!.map((f) => f.name)).toEqual(['orphelin.txt'])
  expect(store.docInfo(stableId('note', 'recherche'))!.meta.parents).toEqual([{ doc: stableId('hors-arborescence'), position: 0 }])
  expect(textOf('recherche')).toBe('#site=Coo')
})

test("relancer ne crée pas de doublon, reprend les nouveautés et n'écrase jamais une note modifiée ici", async () => {
  const t = sample()
  await run()
  const before = journal().length
  expect((await run()).notes).toMatchObject({ created: 0, updated: 0, unchanged: 6 })
  expect(journal()).toHaveLength(before)

  const id = stableId('note', 'materiel')
  const doc = replay(store.docInfo(id)!.updates)
  const sv = Y.encodeStateVector(doc)
  doc.getText(TITLE).insert(0, 'Mon ')
  store.push([{ id: crypto.randomUUID(), docId: id, at: new Date().toISOString(), kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc, sv)) }], user, crypto.randomUUID())
  t.db.prepare("UPDATE notes SET blobId = ? WHERE noteId IN ('vol', 'materiel')").run(t.blob('<p>Réécrit dans Trilium</p>'))
  const again = await run()
  expect(again.notes).toMatchObject({ updated: 1, unchanged: 4, skipped: 2 })
  expect(again.issues.find((i) => i.kind === 'conflict')?.docId).toBe(id)
  expect(textOf('vol')).toBe('Réécrit dans Trilium')
  expect(textOf('materiel')).toContain('Casque')
})

test('une note purgée ne revient pas, et ses fichiers disparaissent du disque sauf si une autre note les utilise', async () => {
  const t = sample()
  t.note('copie', 'Même image', '<p>x</p><img src="api/attachments/att1/image/carte.png">')
  await run()
  const mark = (noteId: string, kind: 'trash' | 'purge') => ({ id: crypto.randomUUID(), docId: stableId('note', noteId), at: new Date().toISOString(), kind })
  const pdf = store.docInfo(stableId('note', 'pdf'))!.meta.files![0]!.hash
  const image = store.docInfo(stableId('note', 'vol'))!.meta.files!.find((f) => f.role === 'image')!.hash
  store.push([mark('pdf', 'trash'), mark('pdf', 'purge'), mark('vol', 'trash'), mark('vol', 'purge')], user, crypto.randomUUID())
  expect(store.filePath(pdf)).toBeNull()
  expect(store.filePath(image)).not.toBeNull()
  store.push([mark('copie', 'trash'), mark('copie', 'purge')], user, crypto.randomUUID())
  expect(store.filePath(image)).toBeNull()
  expect((await run()).issues.filter((i) => i.kind === 'purged')).toHaveLength(3)
  expect(store.docInfo(stableId('note', 'pdf'))!.state).toBe('purged')
})

const none = { note: () => null, file: () => null }
const text = (html: string) => convert(html, none).doc.textBetween(0, convert(html, none).doc.content.size, '|')

test.each([
  ['tableau', '<figure class="table"><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td><ul><li>x</li></ul></td></tr></tbody></table><figcaption>Légende</figcaption></figure>', ['A', 'B', '1', 'x', 'Légende']],
  ['liste imbriquée', '<ul><li>un<ul><li>deux</li></ul></li></ul>', ['un', 'deux']],
  ['tâche avec sous-liste', '<ul class="todo-list"><li><label class="todo-list__label"><input type="checkbox"><span class="todo-list__label__description">mère</span></label><ul class="todo-list"><li><label><input type="checkbox" checked><span>fille</span></label></li></ul></li></ul>', ['mère', 'fille']],
  ['code', '<pre><code class="language-application-javascript-env-frontend">a &lt; b\n  c</code></pre>', ['a < b\n  c']],
  ['balises inconnues', '<section><details><summary>Titre</summary><dl><dt>T</dt><dd>D</dd></dl></details></section>', ['Titre', 'T', 'D']],
  ['texte nu et gras', 'nu <b>gras</b><p>par</p>', ['nu gras', 'par']],
  ['formule', '<p>Soit <span class="math-tex">\\(x^2\\)</span></p>', ['\\(x^2\\)']],
])('conversion sans perte de texte : %s', (_name, html, expected) => {
  expect(convert(html, none).lostText).toEqual([])
  for (const e of expected) expect(text(html)).toContain(e)
})

test('encadrés et surlignage gardent leur sens, même imbriqués', () => {
  const { doc, simplified, lostText } = convert('<aside class="admonition warning"><p>Attention</p><ul><li>un</li></ul><aside class="admonition tip"><p>Astuce <mark>ici</mark></p></aside></aside><aside class="admonition maison"><p>Autre</p></aside>', none)
  const [first, second] = doc.toJSON().content as { type: string; attrs: { kind: string }; content: { type: string; attrs?: { kind: string } }[] }[]
  expect(first).toMatchObject({ type: 'callout', attrs: { kind: 'warning' } })
  expect(first!.content.map((c) => c.type)).toEqual(['paragraph', 'bulletList', 'callout'])
  expect(first!.content[2]!.attrs!.kind).toBe('tip')
  expect(JSON.stringify(first)).toContain('#fdfd77')
  expect(second).toMatchObject({ type: 'callout', attrs: { kind: 'note' } })
  expect(simplified).toEqual(['encadré « maison », devenu « note »'])
  expect(lostText).toEqual([])
})

test("aperçu de lien, lien dangereux et image absente : rien n'est perdu en silence", () => {
  const card = convert('<section class="link-embed" data-url="https://exemple.be/a" data-title="Un article" data-description="Résumé"></section>', none)
  expect(JSON.stringify(card.doc.toJSON())).toContain('https://exemple.be/a')
  expect(card.doc.textContent).toContain('Un article : Résumé')
  const bad = convert('<p><a href="javascript:alert(1)">clic</a><script>x()</script></p>', none)
  expect(JSON.stringify(bad.doc.toJSON())).not.toContain('javascript:')
  expect(bad.doc.textContent).toBe('clic')
  expect(convert('<img src="api/images/zzz/a.png">', none).missing).toHaveLength(1)
  expect(convert('<div class="truc" data-config="1"></div>', none).missing).toHaveLength(1)
})

test("l'import se lance par l'API, jamais sur la base active, et les fichiers exigent la clé", async () => {
  sample().db.close()
  const backups = join(dir, 'backup')
  mkdirSync(backups)
  const { copyFileSync } = await import('node:fs')
  copyFileSync(file, join(backups, 'backup-now.db'))
  copyFileSync(file, join(backups, 'document.db'))
  const app = createApp(store, new TriliumJob(store, backups, join(dir, 'import')))
  const headers = { authorization: `Bearer ${store.addToken(user)}`, 'content-type': 'application/json' }
  const state = async () => (await app.request('/api/import/trilium', { headers })).json() as Promise<{ backups: { name: string }[]; running: unknown; report: { notes: { created: number } } | null; error: string | null }>
  const start = (backup: string) => app.request('/api/import/trilium', { method: 'POST', headers, body: JSON.stringify({ backup, dryRun: false }) })
  expect((await state()).backups.map((b) => b.name)).toEqual(['backup-now.db'])
  expect((await start('document.db')).status).toBe(409)
  expect((await start('../seedmancer.db')).status).toBe(409)
  expect((await start('backup-now.db')).status).toBe(202)
  expect((await start('backup-now.db')).status).toBe(409)
  while ((await state()).running) await new Promise((r) => setTimeout(r, 10))
  const end = await state()
  expect(end.error).toBeNull()
  expect(end.report?.notes.created).toBe(6)

  const meta = store.docInfo(stableId('note', 'pdf'))!.meta as DocMeta
  const url = `/api/files/${meta.files![0]!.hash}`
  expect((await app.request(url)).status).toBe(401)
  const res = await app.request(url, { headers })
  expect(res.headers.get('content-type')).toBe('application/octet-stream')
  expect(await res.text()).toBe('%PDF-1.4 test')
  expect((await app.request('/api/files/..%2fseedmancer.db', { headers })).status).toBe(404)
})

test("après une remise à zéro, l'import reprend tout, même les notes purgées, et les clés restent valables", async () => {
  sample().db.close()
  const token = store.addToken(user)
  await run()
  const mark = (kind: 'trash' | 'purge') => ({ id: crypto.randomUUID(), docId: stableId('note', 'vol'), at: new Date().toISOString(), kind })
  store.push([mark('trash'), mark('purge')], user, crypto.randomUUID())
  const hash = store.docInfo(stableId('note', 'pdf'))!.meta.files![0]!.hash
  store.wipe()
  expect(journal()).toEqual([])
  expect(store.filePath(hash)).toBeNull()
  expect(store.authorOf(token)).toEqual(user)
  expect((await run()).notes).toMatchObject({ created: 6, skipped: 1 })
  expect(textOf('vol')).toContain('1800 m')
  expect(store.filePath(hash)).not.toBeNull()
})
