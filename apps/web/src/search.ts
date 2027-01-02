import { fold, hasLabels, parseQuery, plainText, type Query } from '@seedmancer/core'
import type { LocalStore, Summary } from './local.ts'

/**
 * Recherche dans tout le texte, sur l'appareil : elle marche hors ligne et voit ce qui n'est pas encore envoyé.
 * Les textes ne sont gardés qu'en mémoire. Une note purgée n'y laisse donc aucune trace.
 */
export class TextIndex {
  readonly #store: LocalStore
  readonly #texts = new Map<string, { raw: string; words: string }>()
  /** Nombre de changements vus par note : une lecture commencée avant un changement est jetée. */
  readonly #seen = new Map<string, number>()

  constructor(store: LocalStore) {
    this.#store = store
  }

  forget(ids: string[]) {
    for (const id of ids) {
      this.#texts.delete(id)
      this.#seen.set(id, (this.#seen.get(id) ?? 0) + 1)
    }
  }

  /** Lit les textes manquants. `onProgress` est appelé régulièrement, pour montrer les résultats au fil de l'eau. */
  async fill(ids: string[], onProgress: () => void, stopped: () => boolean = () => false) {
    let shown = Date.now()
    for (const id of ids) {
      if (stopped()) return
      if (this.#texts.has(id)) continue
      const seen = this.#seen.get(id)
      const doc = await this.#store.load(id)
      if (this.#seen.get(id) === seen) {
        const raw = plainText(doc).replace(/\s+/g, ' ')
        this.#texts.set(id, { raw, words: words(raw) })
      }
      doc.destroy()
      if (Date.now() - shown > 200) {
        shown = Date.now()
        onProgress()
      }
    }
    onProgress()
  }

  /** Passage qui correspond, ou null si la note ne correspond pas. */
  match(note: Summary, query: Query): string | null {
    const known = this.#texts.get(note.id)
    const labels = note.meta?.labels ?? []
    if (!hasLabels(labels, query)) return null
    const all = `${words(note.title)} ${known?.words ?? words(note.excerpt)} ${words(labels.map((l) => `${l.name} ${l.value}`).join(' '))}`
    const wanted = [...query.words, ...query.phrases.map((p) => p.join(' '))]
    if (!wanted.every((w) => all.includes(w))) return null
    if (!known) return note.excerpt
    const flat = fold(known.raw)
    const at = Math.max(-1, ...[...query.words, ...query.phrases.map((p) => p[0]!)].map((w) => flat.indexOf(w)))
    return at < 40 ? known.raw.slice(0, 140) : `…${known.raw.slice(at - 30, at + 110)}`
  }
}

const words = (s: string) => (fold(s).match(/[\p{L}\p{N}]+/gu) ?? []).join(' ')

export function findNotes(notes: Summary[], text: string, index: TextIndex): Summary[] {
  const query = parseQuery(text)
  const found = notes.flatMap((n) => {
    const excerpt = index.match(n, query)
    return excerpt === null ? [] : [{ note: { ...n, excerpt }, inTitle: query.words.length > 0 && query.words.every((w) => words(n.title).includes(w)) }]
  })
  return found.sort((a, b) => Number(b.inTitle) - Number(a.inTitle)).map((f) => f.note)
}
