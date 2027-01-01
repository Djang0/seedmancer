/** Coordonnées de page (1000 unités de large, format A4), indépendantes de l'écran. */
export type Point = { x: number; y: number; p: number }
export type Tool = 'pen' | 'highlighter' | 'eraser'
export type Stroke = { id: string; tool: 'pen' | 'highlighter'; color: string; size: number; points: Point[] }

export const PAGE_WIDTH = 1000
export const PAGE_HEIGHT = 1414

/** Largeur du trait : une pression légère donne un trait fin, sans jamais disparaître. */
export const widthAt = (size: number, pressure: number) => size * (0.35 + 1.1 * Math.min(1, Math.max(0, pressure)) ** 0.8)

export type Box = { x0: number; y0: number; x1: number; y1: number }
export function boxOf(stroke: Stroke): Box {
  const pad = stroke.size * 1.5
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity }
  for (const { x, y } of stroke.points) {
    box.x0 = Math.min(box.x0, x - pad)
    box.y0 = Math.min(box.y0, y - pad)
    box.x1 = Math.max(box.x1, x + pad)
    box.y1 = Math.max(box.y1, y + pad)
  }
  return box
}

function segmentDistance(px: number, py: number, a: Point, b: Point): number {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = dx * dx + dy * dy
  const t = len === 0 ? 0 : Math.min(1, Math.max(0, ((px - a.x) * dx + (py - a.y) * dy) / len))
  return Math.hypot(px - a.x - t * dx, py - a.y - t * dy)
}

export function hits(stroke: Stroke, x: number, y: number, radius: number): boolean {
  const box = boxOf(stroke)
  if (x < box.x0 - radius || x > box.x1 + radius || y < box.y0 - radius || y > box.y1 + radius) return false
  const reach = radius + stroke.size / 2
  const { points } = stroke
  if (points.length === 1) return Math.hypot(x - points[0]!.x, y - points[0]!.y) <= reach
  for (let i = 1; i < points.length; i++) if (segmentDistance(x, y, points[i - 1]!, points[i]!) <= reach) return true
  return false
}

/** Page de traits avec annulation. Chaque geste est une seule étape. */
export class Ink {
  strokes: Stroke[] = []
  #past: Stroke[][] = []
  #future: Stroke[][] = []

  get canUndo() { return this.#past.length > 0 }
  get canRedo() { return this.#future.length > 0 }

  commit(next: Stroke[]) {
    this.#past.push(this.strokes)
    if (this.#past.length > 200) this.#past.shift()
    this.#future = []
    this.strokes = next
  }
  undo() {
    const previous = this.#past.pop()
    if (!previous) return
    this.#future.push(this.strokes)
    this.strokes = previous
  }
  redo() {
    const next = this.#future.pop()
    if (!next) return
    this.#past.push(this.strokes)
    this.strokes = next
  }
}
