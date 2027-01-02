import { useEffect, useRef, useState } from 'react'
import type { FileRef } from '@seedmancer/core'
import { PICTURES, imageUrl, sendPicture } from './files.ts'
import type { LocalStore, Summary } from './local.ts'
import { placePins, readOldMap, type OldMap } from './renderMap.ts'
import type { NoteSession } from './session.ts'

type Props = { store: LocalStore; note: Summary; notes: Summary[]; session: NoteSession }

/** Propose de transformer une ancienne carte de Trilium, faite d'un script, en vraie note « Carte ». */
export function OldMapOffer({ store, note, notes, session }: Props) {
  const [old, setOld] = useState<OldMap | null>(null)
  const [hash, setHash] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const picker = useRef<HTMLInputElement>(null)
  useEffect(() => {
    let alive = true
    void readOldMap(note, notes, (id) => store.load(id)).then((found) => {
      if (!alive) return
      setOld(found)
      setHash((h) => h || (found?.images[0]?.hash ?? ''))
    })
    return () => { alive = false }
  }, [store, note, notes])
  if (!old) return null

  async function convert(choose: () => Promise<FileRef>) {
    setBusy(true)
    setError('')
    try {
      const image = await choose()
      const picture = new Image()
      picture.src = await imageUrl(image.hash, image.mime).catch(() => { throw new Error("L'image n'est pas encore sur cet appareil. Vérifiez la connexion, puis réessayez.") })
      await picture.decode().catch(() => { throw new Error("Cette image n'est pas lisible.") })
      const size = old!.size ?? { width: picture.naturalWidth, height: picture.naturalHeight }
      if (old!.pins.some((p) => p.lng < 0 || p.lat < 0 || p.lng > size.width || p.lat > size.height)) throw new Error("Des marqueurs tombent en dehors de cette image. Ce n'est sans doute pas celle de la carte d'origine, ou elle a été réduite.")
      // Les marqueurs d'abord : après une coupure, la proposition est encore là et recommencer ne crée pas de doublon.
      session.because('Carte reprise de Trilium', () => placePins(session.doc, old!.pins, size))
      const files = note.meta?.files ?? []
      await store.describe([note.id], { map: { file: image.hash }, files: files.some((f) => f.hash === image.hash) ? files : [...files, image] })
    } catch (err) {
      setError((err as Error).message)
      setBusy(false)
    }
  }
  const count = `${old.pins.length} marqueur${old.pins.length > 1 ? 's' : ''}`
  return (
    <div className="notice old-map">
      <p>Cette page affichait une carte avec {count}. Seedmancer peut la reprendre sans exécuter le script.{old.images.length === 0 && " Son image n'est pas dans vos notes : choisissez-la sur cet appareil."}</p>
      {old.images.length > 1 && (
        <label>Image de la carte
          <select value={hash} onChange={(e) => setHash(e.target.value)}>{old.images.map((f) => <option key={f.hash} value={f.hash}>{f.name}</option>)}</select>
        </label>
      )}
      <div className="actions">
        {old.images.length > 0 && <button className="primary" disabled={busy} onClick={() => void convert(async () => old.images.find((f) => f.hash === hash) ?? old.images[0]!)}>Reprendre la carte</button>}
        <button className={old.images.length > 0 ? undefined : 'primary'} disabled={busy} onClick={() => picker.current?.click()}>{old.images.length > 0 ? 'Choisir une autre image' : "Choisir l'image"}</button>
        <input ref={picker} type="file" accept={PICTURES} hidden aria-label="Image de l'ancienne carte" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void convert(() => sendPicture(file)) }} />
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
