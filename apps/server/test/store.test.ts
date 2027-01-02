import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import * as Y from 'yjs'
import { SCHEMA, START, TITLE, toBase64, type ClientChange, type SyncResponse } from '@seedmancer/core'
import { createApp } from '../src/app.ts'
import { Store } from '../src/store.ts'

const device = crypto.randomUUID()
const user = { kind: 'user', name: 'Ludo' } as const
let dir: string
let store: Store

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seedmancer-'))
  store = new Store(join(dir, 'test.db'))
})
afterEach(() => {
  store.close()
  rmSync(dir, { recursive: true })
})

const base = (docId: string) => ({ id: crypto.randomUUID(), docId, at: new Date().toISOString() })
const create = (docId: string): ClientChange => ({ ...base(docId), kind: 'create', doc: { type: 'note', space: 'perso' } })
const edit = (docId: string, text: string): ClientChange => {
  const doc = new Y.Doc()
  doc.getText(TITLE).insert(0, text)
  return { ...base(docId), kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc)) }
}
const mark = (docId: string, kind: 'trash' | 'restore' | 'purge'): ClientChange => ({ ...base(docId), kind })

test('renvoyer un changement déjà reçu ne crée pas de doublon', () => {
  const c = create(crypto.randomUUID())
  expect(store.push([c, c], user, device).map((r) => r.status)).toEqual(['accepted', 'duplicate'])
  expect(store.pull(START).changes).toHaveLength(1)
})

test('un changement invalide est refusé sans bloquer les autres', () => {
  const id = crypto.randomUUID()
  const bad = { ...base(id), kind: 'edit', update: toBase64(new Uint8Array([9, 9, 9, 9])) }
  expect(store.push([create(id), bad, null, edit(id, 'ok')], user, device).map((r) => r.status)).toEqual(['accepted', 'rejected', 'rejected', 'accepted'])
})

test("un appareil ne peut pas choisir l'auteur d'un changement", () => {
  const forged = { ...create(crypto.randomUUID()), author: { kind: 'user', name: 'Un autre' } }
  expect(store.push([forged], { kind: 'ai', name: 'Claude' }, device)[0]).toMatchObject({ status: 'rejected', reason: 'invalid' })
})

test('une purge exige la corbeille, efface le contenu du disque et empêche la note de revenir', () => {
  const id = crypto.randomUUID()
  const secret = 'phrase-tres-secrete-a-effacer'
  store.push([create(id), edit(id, secret)], user, device)
  const encoded = Buffer.from(secret).toString('base64').slice(4, -6)
  const onDisk = () => readdirSync(dir).filter((f) => f !== 'files').some((f) => {
    const raw = readFileSync(join(dir, f)).toString('latin1')
    return raw.includes(secret) || [0, 1, 2].some((o) => raw.includes(Buffer.from('x'.repeat(o) + secret).toString('base64').slice(4, -6)))
  })
  expect(encoded.length).toBeGreaterThan(20)
  expect(onDisk()).toBe(true)

  expect(store.push([mark(id, 'purge')], user, device)[0]).toMatchObject({ reason: 'not_trashed' })
  store.push([mark(id, 'trash'), mark(id, 'purge')], user, device)
  expect(store.pull(START).changes.map((c) => c.kind)).toEqual(['purge'])
  expect(onDisk()).toBe(false)
  expect(store.push([edit(id, 'retour'), create(id)], user, device).every((r) => r.status === 'rejected')).toBe(true)
})

test('le journal se lit par pages sans trou ni répétition', () => {
  const ids = Array.from({ length: 1203 }, () => crypto.randomUUID())
  for (let i = 0; i < ids.length; i += 500) store.push(ids.slice(i, i + 500).map(create), user, device)
  const seen: string[] = []
  let page = store.pull(START)
  seen.push(...page.changes.map((c) => c.docId))
  while (page.more) {
    page = store.pull(page.cursor)
    seen.push(...page.changes.map((c) => c.docId))
  }
  expect(seen).toEqual(ids)
})

test("l'API exige un jeton, et un jeton d'IA ne donne pas accès à la synchro", async () => {
  const app = createApp(store)
  const call = (token?: string, body: unknown = { schema: SCHEMA, generation: null, deviceId: device, cursor: START, changes: [] }) =>
    app.request('/api/sync', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    })
  expect((await call()).status).toBe(401)
  expect((await call('sm_faux')).status).toBe(401)
  expect((await call(store.addToken({ kind: 'ai', name: 'Claude' }))).status).toBe(403)
  const token = store.addToken(user)
  expect((await call(token, { schema: SCHEMA, nope: 1 })).status).toBe(400)
  expect((await call(token)).status).toBe(200)

  // Une app plus ancienne effacerait les blocs qu'elle ne connaît pas : elle ne reçoit rien.
  expect((await call(token, { deviceId: device, cursor: START, changes: [] })).status).toBe(426)

  const unknown = await call(token, { schema: SCHEMA, generation: '', deviceId: device, cursor: { seq: 42, id: crypto.randomUUID() }, changes: [] })
  expect((await unknown.json()) as SyncResponse).toEqual({ reset: true })
})
