// Écrit des notes sans s'arrêter, jusqu'à être tué par le test. Une ligne par note confirmée.
import { writeSync } from 'node:fs'
import * as Y from 'yjs'
import { TITLE, toBase64 } from '@seedmancer/core'
import { Store } from '../src/store.ts'

const store = new Store(process.argv[2]!)
for (;;) {
  const docId = crypto.randomUUID()
  const doc = new Y.Doc()
  doc.getText(TITLE).insert(0, `Note ${docId}`)
  const base = () => ({ id: crypto.randomUUID(), docId, at: new Date().toISOString() })
  store.push([{ ...base(), kind: 'create', doc: { type: 'note', space: 'we-fly' } }, { ...base(), kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc)) }], { kind: 'user', name: 'Ludo' }, docId)
  writeSync(1, `${docId}\n`)
}
