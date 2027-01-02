import { useEffect, useMemo, useState, type FormEvent } from 'react'
import * as Y from 'yjs'
import { blocksOf, compareBlocks, fromBase64, titleOf, type Author } from '@seedmancer/core'
import type { LocalStore, Proposal, Summary } from './local.ts'
import type { NoteSession } from './session.ts'
import { arrange } from './Tree.tsx'

export const signature = (author: Author) =>
  author.kind === 'ai' ? `${author.name} (IA)${author.project ? `, ${author.project}` : ''}`
  : author.kind === 'import' ? `Import ${author.name}`
  : author.name

/** Propositions en attente pour une note, tenues à jour. */
export function useProposals(store: LocalStore, docId: string): Proposal[] {
  const [list, setList] = useState<Proposal[]>([])
  useEffect(() => {
    let alive = true
    const read = () => void store.proposals(docId).then((p) => alive && setList(p))
    read()
    const off = store.subscribe((ids) => { if (ids.includes(docId)) read() })
    return () => { alive = false; off() }
  }, [store, docId])
  return list
}

/** Ce que la note deviendrait, comparé à ce qu'elle est maintenant, et non à ce que l'IA avait lu. */
export function Comparison({ session, proposal }: { session: NoteSession; proposal: Proposal }) {
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const changed = () => setTick((n) => n + 1)
    session.doc.on('update', changed)
    return () => session.doc.off('update', changed)
  }, [session])
  const { lines, title } = useMemo(() => {
    const next = new Y.Doc()
    Y.applyUpdate(next, Y.encodeStateAsUpdate(session.doc))
    Y.applyUpdate(next, fromBase64(proposal.update))
    const texts = (doc: Y.Doc) => blocksOf(doc).map((b) => b.text)
    const before = titleOf(session.doc)
    const after = titleOf(next)
    const lines = compareBlocks(texts(session.doc), texts(next))
    next.destroy()
    return { lines, title: before === after ? null : { before, after } }
  }, [session, proposal, tick])
  return (
    <section className="comparison" aria-label="Comparaison">
      <p className="title">{titleOf(session.doc) || 'Sans titre'}</p>
      {title && <p>Nouveau titre : <ins>{title.after}</ins></p>}
      {!title && lines.every((l) => l.kind === 'same') && <p>Cette proposition ne change plus rien à la note.</p>}
      {lines.map((l, i) =>
        l.kind === 'removed' ? <del key={i}><span className="hidden">Retiré : </span>{l.text || 'Ligne vide'}</del>
        : l.kind === 'added' ? <ins key={i}><span className="hidden">Ajouté : </span>{l.text || 'Ligne vide'}</ins>
        : <p key={i}>{l.text}</p>)}
    </section>
  )
}

/** Espace et confidentialité d'une note, et de celles rangées dedans si on le demande. */
export function Privacy({ store, note, notes }: { store: LocalStore; note: Summary; notes: Summary[] }) {
  const inside = useMemo(() => {
    const { children } = arrange(notes)
    const seen = new Set<string>()
    const visit = (id: string) => { for (const { note: n } of children.get(id) ?? []) if (n.id !== note.id && !seen.has(n.id)) { seen.add(n.id); visit(n.id) } }
    visit(note.id)
    return [...seen]
  }, [notes, note.id])
  const [space, setSpace] = useState(note.space)
  const [all, setAll] = useState(false)
  useEffect(() => setSpace(note.space), [note.space])
  const targets = all ? [note.id, ...inside] : [note.id]
  const spaces = useMemo(() => [...new Set(notes.map((n) => n.space))].sort(), [notes])
  const local = note.meta?.localOnly ?? false
  const next = space.trim()
  const uneven = all && notes.some((n) => targets.includes(n.id) && n.space !== next)
  function move(e: FormEvent) {
    e.preventDefault()
    if (next) void store.describe(targets, { space: next })
  }
  return (
    <section className="privacy">
      <h2>Accès des IA</h2>
      <form onSubmit={move}>
        <label htmlFor="space">Espace</label>
        <input id="space" list="note-spaces" value={space} maxLength={80} required onChange={(e) => setSpace(e.target.value)} />
        <datalist id="note-spaces">{spaces.map((s) => <option key={s} value={s} />)}</datalist>
        {next && (next !== note.space || uneven) && <button>Déplacer vers « {next} »</button>}
      </form>
      <label><input type="checkbox" checked={local} onChange={(e) => void store.describe(targets, { localOnly: e.target.checked })} /> Locale uniquement, invisible pour Claude</label>
      {inside.length > 0 && <label><input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Appliquer mes prochains choix aussi aux {inside.length} notes rangées dedans</label>}
    </section>
  )
}
