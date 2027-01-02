import { useCallback, useEffect, useState, type FormEvent } from 'react'
import type { Access } from '@seedmancer/core'

/** Clés des IA : une par projet, limitée à l'espace du même nom. */
export default function AccessView({ token, spaces }: { token: string; spaces: string[] }) {
  const [list, setList] = useState<Access[] | null>(null)
  const [fresh, setFresh] = useState<{ project: string; token: string } | null>(null)
  const [revoking, setRevoking] = useState('')
  const [error, setError] = useState('')

  const call = useCallback(async (path: string, method = 'GET', body?: object) => {
    const r = await fetch(`/api/accesses${path}`, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
    if (!r.ok) throw new Error(`Le serveur a répondu une erreur (${r.status}).`)
    return r.json() as Promise<unknown>
  }, [token])
  const attempt = useCallback(async (fn: () => Promise<void>) => {
    try {
      await fn()
      setError('')
    } catch (err) {
      setError(err instanceof TypeError ? 'Serveur injoignable. Les clés se gèrent en ligne.' : String((err as Error).message))
    }
  }, [])
  const refresh = useCallback(() => attempt(async () => setList((await call('')) as Access[])), [attempt, call])
  useEffect(() => { void refresh() }, [refresh])

  async function create(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const form = e.currentTarget
    const project = String(new FormData(form).get('project')).trim()
    await attempt(async () => {
      const made = (await call('', 'POST', { project })) as { token: string }
      setFresh({ project, token: made.token })
      form.reset()
      setList((await call('')) as Access[])
    })
  }
  const command = fresh && `claude mcp add --transport http seedmancer ${location.origin}/mcp --header "Authorization: Bearer ${fresh.token}"`

  return (
    <article className="import">
      <a className="back" href="#/">Notes</a>
      <h1>Accès des IA</h1>
      <p>Une clé ouvre un seul espace. L'IA y cherche, y lit, dépose des idées et crée des notes à relire. Elle ne peut ni modifier une note sans votre accord, ni supprimer.</p>
      <p>Ce que Claude lit quitte votre serveur. Une note « locale uniquement » lui reste invisible.</p>
      {error && <p role="alert">{error}</p>}
      <form onSubmit={create}>
        <label htmlFor="project">Espace du projet</label>
        <input id="project" name="project" list="spaces" maxLength={80} required placeholder="we-fly" autoComplete="off" />
        <datalist id="spaces">{spaces.map((s) => <option key={s} value={s} />)}</datalist>
        <div className="actions"><button className="primary">Créer une clé</button></div>
      </form>
      {fresh && (
        <section aria-label="Nouvelle clé">
          <h2>Clé de {fresh.project}</h2>
          <p>Elle n'est affichée qu'une fois. Lancez cette commande dans le dossier du projet, sur une machine reliée à Tailscale :</p>
          <pre>{command}</pre>
          <button onClick={() => void navigator.clipboard.writeText(command!)}>Copier la commande</button>
        </section>
      )}
      {list && (
        <section>
          <h2>Clés actives</h2>
          {list.length === 0 && <p>Aucune IA n'a accès à vos notes.</p>}
          <ul className="keys">
            {list.map((a) => (
              <li key={a.id}>
                <strong>{a.project}</strong>
                <span>créée le {new Date(a.createdAt).toLocaleString('fr', { dateStyle: 'medium', timeStyle: 'short' })}</span>
                {revoking === a.id
                  ? <button className="danger" onClick={() => void attempt(async () => { await call(`/${a.id}`, 'DELETE'); setRevoking(''); await refresh() })}>Confirmer : couper l'accès</button>
                  : <button onClick={() => setRevoking(a.id)}>Révoquer</button>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </article>
  )
}
