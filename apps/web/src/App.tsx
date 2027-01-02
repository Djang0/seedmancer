import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { useRegisterSW } from 'virtual:pwa-register/react'
import type { LocalStore, Summary } from './local.ts'
import { keepOnly, sendFile, useToken } from './files.ts'
import { TextIndex, findNotes } from './search.ts'
import { NoteSession } from './session.ts'
import { Tree } from './Tree.tsx'
import { Syncer, type SyncState } from './sync.ts'
import { parseQuery, isEmptyQuery } from '@seedmancer/core'

const NoteView = lazy(() => import('./NoteView.tsx'))
const InkView = lazy(() => import('./InkView.tsx'))
const AccessView = lazy(() => import('./AccessView.tsx'))
const ImportView = lazy(() => import('./ImportView.tsx'))

/** Formats que tous les navigateurs affichent. Un iPad convertit alors lui-même ses photos HEIC. */
const PICTURES = 'image/png,image/jpeg,image/webp,image/gif'

const readHash = () => location.hash.replace(/^#\/?/, '')
export const go = (path: string) => { location.hash = `/${path}` }

export const when = (iso: string) => {
  const d = new Date(iso)
  const today = new Date()
  const sameDay = d.toDateString() === today.toDateString()
  return d.toLocaleString('fr', sameDay ? { hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short', ...(d.getFullYear() === today.getFullYear() ? {} : { year: 'numeric' }) })
}

export function App({ store, savedToken }: { store: LocalStore; savedToken: string | null }) {
  const [token, setToken] = useState(savedToken)
  if (!token) return <Gate onToken={async (t) => { await store.setMeta('token', t); setToken(t) }} />
  return <Workspace store={store} token={token} onSignOut={async () => { await store.setMeta('token', null); setToken(null) }} />
}

function Gate({ onToken }: { onToken: (token: string) => Promise<void> }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const token = String(new FormData(e.currentTarget).get('token')).trim()
    setBusy(true)
    setError('')
    try {
      const r = await fetch('/api/me', { headers: { authorization: `Bearer ${token}` } })
      if (r.ok) return await onToken(token)
      setError(r.status === 401 ? "Cette clé n'est pas reconnue par le serveur." : `Le serveur a répondu une erreur (${r.status}).`)
    } catch {
      setError('Serveur injoignable. Vérifiez la connexion, puis réessayez.')
    }
    setBusy(false)
  }
  return (
    <main className="gate">
      <h1>Seedmancer</h1>
      <p>Entrez la clé affichée dans les journaux du serveur à son premier démarrage.</p>
      <form onSubmit={submit}>
        <label htmlFor="token">Clé d'accès</label>
        <input id="token" name="token" type="password" autoComplete="current-password" required />
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>Ouvrir mes notes</button>
      </form>
    </main>
  )
}

function Workspace({ store, token, onSignOut }: { store: LocalStore; token: string; onSignOut: () => void }) {
  const [path, setPath] = useState(readHash)
  const [notes, setNotes] = useState<Summary[] | null>(null)
  const [pending, setPending] = useState({ waiting: 0, rejected: 0 })
  const [sync, setSync] = useState<SyncState>('idle')
  const [failure, setFailure] = useState('')
  const [query, setQuery] = useState('')
  const tokenRef = useRef(token)
  tokenRef.current = token
  useToken(() => tokenRef.current)
  const [view, setView] = useState<'folders' | 'recent' | 'inbox' | 'review'>('folders')
  const index = useMemo(() => new TextIndex(store), [store])
  const [read, setRead] = useState(0)
  const [mapError, setMapError] = useState('')
  const [sending, setSending] = useState(false)
  const picker = useRef<HTMLInputElement>(null)
  async function newMap(file: File) {
    setMapError('')
    setSending(true)
    try {
      await createImageBitmap(file).then((b) => b.close(), () => { throw new Error("Cette image n'est pas lisible. Essayez un fichier PNG ou JPEG.") })
      const image = await sendFile(file).catch(() => { throw new Error("L'image n'a pas pu être envoyée au serveur. Vérifiez la connexion, puis réessayez.") })
      go(`n/${await store.create('map', 'perso', { files: [image], map: { file: image.hash } })}`)
    } catch (err) {
      setMapError((err as Error).message)
    }
    setSending(false)
  }
  const registration = useRef<ServiceWorkerRegistration | undefined>(undefined)
  const { needRefresh: [stale], updateServiceWorker } = useRegisterSW({ onRegisteredSW: (_url, r) => { registration.current = r } })
  // Une app installée peut rester ouverte des jours : elle cherche elle-même sa mise à jour.
  useEffect(() => {
    const check = () => { if (document.visibilityState === 'visible') registration.current?.update().catch(() => {}) }
    if (sync === 'outdated') check()
    document.addEventListener('visibilitychange', check)
    return () => document.removeEventListener('visibilitychange', check)
  }, [sync])

  const reload = useCallback(async () => {
    const [list, count] = await Promise.all([store.list(), store.unsynced()])
    setNotes(list.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)))
    setPending(count)
  }, [store])

  useEffect(() => {
    const onHash = () => setPath(readHash())
    addEventListener('hashchange', onHash)
    NoteSession.onFailure = (err) => setFailure(`Ce changement n'a pas pu être enregistré sur l'appareil. Copiez votre texte avant de fermer. (${String(err)})`)
    const guard = (e: BeforeUnloadEvent) => { if (NoteSession.writing > 0) e.preventDefault() }
    addEventListener('beforeunload', guard)
    return () => {
      removeEventListener('hashchange', onHash)
      removeEventListener('beforeunload', guard)
    }
  }, [])

  useEffect(() => {
    const syncer = new Syncer(store, () => tokenRef.current, (s) => { setSync(s); void reload() })
    const unsubscribe = store.subscribe((ids, from) => {
      index.forget(ids)
      void reload()
      if (from === 'here') syncer.soon()
    })
    void reload()
    const stop = syncer.start()
    return () => { stop(); unsubscribe() }
  }, [store, reload, index])

  const cleaned = useRef(false)
  useEffect(() => {
    if (!notes || cleaned.current) return
    cleaned.current = true
    void keepOnly(new Set(notes.flatMap((n) => (n.meta?.files ?? []).map((f) => f.hash))))
  }, [notes])

  const inTrash = path === 'corbeille'
  const importing = path === 'import'
  const accesses = path === 'acces'
  const noteId = path.startsWith('n/') ? path.slice(2) : null
  const searching = !isEmptyQuery(parseQuery(query))
  // Les textes ne sont lus qu'à la première recherche, puis seulement quand une note change.
  useEffect(() => {
    if (!searching || !notes) return
    let stopped = false
    void index.fill(notes.map((n) => n.id), () => setRead((n) => n + 1), () => stopped).catch(console.error)
    return () => { stopped = true }
  }, [searching, notes, index])
  const alive = useMemo(() => (notes ?? []).filter((n) => !n.trashed), [notes])
  const ideas = useMemo(() => alive.filter((n) => n.type === 'idea'), [alive])
  const toReview = useMemo(() => alive.filter((n) => n.meta?.unreviewed || n.proposals), [alive])
  const shown = useMemo(() => {
    if (searching) return findNotes((notes ?? []).filter((n) => n.trashed === inTrash), query, index)
    if (inTrash) return (notes ?? []).filter((n) => n.trashed)
    return view === 'inbox' ? ideas : view === 'review' ? toReview : view === 'folders' ? alive.filter((n) => n.type !== 'idea') : alive
  }, [notes, alive, ideas, toReview, inTrash, query, searching, view, index, read])
  const current = notes?.find((n) => n.id === noteId)

  if (path === 'encre') {
    return (
      <div className="ink-route">
        <a className="back" href="#/">Retour aux notes</a>
        <Suspense><InkView /></Suspense>
      </div>
    )
  }

  return (
    <div className="app" data-open={noteId || importing || accesses ? 'note' : 'list'}>
      <div className="banners">
        {stale && <p className="banner">Une nouvelle version est prête. <button onClick={() => void updateServiceWorker(true)}>Mettre à jour</button></p>}
        {failure && <p className="banner alert" role="alert">{failure}</p>}
      </div>
      <nav aria-label="Notes">
        <header>
          <h1><a href="#/">Seedmancer</a></h1>
          <button className="primary" onClick={async () => go(`n/${await store.create()}`)}>Nouvelle note</button>
        </header>
        <input id="filter" type="search" placeholder="Chercher" aria-label="Chercher dans les notes" value={query} onChange={(e) => setQuery(e.target.value)} />
        {!inTrash && !searching && (
          <div className="views" role="group" aria-label="Classement">
            <button aria-pressed={view === 'folders'} onClick={() => setView('folders')}>Dossiers</button>
            <button aria-pressed={view === 'recent'} onClick={() => setView('recent')}>Récentes</button>
            {(ideas.length > 0 || view === 'inbox') && <button aria-pressed={view === 'inbox'} onClick={() => setView('inbox')}>Inbox</button>}
            {(toReview.length > 0 || view === 'review') && <button aria-pressed={view === 'review'} onClick={() => setView('review')}>À relire ({toReview.length})</button>}
          </div>
        )}
        {view === 'folders' && !inTrash && !searching ? <Tree notes={shown} current={noteId} /> : (
        <ul className="flat">
          {shown.map((n) => (
            <li key={n.id}>
              <a href={`#/n/${n.id}`} aria-current={n.id === noteId ? 'page' : undefined}>
                <strong>{n.title || 'Sans titre'}</strong>
                <span>{n.proposals ? <b>Proposition · </b> : n.meta?.unreviewed ? <b>Non relue · </b> : null}{n.excerpt || 'Note vide'}</span>
                <time dateTime={n.updatedAt}>{when(n.updatedAt)}</time>
              </a>
            </li>
          ))}
        </ul>
        )}
        {notes && shown.length === 0 && <p className="empty">{searching ? 'Aucune note ne correspond.' : view === 'review' && !inTrash ? 'Tout est relu.' : inTrash ? 'La corbeille est vide.' : 'Aucune note pour le moment.'}</p>}
        <footer>
          <SyncStatus state={sync} pending={pending} onSignOut={onSignOut} />
          {mapError && <p role="alert">{mapError}</p>}
          <input ref={picker} type="file" accept={PICTURES} hidden aria-label="Image de la carte" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void newMap(file) }} />
          <div className="links">
            <button disabled={sending} onClick={() => picker.current?.click()}>{sending ? 'Envoi en cours' : 'Nouvelle carte'}</button>
            <a href={inTrash ? '#/' : '#/corbeille'}>{inTrash ? 'Retour aux notes' : 'Corbeille'}</a>
            <a href="#/import">Importer</a>
            <a href="#/acces">Accès des IA</a>
            <a href="#/encre">Essai du stylet</a>
          </div>
        </footer>
      </nav>
      <main>
        {importing ? (
          <Suspense><ImportView token={token} onDone={() => dispatchEvent(new Event('online'))} /></Suspense>
        ) : accesses ? (
          <Suspense><AccessView token={token} spaces={[...new Set(alive.map((n) => n.space))].sort()} /></Suspense>
        ) : noteId && current ? (
          <Suspense><NoteView key={noteId} store={store} note={current} notes={notes!} onSearch={(q) => { setQuery(q); go('') }} /></Suspense>
        ) : (
          notes && <div className="welcome">{noteId ? <p>Cette note n'existe plus sur cet appareil.</p> : <p>Choisissez une note, ou commencez-en une.</p>}</div>
        )}
      </main>
    </div>
  )
}

