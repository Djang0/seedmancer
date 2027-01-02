import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import * as Y from 'yjs'
import { MARKERS, addMarker, linkMarker, markerText, moveMarker, readMarkers, removeMarker, type FileRef, type Marker } from '@seedmancer/core'
import { imageUrl } from './files.ts'
import type { Summary } from './local.ts'
import { setText } from './session.ts'

const PIN = L.divIcon({
  className: 'pin',
  iconSize: [32, 42],
  iconAnchor: [16, 41],
  html: '<svg viewBox="0 0 32 42" width="32" height="42" aria-hidden="true"><path d="M16 1a15 15 0 0 0-15 15c0 10 15 25 15 25s15-15 15-25A15 15 0 0 0 16 1z" fill="currentColor" stroke="#fff" stroke-width="2"/><circle cx="16" cy="16" r="5.5" fill="#fff"/></svg>',
})

type Props = { doc: Y.Doc; file: FileRef; notes: Summary[]; readOnly: boolean }
type View = { map: L.Map; width: number; height: number; layer: L.LayerGroup; pins: Map<string, L.Marker> }

/** Image sur laquelle on zoome, avec des marqueurs enregistrés dans la note. */
export default function MapView({ doc, file, notes, readOnly }: Props) {
  const host = useRef<HTMLDivElement>(null)
  const [view, setView] = useState<View | null>(null)
  const [failed, setFailed] = useState(false)
  const [markers, setMarkers] = useState(() => readMarkers(doc))
  const [selected, setSelected] = useState<string | null>(null)
  const marker = markers.find((m) => m.id === selected)

  /** Marqueur en train d'être glissé : une synchro ne doit pas le faire sauter. */
  const held = useRef<string | null>(null)
  const undo = useRef<Y.UndoManager | null>(null)
  const [can, setCan] = useState({ undo: false, redo: false })
  useEffect(() => {
    const shared = doc.getMap(MARKERS)
    const read = () => setMarkers(readMarkers(doc))
    read()
    shared.observeDeep(read)
    const manager = new Y.UndoManager(shared)
    const update = () => setCan({ undo: manager.canUndo(), redo: manager.canRedo() })
    for (const event of ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const) manager.on(event, update)
    undo.current = manager
    return () => {
      shared.unobserveDeep(read)
      manager.destroy()
    }
  }, [doc])

  /** Chaque geste s'annule séparément. */
  const act = (fn: () => void) => {
    undo.current?.stopCapturing()
    fn()
    undo.current?.stopCapturing()
  }
  const add = (x: number, y: number) => {
    const id = crypto.randomUUID()
    act(() => addMarker(doc, { id, x, y, title: '', text: '' }))
    setSelected(id)
  }
  // Leaflet garde ses écouteurs : ils passent par ici pour toujours voir l'état actuel.
  const latest = useRef({ add, act, readOnly })
  latest.current = { add, act, readOnly }

  useEffect(() => {
    let alive = true
    let map: L.Map | undefined
    let resize: ResizeObserver | undefined
    setFailed(false)
    void (async () => {
      const url = await imageUrl(file.hash, file.mime)
      const image = new Image()
      image.src = url
      await image.decode()
      if (!alive || !host.current) return
      const width = image.naturalWidth || 1000
      const height = image.naturalHeight || 1000
      const bounds = L.latLngBounds([0, 0], [height, width])
      // tapHold : sur iPad, un appui long tient lieu de clic droit. Ailleurs, le navigateur s'en charge déjà.
      map = L.map(host.current, { crs: L.CRS.Simple, attributionControl: false, zoomControl: false, zoomSnap: 0.25, zoomDelta: 0.5, maxZoom: 2, minZoom: -8, maxBounds: bounds.pad(0.3), tapHold: L.Browser.safari && navigator.maxTouchPoints > 0 })
      L.control.zoom({ zoomInTitle: 'Zoomer', zoomOutTitle: 'Dézoomer' }).addTo(map)
      L.imageOverlay(url, bounds, { alt: file.name }).addTo(map)
      map.fitBounds(bounds)
      const fit = () => {
        map!.invalidateSize()
        map!.setMinZoom(Math.min(0, map!.getBoundsZoom(bounds)))
      }
      fit()
      resize = new ResizeObserver(fit)
      resize.observe(host.current)
      map.on('contextmenu', (e) => {
        if (!latest.current.readOnly && bounds.contains(e.latlng)) latest.current.add(e.latlng.lng / width, 1 - e.latlng.lat / height)
      })
      map.on('click', () => setSelected(null))
      setView({ map, width, height, layer: L.layerGroup().addTo(map), pins: new Map() })
    })().catch(() => alive && setFailed(true))
    return () => {
      alive = false
      resize?.disconnect()
      map?.remove()
      setView(null)
    }
  }, [file.hash, file.mime, file.name])

  useEffect(() => {
    if (!view) return
    const { pins, layer, width, height } = view
    const here = new Set(markers.map((m) => m.id))
    for (const [id, pin] of pins) if (!here.has(id)) {
      pin.remove()
      pins.delete(id)
    }
    for (const m of markers) {
      const at = L.latLng(height * (1 - m.y), width * m.x)
      let pin = pins.get(m.id)
      if (!pin) {
        pin = L.marker(at, { icon: PIN, draggable: true }).addTo(layer)
        pin.on('click', () => setSelected(m.id))
        const moved = pin
        pin.on('dragstart', () => { held.current = m.id })
        pin.on('dragend', () => {
          held.current = null
          const { lat, lng } = moved.getLatLng()
          latest.current.act(() => moveMarker(doc, m.id, lng / width, 1 - lat / height))
        })
        pins.set(m.id, pin)
      } else if (!pin.getLatLng().equals(at) && held.current !== m.id) pin.setLatLng(at)
      if (readOnly) pin.dragging?.disable()
      else pin.dragging?.enable()
      const el = pin.getElement()
      el?.setAttribute('title', m.title || 'Marqueur sans titre')
      el?.setAttribute('data-selected', String(m.id === selected))
    }
  }, [view, markers, readOnly, selected, doc])

  function addAtCenter() {
    if (!view) return
    const { lat, lng } = view.map.getCenter()
    add(lng / view.width, 1 - lat / view.height)
  }
  function show(m: Marker) {
    setSelected(m.id)
    view?.map.panTo([view.height * (1 - m.y), view.width * m.x])
  }

  return (
    <section className="map" aria-label="Carte">
      {!readOnly && (
        <div className="map-tools">
          <button disabled={!view} onClick={addAtCenter}>Ajouter un marqueur</button>
          <button disabled={!can.undo} onClick={() => undo.current?.undo()}>Annuler sur la carte</button>
          <button disabled={!can.redo} onClick={() => undo.current?.redo()}>Refaire sur la carte</button>
          <p>Clic droit ou appui long pour placer un marqueur. Glissez-le pour le déplacer.</p>
        </div>
      )}
      {failed ? <p className="notice">L'image de la carte n'est pas disponible hors ligne sur cet appareil. Les marqueurs restent lisibles ci-dessous.</p> : null}
      <div className="map-area">
        <div ref={host} className="map-canvas" hidden={failed} />
        {marker && <Card key={marker.id} doc={doc} marker={marker} notes={notes} readOnly={readOnly} onClose={() => setSelected(null)} onRemove={() => { act(() => removeMarker(doc, marker.id)); setSelected(null) }} />}
      </div>
      {markers.length > 0 && (
        <details className="marker-list">
          <summary>{markers.length} marqueur{markers.length > 1 ? 's' : ''}</summary>
          <ul>{markers.map((m) => <li key={m.id}><button onClick={() => show(m)}>{m.title || 'Sans titre'}</button></li>)}</ul>
        </details>
      )}
    </section>
  )
}

