import 'fake-indexeddb/auto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import * as Y from 'yjs'
import { BODY, TITLE, addMarker, markerText, moveMarker, plainText, readMarkers, removeMarker, restoreMarkers, titleOf, toBase64 } from '@seedmancer/core'
import { SCHEMA } from '@seedmancer/core'
import { createApp } from '../../server/src/app.ts'
import { Store } from '../../server/src/store.ts'
import { LocalStore } from '../src/local.ts'
import { TextIndex, findNotes } from '../src/search.ts'
import { exchange, type Send } from '../src/sync.ts'

/** Vrai serveur, vraie base SQLite, et un appareil par base IndexedDB. Seul le réseau est simulé. */

let dir: string
let server: Store
let token: string
let send: Send
const open: LocalStore[] = []

function boot(file: string) {
  server = new Store(join(dir, file))
  token = server.addToken({ kind: 'user', name: 'Ludo' }, 'x'.repeat(40))
  const app = createApp(server)
  send = async (path, init) => app.request(path, init)
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seedmancer-'))
  boot('a.db')
})
afterEach(() => {
  open.splice(0).forEach((s) => s.close())
  server.close()
  rmSync(dir, { recursive: true })
})

async function device(name: string = crypto.randomUUID()) {
  const store = await LocalStore.open(name)
  open.push(store)
  return Object.assign(store, { dbName: name })
}
async function type(store: LocalStore, docId: string, text: string, reason?: string) {
  const doc = await store.load(docId)
  const before = Y.encodeStateVector(doc)
  const p = new Y.XmlElement('paragraph')
  p.insert(0, [new Y.XmlText(text)])
  doc.getXmlFragment(BODY).push([p])
  if (!titleOf(doc)) doc.getText(TITLE).insert(0, 'Titre')
  await store.saveDraft(docId, Y.encodeStateAsUpdate(doc, before), doc, reason)
}
const read = async (store: LocalStore, id: string) => plainText(await store.load(id)).split('\n').sort()
const sync = (store: LocalStore, via = send) => exchange(store, token, via)

test("deux appareils hors ligne modifient la même note, l'app est fermée de force : rien n'est perdu", async () => {
  const mac = await device()
  const ipad = await device()
  const id = await mac.create()
  await type(mac, id, 'commun')
  await sync(mac)
  await sync(ipad)

  await type(mac, id, 'écrit sur le Mac')
  await type(ipad, id, "écrit sur l'iPad")
  ipad.close() // aucune synchro, aucun enregistrement de dernière minute
  const reopened = await device(ipad.dbName)
  expect(await read(reopened, id)).toContain("écrit sur l'iPad")

  await sync(mac)
  await sync(reopened)
  await sync(mac)
  const expected = ['commun', "écrit sur l'iPad", 'écrit sur le Mac'].sort()
  expect(await read(mac, id)).toEqual(expected)
  expect(await read(reopened, id)).toEqual(expected)
  expect(await reopened.unsynced()).toEqual({ waiting: 0, rejected: 0 })
})

test('une réponse perdue en route ne crée ni perte ni doublon', async () => {
  const a = await device()
  const id = await a.create()
  await type(a, id, 'une seule fois')
  const cut: Send = async (p, i) => {
    await send(p, i) // le serveur a bien reçu…
    throw new TypeError('réseau coupé') // …mais l'appareil ne le sait pas
  }
  expect(await sync(a, cut)).toBe('offline')
  expect((await a.unsynced()).waiting).toBe(2)
  await type(a, id, 'puis la suite')
  expect(await sync(a)).toBe('idle')
  const b = await device()
  await sync(b)
  expect(await read(b, id)).toEqual(['puis la suite', 'une seule fois'])
  expect(await b.versions(id)).toHaveLength(2)
})

