import { expect, test } from 'vitest'
import { Ink, hits, widthAt, type Stroke } from '../src/model.ts'

const line: Stroke = { id: 'a', tool: 'pen', color: '#000', size: 4, points: [{ x: 0, y: 0, p: 0.5 }, { x: 100, y: 0, p: 0.5 }] }

test('la gomme touche le trait entre deux points, pas à côté', () => {
  expect(hits(line, 50, 5, 5)).toBe(true)
  expect(hits(line, 50, 20, 5)).toBe(false)
  expect(hits(line, 120, 0, 5)).toBe(false)
})

test('annuler puis refaire redonne exactement la même page', () => {
  const ink = new Ink()
  ink.commit([line])
  ink.commit([])
  ink.undo()
  expect(ink.strokes).toEqual([line])
  ink.redo()
  expect(ink.strokes).toEqual([])
  ink.undo()
  ink.commit([line, line])
  expect(ink.canRedo).toBe(false)
})

test('un trait très léger reste visible', () => {
  expect(widthAt(3, 0)).toBeGreaterThan(0.9)
  expect(widthAt(3, 1)).toBeGreaterThan(widthAt(3, 0.5))
})
