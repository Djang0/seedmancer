import Collaboration from '@tiptap/extension-collaboration'
import { Placeholder } from '@tiptap/extensions'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { useEffect, useRef, useState } from 'react'
import type * as Y from 'yjs'
import { BODY, titleOf } from '@seedmancer/core'
import { go, when } from './App.tsx'
import type { LocalStore, Summary, Version } from './local.ts'
import { NoteSession, setText } from './session.ts'

/**
 * Ne jamais retirer un type de bloc de cette liste : Yjs effacerait de la note,
 * pour tous les appareils, les blocs que l'éditeur ne connaît pas.
 */
const extensions = (doc: Y.Doc) => [
  StarterKit.configure({ undoRedo: false, trailingNode: false, link: { openOnClick: false, protocols: ['http', 'https', 'mailto'] } }),
  Collaboration.configure({ document: doc, field: BODY }),
  Placeholder.configure({ placeholder: 'Écrivez ici' }),
]

export default function NoteView({ store, note }: { store: LocalStore; note: Summary }) {
  const [session, setSession] = useState<NoteSession | null>(null)
  useEffect(() => {
    let alive = true
    let opened: NoteSession | undefined
    void NoteSession.open(store, note.id).then((s) => {
      opened = s
      if (alive) setSession(s)
      else s.close()
    })
    return () => {
      alive = false
      opened?.close()
    }
  }, [store, note.id])
  return session ? <Note store={store} note={note} session={session} /> : null
}

function Note({ store, note, session }: { store: LocalStore; note: Summary; session: NoteSession }) {
  const [showHistory, setShowHistory] = useState(false)
  const [version, setVersion] = useState<{ info: Version; doc: Y.Doc } | null>(null)
  const readOnly = note.trashed || version !== null
  const editor = useEditor({ extensions: extensions(session.doc), editorProps: { attributes: { 'aria-label': 'Texte de la note', spellcheck: 'true' } } }, [session])
  useEffect(() => { editor?.setEditable(!readOnly, false) }, [editor, readOnly])

  function restore() {
    if (!version || !editor) return
    const old = yXmlFragmentToProseMirrorRootNode(version.doc.getXmlFragment(BODY), editor.schema).toJSON()
    session.because(`Retour à la version du ${new Date(version.info.at).toLocaleString('fr', { dateStyle: 'long', timeStyle: 'short' })}`, () => {
      setText(session.title, titleOf(version.doc))
      editor.commands.setContent(old, { emitUpdate: false })
    })
    setVersion(null)
  }

  return (
    <article className="note">
      <header>
        <a className="back" href={note.trashed ? '#/corbeille' : '#/'}>Notes</a>
        {editor && !readOnly && <Toolbar editor={editor} />}
        <div className="actions">
          <button aria-pressed={showHistory} onClick={() => { setShowHistory(!showHistory); setVersion(null) }}>Historique</button>
          {!note.trashed && <button onClick={async () => { await store.mark(note.id, 'trash'); go('') }}>Mettre à la corbeille</button>}
        </div>
      </header>
      {note.trashed && <TrashBar store={store} note={note} />}
      {version && (
        <p className="banner">
          Version du {when(version.info.at)}, en lecture seule.
          {!note.trashed && <button onClick={restore}>Revenir à cette version</button>}
          <button onClick={() => setVersion(null)}>Fermer</button>
        </p>
      )}
      <div className="columns">
        <div className="sheet">
          {version ? (
            <Preview key={version.info.id} doc={version.doc} />
          ) : (
            <>
              <Title session={session} readOnly={readOnly} onEnter={() => editor?.commands.focus('start')} />
              <EditorContent editor={editor} className="body" />
            </>
          )}
        </div>
        {showHistory && <History store={store} note={note} current={version?.info.id} onPick={async (info) => setVersion({ info, doc: await store.loadVersion(note.id, info.id) })} />}
      </div>
    </article>
  )
}

function Title({ session, readOnly, onEnter }: { session: NoteSession; readOnly: boolean; onEnter: () => void }) {
  const [value, setValue] = useState(() => session.title.toString())
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const read = () => setValue(session.title.toString())
    session.title.observe(read)
    return () => session.title.unobserve(read)
  }, [session])
  useEffect(() => { if (!session.title.length) input.current?.focus() }, [session])
  return (
    <input
      ref={input} className="title" aria-label="Titre" placeholder="Sans titre" value={value} readOnly={readOnly}
      onChange={(e) => { setValue(e.target.value); setText(session.title, e.target.value) }}
      onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); onEnter() } }}
    />
  )
}

