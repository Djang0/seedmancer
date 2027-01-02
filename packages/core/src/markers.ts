import * as Y from 'yjs'

/** Nom du champ partagé des marqueurs d'une carte. Le changer rendrait les cartes existantes illisibles. */
export const MARKERS = 'markers'

/**
 * Marqueur d'une carte. `x` et `y` vont de 0 à 1 depuis le coin haut gauche :
 * la position reste juste si l'image est remplacée par une autre de taille différente.
 */
export type Marker = { id: string; x: number; y: number; title: string; text: string; note?: string }

const isText = (v: unknown): v is Y.Text => v instanceof Y.Text
const inside = (v: number) => Math.min(1, Math.max(0, v))

export function readMarkers(doc: Y.Doc): Marker[] {
  const out: Marker[] = []
  doc.getMap(MARKERS).forEach((m, id) => {
    if (!(m instanceof Y.Map)) return
    const [x, y, title, text, note] = ['x', 'y', 'title', 'text', 'note'].map((k) => m.get(k) as unknown)
    if (typeof x !== 'number' || typeof y !== 'number') return
    out.push({ id, x, y, title: isText(title) ? title.toString() : '', text: isText(text) ? text.toString() : '', ...(typeof note === 'string' ? { note } : {}) })
  })
  return out.sort((a, b) => a.title.localeCompare(b.title, 'fr') || a.id.localeCompare(b.id))
}

export function addMarker(doc: Y.Doc, { id, x, y, title, text, note }: Marker) {
  doc.transact(() => {
    const m = new Y.Map<unknown>()
    m.set('x', inside(x))
    m.set('y', inside(y))
    m.set('title', new Y.Text(title))
    m.set('text', new Y.Text(text))
    if (note) m.set('note', note)
    doc.getMap(MARKERS).set(id, m)
  })
}

export function moveMarker(doc: Y.Doc, id: string, x: number, y: number) {
  const m = doc.getMap(MARKERS).get(id)
  if (!(m instanceof Y.Map)) return
  doc.transact(() => {
    m.set('x', inside(x))
    m.set('y', inside(y))
  })
}

export function linkMarker(doc: Y.Doc, id: string, note: string | null) {
  const m = doc.getMap(MARKERS).get(id)
  if (!(m instanceof Y.Map)) return
  if (note) m.set('note', note)
  else m.delete('note')
}

/** Titre ou texte d'un marqueur, modifiable lettre par lettre pour que deux appareils fusionnent. */
export function markerText(doc: Y.Doc, id: string, field: 'title' | 'text'): Y.Text | null {
  const m = doc.getMap(MARKERS).get(id)
  const t = m instanceof Y.Map ? m.get(field) : null
  return isText(t) ? t : null
}

export const removeMarker = (doc: Y.Doc, id: string) => doc.getMap(MARKERS).delete(id)

/** Remet les marqueurs d'une ancienne version. Ceux qui n'ont pas changé ne sont pas touchés. */
export function restoreMarkers(doc: Y.Doc, old: Y.Doc) {
  const wanted = new Map(readMarkers(old).map((m) => [m.id, m]))
  const current = new Map(readMarkers(doc).map((m) => [m.id, m]))
  doc.transact(() => {
    for (const id of current.keys()) if (!wanted.has(id)) removeMarker(doc, id)
    for (const [id, m] of wanted) if (JSON.stringify(current.get(id)) !== JSON.stringify(m)) addMarker(doc, m)
  })
}