function SyncStatus({ state, pending, onSignOut }: { state: SyncState; pending: { waiting: number; rejected: number }; onSignOut: () => void }) {
  const { waiting, rejected } = pending
  const count = `${waiting} changement${waiting > 1 ? 's' : ''} à envoyer`
  const text =
    state === 'unauthorized' ? "Clé refusée par le serveur. Vos notes restent sur l'appareil."
    : state === 'outdated' ? "L'app et le serveur n'ont pas la même version. Mettez l'app à jour, vos notes restent ici."
    : state === 'offline' ? (waiting ? `Hors ligne. ${count}` : 'Hors ligne. Tout est déjà sur le serveur')
    : state === 'error' ? `Erreur de synchro. ${waiting ? count : 'Nouvel essai en cours'}`
    : waiting ? count
    : 'Synchronisé'
  return (
    <p className="status" role="status" data-state={state === 'unauthorized' || state === 'outdated' || state === 'error' || rejected ? 'bad' : waiting || state === 'offline' ? 'waiting' : 'ok'}>
      {text}
      {rejected > 0 && ` · ${rejected} refusé${rejected > 1 ? 's' : ''} par le serveur, gardé${rejected > 1 ? 's' : ''} ici`}
      {state === 'unauthorized' && <button onClick={onSignOut}>Changer la clé</button>}
    </p>
  )
}
