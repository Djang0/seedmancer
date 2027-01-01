import { expect, test } from 'vitest'
import * as Y from 'yjs'
import { setText } from '../src/session.ts'

test.each([['', 'bonjour'], ['bonjour', 'bon jour'], ['aaa', 'aa'], ['idée 😀 ici', 'idée 😁 ici'], ['😀', '😁😀'], ['abc', '']])('titre « %s » → « %s »', (from, to) => {
  const text = new Y.Doc().getText('t')
  text.insert(0, from)
  setText(text, to)
  expect(text.toString()).toBe(to)
})

test('deux titres modifiés en parallèle fusionnent', () => {
  const a = new Y.Doc()
  a.getText('t').insert(0, 'vol du soir')
  const b = new Y.Doc()
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
  setText(a.getText('t'), 'Premier vol du soir')
  setText(b.getText('t'), 'vol du soir à Coo')
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
  expect(a.getText('t').toString()).toBe('Premier vol du soir à Coo')
})
