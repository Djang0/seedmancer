import * as Y from 'yjs'
import { fromBase64 } from './encoding.ts'
import { readMarkers } from './markers.ts'

/** Noms des champs partagés d'une note. Les changer rendrait les notes existantes illisibles. */
export const TITLE = 'title'
export const BODY = 'body'

/** Reconstruit une note à partir de ses mises à jour, dans l'ordre du journal. */
export function replay(updates: Iterable<string | Uint8Array>, doc = new Y.Doc()): Y.Doc {
  doc.transact(() => {
    for (const u of updates) Y.applyUpdate(doc, typeof u === 'string' ? fromBase64(u) : u)
  }, 'replay')
  return doc
}

export function isValidUpdate(update: string): boolean {
  try {
    Y.decodeUpdate(fromBase64(update))
    return true
  } catch {
    return false
  }
}

export function titleOf(doc: Y.Doc): string {
  return doc.getText(TITLE).toString().trim()
}

/** Texte brut du corps, puis des marqueurs si la note est une carte, un bloc par ligne. Sert aux extraits et, plus tard, à la recherche. */
export function plainText(doc: Y.Doc): string {
  const walk = (node: Y.XmlFragment | Y.XmlElement | Y.XmlText): string => {
    if (node instanceof Y.XmlText) {
      return node.toDelta().map((d: { insert?: unknown }) => (typeof d.insert === 'string' ? d.insert : '')).join('')
    }
    const children = node.toArray().map((c) => (c instanceof Y.XmlHook ? '' : walk(c as Y.XmlElement)))
    const inline = node.toArray().every((c) => c instanceof Y.XmlText)
    return children.join(inline ? '' : '\n')
  }
  const markers = readMarkers(doc).flatMap((m) => [m.title, m.text]).filter(Boolean)
  return [walk(doc.getXmlFragment(BODY)), ...markers].join('\n').trim()
}