test('des appareils très actifs, avec un réseau qui lâche au hasard, finissent identiques', async () => {
  let seed = 7
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
  const flaky: Send = async (p, i) => {
    if (random() < 0.25) throw new TypeError('envoi coupé')
    const r = await send(p, i)
    if (random() < 0.25) throw new TypeError('réponse coupée')
    return r
  }
  const devices = [await device(), await device(), await device()]
  const id = await devices[0]!.create()
  await sync(devices[0]!)
  for (const d of devices) await sync(d)
  const written: string[] = []
  for (let i = 0; i < 120; i++) {
    const n = Math.floor(random() * 3)
    if (random() < 0.6) {
      written.push(`ligne ${i}`)
      await type(devices[n]!, id, `ligne ${i}`)
    } else if (random() < 0.3) {
      devices[n]!.close()
      devices[n] = await device((devices[n] as unknown as { dbName: string }).dbName)
    } else await sync(devices[n]!, flaky)
  }
  for (let round = 0; round < 2; round++) for (const d of devices) await sync(d)
  for (const d of devices) expect(await read(d, id)).toEqual([...written].sort())
})

test("si le serveur repart d'une base vide, les appareils lui rendent toutes les notes", async () => {
  const a = await device()
  const id = await a.create()
  await type(a, id, 'précieux')
  await sync(a)
  server.close()
  boot('neuve.db')
  await type(a, id, 'écrit pendant la panne')
  expect(await sync(a)).toBe('idle')
  const b = await device()
  await sync(b)
  expect(await read(b, id)).toEqual(['précieux', 'écrit pendant la panne'].sort())
})

test('corbeille, restauration, puis purge propagée même à un appareil resté hors ligne', async () => {
  const a = await device()
  const b = await device()
  const id = await a.create()
  await type(a, id, 'texte')
  await sync(a)
  await sync(b)

  await a.mark(id, 'trash')
  await sync(a)
  await sync(b)
  expect((await b.list())[0]?.trashed).toBe(true)
  await b.mark(id, 'restore')
  await sync(b)
  await sync(a)
  expect((await a.list())[0]?.trashed).toBe(false)
  expect(await read(a, id)).toEqual(['texte'])

  await type(b, id, 'modifié hors ligne')
  await a.mark(id, 'trash')
  await a.mark(id, 'purge')
  await sync(a)
  expect(await sync(b)).toBe('idle')
  expect(await a.list()).toEqual([])
  expect(await b.list()).toEqual([])
  expect(plainText(await b.load(id))).toBe('')
  expect(await b.unsynced()).toEqual({ waiting: 0, rejected: 0 })
})

test("l'historique garde chaque version, avec son auteur et sa raison", async () => {
  const a = await device()
  const id = await a.create()
  await type(a, id, 'v1')
  await sync(a)
  await type(a, id, 'v2')
  await type(a, id, 'v3', "Retour à la version d'hier")
  const versions = await (await sync(a), a.versions(id))
  expect(versions).toHaveLength(3)
  expect(versions[0]).toMatchObject({ author: { kind: 'user', name: 'Ludo' }, reason: "Retour à la version d'hier" })
  expect(plainText(await a.loadVersion(id, versions[2]!.id))).toBe('v1')
  expect(plainText(await a.loadVersion(id, versions[1]!.id)).split('\n').sort()).toEqual(['v1', 'v2'])
})

test('plus de changements que ne peut en porter un seul échange', async () => {
  const a = await device()
  for (let i = 0; i < 620; i++) await a.create()
  expect(await sync(a)).toBe('idle')
  const b = await device()
  expect(await sync(b)).toBe('idle')
  expect(await b.list()).toHaveLength(620)
  expect(await a.unsynced()).toEqual({ waiting: 0, rejected: 0 })
})

test("les informations d'une note suivent la synchro, le dernier changement l'emporte champ par champ", async () => {
  const a = await device()
  const id = await a.create()
  await type(a, id, 'texte')
  await sync(a)
  const folder = crypto.randomUUID()
  const set = (meta: object) => server.push([{ id: crypto.randomUUID(), docId: id, at: new Date().toISOString(), kind: 'meta', set: meta }], { kind: 'import', name: 'Trilium' }, crypto.randomUUID())
  expect(set({ labels: [{ name: 'site', value: 'Coo' }], parents: [] })[0]?.status).toBe('accepted')
  set({ parents: [{ doc: folder, position: 1 }] })
  expect(set({ files: [{ hash: '0'.repeat(64), name: 'x', mime: 'x', size: 1, role: 'image' }] })[0]).toMatchObject({ reason: 'invalid' })
  await sync(a)
  expect((await a.list())[0]?.meta).toEqual({ labels: [{ name: 'site', value: 'Coo' }], parents: [{ doc: folder, position: 1 }] })
  await a.mark(id, 'trash')
  await sync(a)
  set({ labels: [] })
  await sync(a)
  expect((await a.list())[0]).toMatchObject({ trashed: true, meta: { labels: [] } })
})