function Card({ doc, marker, notes, readOnly, onClose, onRemove }: { doc: Y.Doc; marker: Marker; notes: Summary[]; readOnly: boolean; onClose: () => void; onRemove: () => void }) {
  const choices = useMemo(() => notes.filter((n) => !n.trashed && n.title).sort((a, b) => a.title.localeCompare(b.title, 'fr')), [notes])
  const linked = marker.note ? notes.find((n) => n.id === marker.note) : undefined
  const write = (field: 'title' | 'text', value: string) => {
    const text = markerText(doc, marker.id, field)
    if (text) setText(text, value)
  }
  return (
    <div className="marker-card" role="group" aria-label="Marqueur">
      {readOnly ? (
        <>
          <strong>{marker.title || 'Sans titre'}</strong>
          {marker.text && <p>{marker.text}</p>}
        </>
      ) : (
        <>
          <label>Nom du marqueur<input value={marker.title} autoFocus={!marker.title} onChange={(e) => write('title', e.target.value)} /></label>
          <label>Description<textarea rows={4} value={marker.text} onChange={(e) => write('text', e.target.value)} /></label>
          <label>Note liée
            <select value={marker.note ?? ''} onChange={(e) => linkMarker(doc, marker.id, e.target.value || null)}>
              <option value="">Aucune</option>
              {marker.note && !choices.some((n) => n.id === marker.note) && <option value={marker.note}>{linked?.title || 'Note absente'}</option>}
              {choices.map((n) => <option key={n.id} value={n.id}>{n.title}</option>)}
            </select>
          </label>
        </>
      )}
      {linked && <a href={`#/n/${linked.id}`}>Ouvrir « {linked.title || 'Sans titre'} »</a>}
      <div className="actions">
        {!readOnly && <button onClick={onRemove}>Retirer</button>}
        <button onClick={onClose}>Fermer</button>
      </div>
    </div>
  )
}
