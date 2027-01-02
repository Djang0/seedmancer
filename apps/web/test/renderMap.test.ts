import 'fake-indexeddb/auto'
import { expect, test } from 'vitest'
import * as Y from 'yjs'
import { BODY, readMarkers, type DocMeta, type FileRef } from '@seedmancer/core'
import { LocalStore, type Summary } from '../src/local.ts'
import { placePins, readOldMap } from '../src/renderMap.ts'

const file = (n: string, name: string, role: FileRef['role'] = 'main', size = 10): FileRef => ({ hash: n.repeat(64), name, mime: 'image/jpeg', size, role })
const texts = new Map<string, string>()
const note = (id: string, type: string, text = '', meta: DocMeta = {}): Summary => {
  texts.set(id, text)
  return { id, type: 'note', space: 'perso', title: id, excerpt: '', createdAt: '', updatedAt: '', trashed: false, meta: { origin: { app: 'trilium', id: `t_${id}`, type, mime: '', fingerprint: '0'.repeat(64) }, ...meta } } as Summary
}
const load = async (id: string) => {
  const doc = new Y.Doc()
  const block = new Y.XmlElement('codeBlock')
  block.insert(0, [new Y.XmlText(texts.get(id))])
  doc.getXmlFragment(BODY).push([block])
  return doc
}
const inside = (doc: string) => ({ parents: [{ doc, position: 0 }] })
const JSON_PINS = JSON.stringify([{ lat: 2563.05, lng: 750.93, title: 'Champsdorés', note: 'Champsdorés', link: { noteId: 't_ville', title: 'Champsdorés', path: 'root/x' } }])
const sample = (script: string) => [
  note('carte', 'render', '', { relations: [{ name: 'renderNote', to: 'rendu' }] }),
  note('rendu', 'code', '<div></div>', inside('carte')),
  note('script', 'code', script, inside('rendu')),
  note('pins', 'code', JSON_PINS, inside('rendu')),
  note('ville', 'text'),
  note('photo', 'image', '', { files: [file('a', 'faerun.jpg')] }),
  note('divers', 'text', '', { ...inside('carte'), files: [file('b', 'carte HD.jpg', 'attachment')] }),
]

test("l'image citée par le script est retrouvée, par identifiant ou par nom de pièce jointe", async () => {
  const byId = sample("const b = [[0,0],[3123, 4700]]; L.imageOverlay('api/images/t_photo/faerun.jpg', b)")
  const old = await readOldMap(byId[0]!, byId, load)
  expect(old).toEqual({ pins: [{ lat: 2563.05, lng: 750.93, title: 'Champsdorés', text: '', note: 'ville' }], images: [file('a', 'faerun.jpg')], size: { width: 4700, height: 3123 } })
  const byName = sample("fetch('api/attachments/xyz/image/carte%20HD.jpg')")
  expect(await readOldMap(byName[0]!, byName, load)).toMatchObject({ images: [file('b', 'carte HD.jpg', 'attachment')], size: null })
})

test('rien à reprendre sans marqueurs, sans lien de rendu, ou si la carte est déjà reprise', async () => {
  const notes = sample('')
  expect((await readOldMap(notes[0]!, notes, load))?.images).toEqual([])
  for (const meta of [{ relations: [] }, { map: { file: 'a'.repeat(64) } }]) {
    const other = { ...notes[0]!, meta: { ...notes[0]!.meta, ...meta } }
    expect(await readOldMap(other, notes, load)).toBeNull()
  }
  texts.set('pins', '{"a": 1}')
  expect(await readOldMap(notes[0]!, notes, load)).toBeNull()
})

test("reprise coupée entre les marqueurs et l'image : recommencer ne crée pas de doublon", async () => {
  const name = crypto.randomUUID()
  const size = { width: 4700, height: 3123 }
  const pins = [{ lat: 3123, lng: 2350, title: 'Nord', text: '' }]
  let store = await LocalStore.open(name)
  const id = await store.create()
  for (let attempt = 0; attempt < 2; attempt++) {
    const doc = await store.load(id)
    const before = Y.encodeStateVector(doc)
    placePins(doc, pins, size)
    await store.saveDraft(id, Y.encodeStateAsUpdate(doc, before), doc, 'Carte reprise de Trilium')
    store.close() // l'app est tuée avant d'inscrire l'image
    store = await LocalStore.open(name)
  }
  expect(readMarkers(await store.load(id))).toEqual([{ id: 'trilium-0', x: 0.5, y: 0, title: 'Nord', text: '' }])
  store.close()
})