test("une app d'une autre version n'échange rien et garde ce qui attend", async () => {
  const a = await device()
  const id = await a.create()
  await type(a, id, 'en attente')
  const older: Send = (p, i) => send(p, { ...i, body: JSON.stringify({ ...JSON.parse(String(i.body)), schema: SCHEMA - 1 }) })
  expect(await sync(a, older)).toBe('outdated')
  expect((await a.unsynced()).waiting).toBe(2)
  expect(await sync(a)).toBe('idle')
})

test('remise à zéro : aucun appareil ne renvoie les anciennes notes, même resté hors ligne', async () => {
  const a = await device()
  const b = await device()
  const id = await a.create()
  await type(a, id, 'à effacer')
  await sync(a)
  await sync(b)
  await type(b, id, 'modifié hors ligne')
  await b.create()

  expect(server.wipe()).toBe(1)
  // Réponse perdue en route : l'appareil se videra au prochain essai.
  expect(await sync(a, async (p, i) => { await send(p, i); throw new TypeError('coupé') })).toBe('offline')
  expect(await sync(a)).toBe('idle')
  expect(await a.list()).toEqual([])
  const fresh = await a.create()
  await type(a, fresh, 'nouveau départ')
  await sync(a)
  expect(await sync(b)).toBe('idle')
  expect((await b.list()).map((n) => n.id)).toEqual([fresh])
  expect(plainText(await b.load(id))).toBe('')
  expect(await b.unsynced()).toEqual({ waiting: 0, rejected: 0 })

  server.wipe()
  const late = await device()
  const kept = await late.create() // jamais synchronisé : rien à effacer
  await sync(late)
  expect((await late.list()).map((n) => n.id)).toEqual([kept])
})

test("seule une remise à zéro voulue vide un appareil : un serveur perdu est toujours reconstruit", async () => {
  const a = await device()
  server.wipe()
  const id = await a.create()
  await type(a, id, 'précieux')
  await sync(a)
  server.close()
  boot('neuve-apres-remise.db')
  expect(await sync(a)).toBe('idle')
  expect(await read(a, id)).toEqual(['précieux'])
  const b = await device()
  await sync(b)
  expect(await read(b, id)).toEqual(['précieux'])
})

test("un appareil d'avant les générations est vidé aussi", async () => {
  const a = await device()
  const id = await a.create()
  await sync(a)
  await a.setMeta('generation', undefined)
  server.wipe()
  await sync(a)
  expect(await a.list()).toEqual([])
  expect(id).toBeTruthy()
})

/* Cartes */

async function sendImage(bytes = new Uint8Array([1, 2, 3])) {
  const r = await send('/api/files', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: bytes })
  return ((await r.json()) as { hash: string }).hash
}
const mapOf = (hash: string) => ({ files: [{ hash, name: 'carte.png', mime: 'image/png', size: 3, role: 'main' as const }], map: { file: hash } })
async function change(store: LocalStore, id: string, fn: (doc: Y.Doc) => void) {
  const doc = await store.load(id)
  const before = Y.encodeStateVector(doc)
  fn(doc)
  await store.saveDraft(id, Y.encodeStateAsUpdate(doc, before), doc)
}

