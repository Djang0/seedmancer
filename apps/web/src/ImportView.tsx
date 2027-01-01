import { useCallback, useEffect, useState } from 'react'
import type { ImportReport, ImportState } from '@seedmancer/core'
import { sizeOf } from './files.ts'

const TYPES: Record<string, string> = { text: 'Textes', file: 'Fichiers', image: 'Images', search: 'Recherches', canvas: 'Canevas', code: 'Code', book: 'Dossiers', render: 'Pages HTML', webView: 'Pages web', mermaid: 'Diagrammes' }
const KINDS: Record<string, string> = { failed: 'Échecs', protected: 'Contenu chiffré', text: 'Texte à vérifier', missing: 'Éléments introuvables', conflict: 'Modifiées des deux côtés', purged: 'Effacées dans Seedmancer', readonly: 'Consultables seulement' }
const n = (v: number) => v.toLocaleString('fr')

export default function ImportView({ token, onDone }: { token: string; onDone: () => void }) {
  const [state, setState] = useState<ImportState | null>(null)
  const [picked, setPicked] = useState('')
  const [error, setError] = useState('')

  const call = useCallback(async (body?: object) => {
    const r = await fetch('/api/import/trilium', { method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    if (!r.ok) throw new Error(r.status === 409 ? 'Un import est déjà en cours, ou cette sauvegarde a disparu.' : `Le serveur a répondu une erreur (${r.status}).`)
    return r.json() as Promise<unknown>
  }, [token])
  const refresh = useCallback(async () => {
    try {
      setState((await call()) as ImportState)
      setError('')
    } catch (err) {
      setError(err instanceof TypeError ? 'Serveur injoignable.' : String((err as Error).message))
    }
  }, [call])
  useEffect(() => { void refresh() }, [refresh])
  const running = state?.running ?? null
  useEffect(() => {
    if (!running) return
    const timer = setInterval(() => void refresh(), 700)
    return () => clearInterval(timer)
  }, [running !== null, refresh])
  const report = state?.report ?? null
  useEffect(() => { if (report && !report.dryRun) onDone() }, [report])

  const backup = picked || state?.backups[0]?.name || ''
  async function start(dryRun: boolean) {
    try {
      await call({ backup, dryRun })
      await refresh()
    } catch (err) {
      setError(String((err as Error).message))
    }
  }
  const ready = report?.dryRun === true && report.backup.name === backup

  return (
    <article className="import">
      <a className="back" href="#/">Notes</a>
      <h1>Importer depuis Trilium</h1>
      {error && <p role="alert">{error}</p>}
      {state && !state.configured && <p>Le serveur ne voit aucun dossier de sauvegardes Trilium. Le README explique comment le lui montrer, en lecture seule.</p>}
      {state?.configured && state.backups.length === 0 && <p>Le dossier ne contient aucune sauvegarde. Dans Trilium, ouvrez Options, Sauvegarde, puis lancez une sauvegarde.</p>}
      {state && state.backups.length > 0 && (
        <>
          <p>Trilium n'est jamais modifié. L'analyse n'écrit rien : elle montre ce que l'import ferait.</p>
          <label htmlFor="backup">Sauvegarde à lire</label>
          <select id="backup" value={backup} disabled={running !== null} onChange={(e) => setPicked(e.target.value)}>
            {state.backups.map((b) => <option key={b.name} value={b.name}>{b.name}, {new Date(b.modified).toLocaleString('fr', { dateStyle: 'medium', timeStyle: 'short' })}, {sizeOf(b.bytes)}</option>)}
          </select>
          <div className="actions">
            <button className={ready ? '' : 'primary'} disabled={running !== null} onClick={() => void start(true)}>Analyser</button>
            <button className={ready ? 'primary' : ''} disabled={running !== null || !ready} onClick={() => void start(false)}>{ready ? `Importer ${n(report.notes.created + report.notes.updated)} notes` : 'Importer'}</button>
          </div>
        </>
      )}
      {running && (
        <div role="status">
          <p>{running.dryRun ? 'Analyse' : 'Import'} en cours{running.total > 0 ? ` : ${n(running.done)} notes sur ${n(running.total)}` : ', copie de la sauvegarde'}</p>
          <progress max={running.total || 1} value={running.total ? running.done : undefined} />
        </div>
      )}
      {state?.error && <p role="alert">L'opération s'est arrêtée : {state.error}. Vous pouvez la relancer sans risque de doublon.</p>}
      {report && !running && <Report report={report} />}
    </article>
  )
}

function Report({ report: r }: { report: ImportReport }) {
  const groups = Object.keys(KINDS).map((kind) => ({ kind, issues: r.issues.filter((i) => i.kind === kind) })).filter((g) => g.issues.length > 0)
  const rows: [string, string][] = [
    ['Notes trouvées', n(r.notes.found)],
    [r.dryRun ? 'Notes à créer' : 'Notes créées', n(r.notes.created)],
    ...(r.notes.updated ? [[r.dryRun ? 'Notes à mettre à jour' : 'Notes mises à jour', n(r.notes.updated)] as [string, string]] : []),
    ...(r.notes.unchanged ? [['Déjà importées', n(r.notes.unchanged)] as [string, string]] : []),
    ['Notes laissées de côté', n(r.notes.skipped)],
    ['Anciennes versions', `${n(r.versions.kept)} reprises, ${n(r.versions.identical)} sans changement${r.versions.skipped ? `, ${n(r.versions.skipped)} laissées` : ''}`],
    ['Pièces jointes', `${n(r.files.kept)} sur ${n(r.files.found)}, ${sizeOf(r.files.bytes)}`],
    ['Étiquettes et relations', `${n(r.links.labels)} et ${n(r.links.relations)}${r.links.brokenRelations ? `, dont ${n(r.links.brokenRelations)} vers une note absente` : ''}`],
    ['Notes à plusieurs emplacements', n(r.links.clones)],
  ]
  return (
    <section aria-label="Rapport">
      <h2>{r.dryRun ? "Ce que l'import fera" : 'Import terminé'}</h2>
      <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      <p>{Object.entries(r.byType).sort((a, b) => b[1] - a[1]).map(([t, c]) => `${TYPES[t] ?? t} : ${n(c)}`).join(' · ')}</p>
      {groups.length === 0 && <p>Aucun problème trouvé.</p>}
      {groups.map(({ kind, issues }) => (
        <details key={kind} open={kind === 'failed' || kind === 'text'}>
          <summary>{KINDS[kind]} ({n(issues.length)})</summary>
          <ul>{issues.map((i, k) => <li key={k}>{i.docId && !r.dryRun ? <a href={`#/n/${i.docId}`}>{i.title || 'Sans titre'}</a> : <strong>{i.title || 'Sans titre'}</strong>}<span>{i.detail}</span></li>)}</ul>
        </details>
      ))}
      {r.simplified.length > 0 && (
        <details>
          <summary>Mise en forme simplifiée ({n(r.simplified.reduce((s, x) => s + x.count, 0))})</summary>
          <p>Le texte est repris. Le fichier HTML d'origine reste joint à chaque note.</p>
          <ul>{r.simplified.map((s) => <li key={s.element}><strong>{s.element}</strong><span>{n(s.count)} fois</span></li>)}</ul>
        </details>
      )}
    </section>
  )
}