function Toolbar({ editor }: { editor: Editor }) {
  const on = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'), italic: e.isActive('italic'), h: e.isActive('heading', { level: 2 }),
      ul: e.isActive('bulletList'), ol: e.isActive('orderedList'), quote: e.isActive('blockquote'), undo: e.can().undo(), redo: e.can().redo(),
    }),
  })
  const run = () => editor.chain().focus()
  return (
    <div className="toolbar" role="toolbar" aria-label="Mise en forme" onPointerDown={(e) => e.preventDefault()}>
      <button aria-pressed={on.h} onClick={() => run().toggleHeading({ level: 2 }).run()}>Titre</button>
      <button aria-pressed={on.bold} onClick={() => run().toggleBold().run()}><b>Gras</b></button>
      <button aria-pressed={on.italic} onClick={() => run().toggleItalic().run()}><i>Italique</i></button>
      <button aria-pressed={on.ul} onClick={() => run().toggleBulletList().run()}>Liste</button>
      <button aria-pressed={on.ol} onClick={() => run().toggleOrderedList().run()}>Numéros</button>
      <button aria-pressed={on.quote} onClick={() => run().toggleBlockquote().run()}>Citation</button>
      <button disabled={!on.undo} onClick={() => run().undo().run()}>Annuler</button>
      <button disabled={!on.redo} onClick={() => run().redo().run()}>Refaire</button>
    </div>
  )
}

function Preview({ doc }: { doc: Y.Doc }) {
  const editor = useEditor({ extensions: extensions(doc), editable: false }, [doc])
  return (
    <>
      <p className="title">{titleOf(doc) || 'Sans titre'}</p>
      <EditorContent editor={editor} className="body" />
    </>
  )
}

const authorName = (v: Version) =>
  v.author === null ? 'Vous, pas encore envoyé'
  : v.author.kind === 'ai' ? `${v.author.name} (IA)${v.author.project ? `, ${v.author.project}` : ''}`
  : v.author.kind === 'import' ? `Import ${v.author.name}`
  : v.author.name

function History({ store, note, current, onPick }: { store: LocalStore; note: Summary; current: string | undefined; onPick: (v: Version) => void }) {
  const [versions, setVersions] = useState<Version[]>([])
  useEffect(() => {
    const read = () => void store.versions(note.id).then((all) => setVersions(group(all)))
    read()
    return store.subscribe((ids) => { if (ids.includes(note.id)) read() })
  }, [store, note.id])
  return (
    <aside aria-label="Historique">
      <h2>Historique</h2>
      {versions.length === 0 && <p>Les versions apparaissent ici après la première synchro.</p>}
      <ol>
        {versions.map((v) => (
          <li key={v.id}>
            <button aria-pressed={v.id === current} onClick={() => onPick(v)}>
              <time dateTime={v.at}>{new Date(v.at).toLocaleString('fr', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
              <span data-author={v.author?.kind}>{authorName(v)}</span>
              {v.reason && <small>{v.reason}</small>}
            </button>
          </li>
        ))}
      </ol>
    </aside>
  )
}

/** Réunit les changements d'un même auteur faits à moins de cinq minutes d'écart. */
function group(versions: Version[]): Version[] {
  const out: Version[] = []
  let oldest: Version | undefined
  for (const v of versions) {
    const same = oldest && !oldest.reason && !v.reason && JSON.stringify(oldest.author) === JSON.stringify(v.author) && Math.abs(Date.parse(oldest.at) - Date.parse(v.at)) < 300_000
    if (!same) out.push(v)
    oldest = v
  }
  return out
}

function TrashBar({ store, note }: { store: LocalStore; note: Summary }) {
  const dialog = useRef<HTMLDialogElement>(null)
  return (
    <>
      <p className="banner">
        Cette note est dans la corbeille.
        <button onClick={() => void store.mark(note.id, 'restore')}>Restaurer</button>
        <button onClick={() => dialog.current?.showModal()}>Effacer définitivement</button>
      </p>
      <dialog ref={dialog} aria-labelledby="purge-title">
        <h2 id="purge-title">Effacer « {note.title || 'Sans titre'} » ?</h2>
        <p>Le texte et tout l'historique seront effacés du serveur, puis de chaque appareil à sa prochaine synchro. C'est irréversible.</p>
        <p>Vos anciennes sauvegardes peuvent encore contenir la note.</p>
        <div className="actions">
          <button autoFocus onClick={() => dialog.current?.close()}>Garder la note</button>
          <button className="danger" onClick={async () => { await store.mark(note.id, 'purge'); go('corbeille') }}>Effacer définitivement</button>
        </div>
      </dialog>
    </>
  )
}