test("carte : deux appareils hors ligne, l'app est fermée de force, aucun marqueur n'est perdu", async () => {
  const mac = await device()
  const ipad = await device()
  const hash = await sendImage()
  const id = await mac.create('map', 'perso', mapOf(hash))
  await change(mac, id, (d) => addMarker(d, { id: 'eau', x: 0.2, y: 0.3, title: 'Eauprofonde', text: '' }))
  await sync(mac)
  await sync(ipad)
  expect((await ipad.list())[0]).toMatchObject({ type: 'map', meta: { map: { file: hash } } })

  await change(mac, id, (d) => moveMarker(d, 'eau', 0.25, 2))
  await change(ipad, id, (d) => {
    markerText(d, 'eau', 'text')!.insert(0, 'Port')
    addMarker(d, { id: 'suzail', x: 0.5, y: 0.5, title: 'Suzail', text: '' })
  })
  ipad.close()
  const reopened = await device(ipad.dbName)
  await sync(mac, async (p, i) => { await send(p, i); throw new TypeError('coupé') })
  await sync(reopened)
  await sync(mac)
  await sync(reopened)
  for (const d of [mac, reopened]) {
    expect(readMarkers(await d.load(id))).toEqual([
      { id: 'eau', x: 0.25, y: 1, title: 'Eauprofonde', text: 'Port' },
      { id: 'suzail', x: 0.5, y: 0.5, title: 'Suzail', text: '' },
    ])
    expect(await d.unsynced()).toEqual({ waiting: 0, rejected: 0 })
  }
  expect((await mac.list())[0]?.excerpt).toBe('Eauprofonde Port Suzail')
})

test("carte : une ancienne version rend les marqueurs retirés et déplacés", async () => {
  const old = new Y.Doc()
  addMarker(old, { id: 'a', x: 0.1, y: 0.1, title: 'A', text: 'un' })
  addMarker(old, { id: 'b', x: 0.2, y: 0.2, title: 'B', text: '' })
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(old))
  removeMarker(doc, 'a')
  moveMarker(doc, 'b', 0.9, 0.9)
  addMarker(doc, { id: 'c', x: 0, y: 0, title: 'C', text: '' })
  restoreMarkers(doc, old)
  expect(readMarkers(doc)).toEqual(readMarkers(old))
})

test("si le serveur est perdu, l'appareil lui rend la carte avec son image, même si le réseau lâche", async () => {
  const a = await device()
  const bytes = new Uint8Array([9, 8, 7])
  const hash = await sendImage(bytes)
  const id = await a.create('map', 'perso', mapOf(hash))
  await sync(a)
  rmSync(join(dir, 'files'), { recursive: true })
  server.close()
  boot('neuve.db')
  const kept = async (h: string) => (h === hash ? bytes.buffer : null)
  const cut: Send = (p, i) => (p === '/api/files' ? Promise.reject(new TypeError('coupé')) : send(p, i))
  expect(await exchange(a, token, cut, kept)).toBe('offline')
  expect(await exchange(a, token, send, kept)).toBe('idle')
  expect(await a.unsynced()).toEqual({ waiting: 0, rejected: 0 })
  expect(server.filePath(hash)).toBeTruthy()
  const b = await device()
  await sync(b)
  expect((await b.list())[0]).toMatchObject({ id, meta: { map: { file: hash } } })
})

test("envoi d'un fichier : réservé à l'utilisateur, jamais vide", async () => {
  const post = (key: string, body: Uint8Array<ArrayBuffer>) => send('/api/files', { method: 'POST', headers: { authorization: `Bearer ${key}` }, body })
  const ai = server.addToken({ kind: 'ai', name: 'Claude' }, 'y'.repeat(40))
  expect((await post('inconnu', new Uint8Array([1]))).status).toBe(401)
  expect((await post(ai, new Uint8Array([1]))).status).toBe(403)
  expect((await post(token, new Uint8Array())).status).toBe(400)
})

/** Proposition d'une IA : ajoute un paragraphe. */
async function propose(from: LocalStore, docId: string, text: string) {
  const doc = await from.load(docId)
  const before = Y.encodeStateVector(doc)
  const p = new Y.XmlElement('paragraph')
  p.insert(0, [new Y.XmlText(text)])
  doc.getXmlFragment(BODY).push([p])
  const id = crypto.randomUUID()
  const r = server.push([{ id, docId, at: new Date().toISOString(), kind: 'propose', update: toBase64(Y.encodeStateAsUpdate(doc, before)), reason: 'Complément' }], { kind: 'ai', name: 'Claude', project: 'we-fly' }, crypto.randomUUID())
  expect(r[0]?.status).toBe('accepted')
  return id
}

