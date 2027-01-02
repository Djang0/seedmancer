import type { Doc } from 'yjs'
import { addMarker, plainText, type FileRef, type Marker } from '@seedmancer/core'
import type { Summary } from './local.ts'
import { arrange } from './Tree.tsx'

/**
 * Carte faite d'une note de rendu Trilium : un script, et une note JSON pour les marqueurs.
 * Tout est lu comme du texte. Le script n'est jamais exécuté.
 */
type Pin = { lat: number; lng: number; title: string; text: string; note?: string }
export type OldMap = {
  pins: Pin[]
  /** Images possibles, la plus probable d'abord. */
  images: FileRef[]
  /** Taille de la carte selon le script, si elle y figure. Sinon, celle de l'image. */
  size: { width: number; height: number } | null
}

/** Marqueurs au format `[{ lat, lng, title, note, link: { noteId } }]`, ou null si ce texte est autre chose. */
function readPins(text: string, byOrigin: Map<string, Summary>): Pin[] | null {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    return null
  }
  if (!Array.isArray(data) || data.length === 0) return null
  const pins: Pin[] = []
  for (const raw of data as Record<string, unknown>[]) {
    if (!Number.isFinite(raw?.lat) || !Number.isFinite(raw?.lng)) return null
    const title = typeof raw.title === 'string' ? raw.title : ''
    const text = typeof raw.note === 'string' && raw.note !== title ? raw.note : ''
    const linked = byOrigin.get(String((raw.link as { noteId?: unknown } | null)?.noteId ?? ''))
    pins.push({ lat: raw.lat as number, lng: raw.lng as number, title, text, ...(linked ? { note: linked.id } : {}) })
  }
  return pins
}

export async function readOldMap(note: Summary, notes: Summary[], load: (id: string) => Promise<Doc>): Promise<OldMap | null> {
  if (note.meta?.origin?.type !== 'render' || note.meta.map) return null
  const alive = notes.filter((n) => !n.trashed)
  const byId = new Map(alive.map((n) => [n.id, n]))
  const byOrigin = new Map(alive.flatMap((n) => (n.meta?.origin ? [[n.meta.origin.id, n] as const] : [])))
  const { children } = arrange(alive)

  // La page affichée et ce qu'elle contient. Les autres notes rangées ici n'ont rien à voir avec la carte.
  const scope = new Set<Summary>()
  const visit = (n: Summary | undefined) => {
    if (!n || scope.has(n)) return
    scope.add(n)
    for (const c of children.get(n.id) ?? []) visit(c.note)
  }
  for (const r of note.meta.relations ?? []) if (r.name === 'renderNote') visit(byId.get(r.to))

  let pins: Pin[] | null = null
  let code = ''
  for (const n of scope) {
    if (n.meta?.origin?.type !== 'code') continue
    const text = plainText(await load(n.id))
    const found = readPins(text, byOrigin)
    if (found) pins ??= found
    else code += `${text}\n`
  }
  if (!pins) return null

  const isImage = (f: FileRef) => f.mime.startsWith('image/') && f.role !== 'preview' && f.role !== 'version'
  const named = [...code.matchAll(/api\/(?:images|attachments|notes)\/(\w+)(?:\/(?:image|download|open)?\/?([^'"`?#\s)]*))?/g)]
  const cited = named.flatMap(([, id, name]) => {
    const own = byOrigin.get(id!)?.meta?.files?.filter((f) => f.role === 'main')
    const decoded = name ? safeDecode(name) : ''
    return own ?? (decoded ? alive.flatMap((n) => (n.meta?.files ?? []).filter((f) => f.name === decoded)) : [])
  })
  const near = [note, ...scope].flatMap((n) => n.meta?.files ?? []).sort((a, b) => b.size - a.size)
  const images = [...new Map([...cited, ...near].filter(isImage).map((f) => [f.hash, f])).values()]
  const bounds = code.match(/\[\s*\[\s*0\s*,\s*0\s*\]\s*,\s*\[\s*(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?)\s*\]\s*\]/)
  return { pins, images, size: bounds ? { height: Number(bounds[1]), width: Number(bounds[2]) } : null }
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Place les marqueurs. Leur identifiant est fixe : recommencer après une coupure ne crée pas de doublon. */
export function placePins(doc: Doc, pins: Pin[], size: { width: number; height: number }) {
  doc.transact(() => pins.forEach((p, i) => {
    const marker: Marker = { id: `trilium-${i}`, x: p.lng / size.width, y: 1 - p.lat / size.height, title: p.title, text: p.text, ...(p.note ? { note: p.note } : {}) }
    addMarker(doc, marker)
  }))
}
