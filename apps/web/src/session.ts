import * as Y from 'yjs'
import { TITLE } from '@seedmancer/core'
import type { LocalStore } from './local.ts'

/** Une note ouverte. Chaque modification part aussitôt vers la copie locale. */
export class NoteSession {
  readonly id: string
  readonly doc: Y.Doc
  readonly #store: LocalStore
  readonly #off: () => void
  #reason: string | undefined
  readonly #queue: { update: Uint8Array; reason: string | undefined }[] = []
  #flushing = false
  static #writing = 0
  static onFailure: (err: unknown) => void = () => {}

  static async open(store: LocalStore, id: string) {
    return new NoteSession(store, id, await store.load(id))
  }
  /** Écritures pas encore confirmées par l'appareil. */
  static get writing() {
    return NoteSession.#writing
  }

  private constructor(store: LocalStore, id: string, doc: Y.Doc) {
    this.#store = store
    this.id = id
    this.doc = doc
    const save = (update: Uint8Array, origin: unknown) => {
      if (origin === 'replay') return
      NoteSession.#writing++
      this.#queue.push({ update, reason: this.#reason })
      void this.#flush()
    }
    doc.on('update', save)
    // Ce qu'un autre onglet ou appareil a écrit rejoint la note ouverte, sans déplacer le curseur.
    const unsubscribe = store.subscribe((ids, from) => {
      if (from === 'elsewhere' && ids.includes(id)) void store.load(id, doc)
    })
    this.#off = () => {
      doc.off('update', save)
      unsubscribe()
    }
  }

  /**
   * Une seule écriture à la fois : ce qui est tapé pendant ce temps part d'un bloc dans la suivante.
   * Une frappe très rapide ne crée donc jamais de file d'attente, qui serait perdue en cas d'arrêt brutal.
   */
  async #flush() {
    if (this.#flushing) return
    this.#flushing = true
    while (this.#queue.length > 0) {
      const reason = this.#queue[0]!.reason
      const other = this.#queue.findIndex((q) => q.reason !== reason)
      const batch = this.#queue.splice(0, other < 0 ? this.#queue.length : other)
      try {
        await this.#store.saveDraft(this.id, Y.mergeUpdates(batch.map((q) => q.update)), this.doc, reason)
      } catch (err) {
        NoteSession.onFailure(err)
      } finally {
        NoteSession.#writing -= batch.length
      }
    }
    this.#flushing = false
  }

  get title() {
    return this.doc.getText(TITLE)
  }

  /** Les changements faits dans `fn` portent cette raison dans l'historique. */
  because(reason: string, fn: () => void) {
    this.#reason = reason
    try {
      fn()
    } finally {
      this.#reason = undefined
    }
  }

  close() {
    this.#off()
  }
}

/** Applique une nouvelle valeur en ne touchant que la partie modifiée, pour bien fusionner. */
export function setText(text: Y.Text, next: string) {
  const old = text.toString()
  if (old === next) return
  let start = 0
  while (start < old.length && start < next.length && old[start] === next[start]) start++
  let end = 0
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end++
  // Ne jamais couper un emoji en deux : Yjs remplacerait ses moitiés par des caractères illisibles.
  const low = (s: string, i: number) => i < s.length && s.charCodeAt(i) >= 0xdc00 && s.charCodeAt(i) <= 0xdfff
  if (start > 0 && (low(old, start) || low(next, start))) start--
  if (end > 0 && (low(old, old.length - end) || low(next, next.length - end))) end--
  text.doc!.transact(() => {
    text.delete(start, old.length - start - end)
    text.insert(start, next.slice(start, next.length - end))
  })
}