test("accepter une proposition : l'app tuée juste après, puis une réponse perdue, ne laissent ni perte ni doublon", async () => {
  const a = await device()
  const id = await a.create()
  await type(a, id, 'de moi')
  await sync(a)
  const proposal = await propose(a, id, "de l'IA")
  await sync(a)
  expect((await a.list())[0]).toMatchObject({ proposals: 1, trashed: false })
  expect(await read(a, id)).toEqual(['de moi'])

  await type(a, id, 'frappe non envoyée')
  await a.answer(id, proposal, true)
  await a.answer(id, proposal, true) // double appui
  a.close()
  const reopened = await device(a.dbName)
  const expected = ['de moi', "de l'IA", 'frappe non envoyée'].sort()
  expect(await read(reopened, id)).toEqual(expected)
  expect(await reopened.proposals(id)).toEqual([])

  const cut: Send = async (p, i) => { await send(p, i); throw new TypeError('réseau coupé') }
  expect(await sync(reopened, cut)).toBe('offline')
  expect(await sync(reopened)).toBe('idle')
  const b = await device()
  await sync(b)
  expect(await read(b, id)).toEqual(expected)
  expect(await b.proposals(id)).toEqual([])
  const versions = await b.versions(id)
  expect(versions).toHaveLength(3)
  expect(versions[0]).toMatchObject({ author: { name: 'Ludo' }, proposedBy: { name: 'Claude', project: 'we-fly' }, reason: 'Complément' })
})

test('refusée, une proposition disparaît partout sans toucher au texte ; acceptée ailleurs hors ligne, elle est appliquée une seule fois', async () => {
  const a = await device()
  const b = await device()
  const id = await a.create()
  await type(a, id, 'texte')
  await sync(a)
  const first = await propose(a, id, 'non')
  const second = await propose(a, id, 'oui')
  await sync(a)
  await sync(b)
  await a.answer(id, first, false)
  await a.answer(id, second, true)
  await b.answer(id, second, true)
  for (const d of [a, b, a]) await sync(d)
  for (const d of [a, b]) {
    expect(await read(d, id)).toEqual(['oui', 'texte'])
    expect(await d.proposals(id)).toEqual([])
    expect(await d.unsynced()).toEqual({ waiting: 0, rejected: 0 })
  }
})

test("espace et confidentialité : gardés après une coupure, et rendus à un serveur reparti d'une base vide", async () => {
  const a = await device()
  const ids = [await a.create(), await a.create()]
  for (const id of ids) await type(a, id, 'rafales')
  await sync(a)
  await a.describe(ids, { space: 'we-fly' })
  await a.describe([ids[1]!], { localOnly: true })
  a.close()
  const reopened = await device(a.dbName)
  expect((await reopened.list()).map((n) => n.space)).toEqual(['we-fly', 'we-fly'])
  await propose(reopened, ids[0]!, 'à garder')
  await sync(reopened)
  expect(server.search('we-fly', 'rafales').map((f) => f.id)).toEqual([ids[0]])

  server.close()
  boot('neuve.db')
  expect(await sync(reopened)).toBe('idle')
  expect(server.search('we-fly', 'rafales').map((f) => f.id)).toEqual([ids[0]])
  expect(server.search('perso', 'rafales')).toEqual([])
  expect(await reopened.proposals(ids[0]!)).toHaveLength(1)
  expect(await reopened.unsynced()).toEqual({ waiting: 0, rejected: 0 })
})

test('recherche sur l\'appareil : tout le texte, même pas encore envoyé, et rien après une purge', async () => {
  const a = await device()
  const id = await a.create()
  await type(a, id, `${'début '.repeat(60)}mot caché à la fin, l'été venu`)
  const index = new TextIndex(a)
  a.subscribe((ids) => index.forget(ids))
  const find = async (q: string) => {
    const notes = await a.list()
    await index.fill(notes.map((n) => n.id), () => {})
    return findNotes(notes, q, index)
  }
  expect((await find('CACHE ete'))[0]?.excerpt).toMatch(/^….*mot caché/)
  expect(await find('"à la fin"')).toHaveLength(1)
  expect(await find('absent')).toEqual([])
  await type(a, id, 'ajout')
  expect(await find('ajout')).toHaveLength(1)
  await a.mark(id, 'trash')
  await a.mark(id, 'purge')
  expect(await find('caché')).toEqual([])
})
