import { useEffect, useMemo, useState } from 'react'
import type { Summary } from './local.ts'

type Entry = { note: Summary; position: number; prefix?: string }

/** Enfants de chaque note, et notes à la racine. Une note dont tous les dossiers ont disparu revient à la racine. */
export function arrange(notes: Summary[]) {
  const known = new Set(notes.map((n) => n.id))
  const children = new Map<string, Entry[]>()
  const roots: Entry[] = []
  for (const note of notes) {
    const places = (note.meta?.parents ?? []).filter((p) => known.has(p.doc) && p.doc !== note.id)
    for (const p of places) {
      const entry = { note, position: p.position, ...(p.prefix ? { prefix: p.prefix } : {}) }
      const list = children.get(p.doc)
      if (list) list.push(entry)
      else children.set(p.doc, [entry])
    }
    // Sans place connue, une note créée ici se range avant les dossiers importés.
    if (note.meta?.root || places.length === 0) roots.push({ note, position: note.meta?.root?.position ?? -1 })
  }
  const sort = (list: Entry[]) => list.sort((a, b) => a.position - b.position || b.note.updatedAt.localeCompare(a.note.updatedAt))
  children.forEach(sort)
  return { roots: sort(roots), children }
}

export function Tree({ notes, current }: { notes: Summary[]; current: string | null }) {
  const { roots, children } = useMemo(() => arrange(notes), [notes])
  const [open, setOpen] = useState<Set<string>>(() => {
    try {
      return new Set(JSON.parse(localStorage.getItem('dossiers-ouverts') ?? '[]') as string[])
    } catch {
      return new Set()
    }
  })
  const save = (next: Set<string>) => {
    setOpen(next)
    try { localStorage.setItem('dossiers-ouverts', JSON.stringify([...next])) } catch { /* simple confort */ }
  }
  const toggle = (id: string) => {
    const next = new Set(open)
    if (!next.delete(id)) next.add(id)
    save(next)
  }

  // La note ouverte est toujours visible dans l'arborescence.
  useEffect(() => {
    if (!current) return
    const byId = new Map(notes.map((n) => [n.id, n]))
    const next = new Set(open)
    for (let id = byId.get(current)?.meta?.parents?.[0]?.doc, depth = 0; id && depth < 50; depth++) {
      next.add(id)
      id = byId.get(id)?.meta?.parents?.[0]?.doc
    }
    if (next.size > open.size) save(next)
  }, [current])

  const branch = (list: Entry[], path: string[]) => (
    <ul>
      {list.map(({ note, prefix }) => {
        const inside = path.includes(note.id) ? [] : (children.get(note.id) ?? [])
        const isOpen = open.has(note.id)
        const title = `${prefix ? `${prefix} - ` : ''}${note.title || 'Sans titre'}`
        return (
          <li key={note.id}>
            <div className="row" style={{ paddingLeft: path.length * 16 }}>
              {inside.length > 0 ? (
                <button className="twist" aria-expanded={isOpen} aria-label={`${isOpen ? 'Replier' : 'Déplier'} ${title}`} onClick={() => toggle(note.id)}>
                  <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M4 2l4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                </button>
              ) : <span className="twist" />}
              <a href={`#/n/${note.id}`} aria-current={note.id === current ? 'page' : undefined}>{title}</a>
            </div>
            {isOpen && inside.length > 0 && branch(inside, [...path, note.id])}
          </li>
        )
      })}
    </ul>
  )
  return <div className="tree">{branch(roots, [])}</div>
}
