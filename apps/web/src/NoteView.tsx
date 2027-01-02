import Collaboration from '@tiptap/extension-collaboration'
import { Placeholder } from '@tiptap/extensions'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import { yXmlFragmentToProseMirrorRootNode } from '@tiptap/y-tiptap'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import type * as Y from 'yjs'
import { BODY, isPortableQuery, plainText, restoreMarkers, titleOf, type FileRef } from '@seedmancer/core'
import { CALLOUTS, FileImage, contentExtensions, type CalloutKind } from '@seedmancer/editor'
import { go, when } from './App.tsx'
import { imageUrl, openFile, sizeOf } from './files.ts'
import type { LocalStore, Summary, Version } from './local.ts'
import { Comparison, Privacy, signature, useProposals } from './Review.tsx'
import { NoteSession, setText } from './session.ts'
import { OldMapOffer } from './OldMapOffer.tsx'
import { arrange } from './Tree.tsx'

const MapView = lazy(() => import('./MapView.tsx'))

const ImageView = FileImage.extend({
  addNodeView() {
    return ({ node }) => {
      const img = document.createElement('img')
      const { file, mime, width, alt } = node.attrs as { file: string | null; mime: string | null; width: string | null; alt: string }
      img.alt = alt
      if (width) img.style.width = width
      if (file) imageUrl(file, mime ?? 'image/png').then((url) => (img.src = url), () => (img.alt = `Image indisponible hors ligne : ${alt}`))
      return { dom: img }
    }
  },
})

const extensions = (doc: Y.Doc) => [
  ...contentExtensions(ImageView),
  Collaboration.configure({ document: doc, field: BODY }),
  Placeholder.configure({ placeholder: 'Écrivez ici' }),
]

type Props = { store: LocalStore; note: Summary; notes: Summary[]; onSearch: (query: string) => void }

export default function NoteView({ store, note, notes, onSearch }: Props) {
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
  return session ? <Note store={store} note={note} notes={notes} onSearch={onSearch} session={session} /> : null
}

function Note({ store, note, notes, session, onSearch }: Props & { session: NoteSession }) {
  const [showHistory, setShowHistory] = useState(false)
  const [version, setVersion] = useState<{ info: Version; doc: Y.Doc } | null>(null)
  const proposals = useProposals(store, note.id)
  const [picked, setPicked] = useState<string | null>(null)
  const proposal = note.trashed ? undefined : proposals.find((p) => p.id === picked)
  const readOnly = note.trashed || version !== null || proposal !== undefined
  const editor = useEditor({ extensions: extensions(session.doc), editorProps: { attributes: { 'aria-label': 'Texte de la note', spellcheck: 'true' } } }, [session])
  useEffect(() => { editor?.setEditable(!readOnly, false) }, [editor, readOnly])

  const files = note.meta?.files ?? []
  const mapFile = files.find((f) => f.hash === note.meta?.map?.file)
  const picture = mapFile ? undefined : files.find((f) => f.role === 'main' && f.mime.startsWith('image/'))
  const [fileError, setFileError] = useState('')
  const show = (file: FileRef | undefined) => {
    setFileError('')
    if (file) openFile(file).catch(() => setFileError(`« ${file.name} » n'a pas pu être ouvert. Ce fichier n'est peut-être pas encore sur cet appareil.`))
  }
  /** Un lien s'ouvre d'un clic en lecture, et avec Cmd ou Ctrl pendant l'écriture. Sur écran tactile, un appui suffit. */
  function follow(e: MouseEvent<HTMLElement>) {
    const href = (e.target as HTMLElement).closest('.body a[href]')?.getAttribute('href')
    if (!href) return
    e.preventDefault()
    if (!readOnly && !e.metaKey && !e.ctrlKey && !matchMedia('(pointer: coarse)').matches) return
    if (href.startsWith('#/f/')) show(files.find((f) => f.hash === href.slice(4)))
    else if (href.startsWith('#/')) location.hash = href.slice(1)
    else if (/^(https?:|mailto:|tel:)/i.test(href)) window.open(href, '_blank', 'noopener')
  }

  function restore() {
    if (!version || !editor) return
    const old = yXmlFragmentToProseMirrorRootNode(version.doc.getXmlFragment(BODY), editor.schema).toJSON()
    session.because(`Retour à la version du ${new Date(version.info.at).toLocaleString('fr', { dateStyle: 'long', timeStyle: 'short' })}`, () => {
      setText(session.title, titleOf(version.doc))
      editor.commands.setContent(old, { emitUpdate: false })
      restoreMarkers(session.doc, version.doc)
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
          {!note.trashed && picture && <button onClick={async () => go(`n/${await store.create('map', note.space, { files: [picture], map: { file: picture.hash }, parents: [{ doc: note.id, position: 0 }], ...(note.meta?.localOnly ? { localOnly: true } : {}) })}`)}>Créer une carte</button>}
          {!note.trashed && <button onClick={async () => { await store.mark(note.id, 'trash'); go('') }}>Mettre à la corbeille</button>}
        </div>
      </header>
      {note.trashed && <TrashBar store={store} note={note} />}
      {!note.trashed && note.meta?.unreviewed && (
        <p className="banner">Écrite par une IA, pas encore relue. <button onClick={() => void store.describe([note.id], { unreviewed: false })}>Marquer comme relue</button></p>
      )}
      {!note.trashed && proposals.map((p) => (
        <p className="banner" key={p.id}>
          <span>{signature(p.author)} propose une modification{p.reason && <> : {p.reason}</>}</span>
          {p.id === picked ? (
            <>
              <button onClick={() => { setPicked(null); void store.answer(note.id, p.id, true) }}>Accepter</button>
              <button onClick={() => { setPicked(null); void store.answer(note.id, p.id, false) }}>Refuser</button>
              <button onClick={() => setPicked(null)}>Décider plus tard</button>
            </>
          ) : <button onClick={() => { setVersion(null); setPicked(p.id) }}>Comparer</button>}
        </p>
      ))}
      {version && (
        <p className="banner">
          Version du {when(version.info.at)}, en lecture seule.
          {!note.trashed && <button onClick={restore}>Revenir à cette version</button>}
          <button onClick={() => setVersion(null)}>Fermer</button>
        </p>
      )}
      <div className="columns">
        <div className={mapFile ? 'sheet wide' : 'sheet'} onClick={follow}>
          {version ? (
            <Preview key={version.info.id} doc={version.doc} map={mapFile} notes={notes} />
          ) : proposal ? (
            <Comparison session={session} proposal={proposal} />
          ) : (
            <>
              <Title session={session} readOnly={readOnly} onEnter={() => editor?.commands.focus('start')} />
              {note.meta?.notice && !(mapFile && note.meta.notice === 'script') && <p className="notice">{NOTICES[note.meta.notice]}{note.meta.notice === 'search' && isPortableQuery(plainText(session.doc)) && <> <button onClick={() => onSearch(plainText(session.doc))}>Lancer cette recherche</button></>}</p>}
              {!readOnly && !mapFile && note.meta?.origin?.type === 'render' && <OldMapOffer store={store} note={note} notes={notes} session={session} />}
              {mapFile && <Suspense><MapView doc={session.doc} file={mapFile} notes={notes} readOnly={readOnly} /></Suspense>}
              <MainFiles files={files.filter((f) => f !== mapFile)} onOpen={show} />
              <EditorContent editor={editor} className="body" />
              {fileError && <p role="alert">{fileError}</p>}
              <Around note={note} notes={notes} onOpen={show} />
              {!note.trashed && <Privacy store={store} note={note} notes={notes} />}
            </>
          )}
        </div>
        {showHistory && <History store={store} note={note} current={version?.info.id} onPick={async (info) => { const doc = await store.loadVersion(note.id, info.id); setPicked(null); setVersion({ info, doc }) }} />}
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

const CALLOUT_NAMES: Record<CalloutKind, string> = { note: 'Note', tip: 'Astuce', important: 'Important', caution: 'Prudence', warning: 'Attention' }

function Toolbar({ editor }: { editor: Editor }) {
  const on = useEditorState({
    editor,
    selector: ({ editor: e }) => ({
      bold: e.isActive('bold'), italic: e.isActive('italic'), h: e.isActive('heading', { level: 2 }),
      ul: e.isActive('bulletList'), ol: e.isActive('orderedList'), quote: e.isActive('blockquote'), callout: e.isActive('callout'), kind: e.getAttributes('callout').kind as CalloutKind | undefined, undo: e.can().undo(), redo: e.can().redo(),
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
      <button aria-pressed={on.callout} onClick={() => run().toggleWrap('callout').run()}>Encadré</button>
      {on.callout && (
        <select aria-label="Genre de l'encadré" value={on.kind ?? 'note'} onPointerDown={(e) => e.stopPropagation()} onChange={(e) => run().updateAttributes('callout', { kind: e.target.value }).run()}>
          {CALLOUTS.map((k) => <option key={k} value={k}>{CALLOUT_NAMES[k]}</option>)}
        </select>
      )}
      <button disabled={!on.undo} onClick={() => run().undo().run()}>Annuler</button>
      <button disabled={!on.redo} onClick={() => run().redo().run()}>Refaire</button>
    </div>
  )
}

function Preview({ doc, map, notes }: { doc: Y.Doc; map: FileRef | undefined; notes: Summary[] }) {
  const editor = useEditor({ extensions: extensions(doc), editable: false }, [doc])
  return (
    <>
      <p className="title">{titleOf(doc) || 'Sans titre'}</p>
      {map && <Suspense><MapView doc={doc} file={map} notes={notes} readOnly /></Suspense>}
      <EditorContent editor={editor} className="body" />
    </>
  )
}

const authorName = (v: Version) => {
  const name = v.author === null ? 'Vous, pas encore envoyé' : signature(v.author)
  return v.proposedBy ? `${signature(v.proposedBy)}, accepté par ${v.author === null ? 'vous, pas encore envoyé' : name}` : name
}

function History({ store, note, current, onPick }: { store: LocalStore; note: Summary; current: string | undefined; onPick: (v: Version) => void }) {
  const [versions, setVersions] = useState<Version[]>([])
  useEffect(() => {
    const read = () => void store.versions(note.id).then((all) => setVersions(group(all)))
    read()
    return store.subscribe((ids) => { if (ids.includes(note.id)) read() })
  }, [store, note.id])
  return (
    <aside className="history" aria-label="Historique">
      <h2>Historique</h2>
      {versions.length === 0 && <p>Les versions apparaissent ici après la première synchro.</p>}
      <ol>
        {versions.map((v) => (
          <li key={v.id}>
            <button aria-pressed={v.id === current} onClick={() => onPick(v)}>
              <time dateTime={v.at}>{new Date(v.at).toLocaleString('fr', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</time>
              <span data-author={v.proposedBy?.kind ?? v.author?.kind}>{authorName(v)}</span>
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

const NOTICES: Record<NonNullable<NonNullable<Summary['meta']>['notice']>, string> = {
  canvas: 'Canevas importé de Trilium, en lecture seule pour le moment.',
  search: "Recherche enregistrée dans Trilium. Sa requête est gardée.",
  script: "Page ou script de Trilium. Le contenu est gardé, il n'est jamais exécuté.",
  unsupported: "Ce type de note de Trilium n'est pas encore pris en charge. Le fichier original est joint.",
}

/** Le fichier que la note représente, ou l'aperçu d'un canevas. */
function MainFiles({ files, onOpen }: { files: FileRef[]; onOpen: (f: FileRef) => void }) {
  return files.filter((f) => f.role === 'main' || f.role === 'preview').map((f) =>
    f.mime.startsWith('image/') ? <Picture key={f.hash} file={f} /> : <ul className="files" key={f.hash}><FileRow file={f} onOpen={onOpen} /></ul>,
  )
}

function Picture({ file }: { file: FileRef }) {
  const [src, setSrc] = useState('')
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let alive = true
    imageUrl(file.hash, file.mime).then((url) => alive && setSrc(url), () => alive && setFailed(true))
    return () => { alive = false }
  }, [file.hash, file.mime])
  return failed ? <p className="notice">« {file.name} » n'est pas disponible hors ligne.</p> : src ? <img className="picture" src={src} alt={file.name} /> : null
}

const ROLES: Partial<Record<FileRef['role'], string>> = { original: "Original de l'import", version: 'Ancienne version' }

function FileRow({ file, onOpen }: { file: FileRef; onOpen: (f: FileRef) => void }) {
  return <li><button onClick={() => onOpen(file)}><strong>{file.name}</strong><span>{[ROLES[file.role], sizeOf(file.size)].filter(Boolean).join(', ')}</span></button></li>
}

/** Ce qui entoure le texte : notes rangées dedans, étiquettes, relations et fichiers. */
function Around({ note, notes, onOpen }: { note: Summary; notes: Summary[]; onOpen: (f: FileRef) => void }) {
  const meta = note.meta ?? {}
  const inside = useMemo(() => arrange(notes.filter((n) => !n.trashed)).children.get(note.id) ?? [], [notes, note.id])
  const byId = useMemo(() => new Map(notes.map((n) => [n.id, n])), [notes])
  // Trilium crée lui-même ces relations à partir des liens du texte.
  const relations = (meta.relations ?? []).filter((r) => !/^(internal|image|includeNote|relationMap)Link$/.test(r.name))
  const files = (meta.files ?? []).filter((f) => f.role !== 'main' && f.role !== 'preview' && f.role !== 'image')
  return (
    <footer className="around">
      {inside.length > 0 && <section><h2>Dans cette note</h2><ul>{inside.map(({ note: n }) => <li key={n.id}><a href={`#/n/${n.id}`}>{n.title || 'Sans titre'}</a></li>)}</ul></section>}
      {relations.length > 0 && <section><h2>Relations</h2><ul>{relations.map((r, i) => <li key={i}>{r.name} : {byId.has(r.to) ? <a href={`#/n/${r.to}`}>{byId.get(r.to)!.title || 'Sans titre'}</a> : 'note absente'}</li>)}</ul></section>}
      {(meta.labels?.length ?? 0) > 0 && <section><h2>Étiquettes</h2><ul className="labels">{meta.labels!.map((l, i) => <li key={i}>{l.name}{l.value && <> : <b>{l.value}</b></>}</li>)}</ul></section>}
      {files.length > 0 && <section><h2>Fichiers joints</h2><ul className="files">{files.map((f) => <FileRow key={`${f.hash}${f.name}`} file={f} onOpen={onOpen} />)}</ul></section>}
    </footer>
  )
}
