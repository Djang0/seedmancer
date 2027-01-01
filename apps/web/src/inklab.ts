import { InkSurface, type Paper, type Stats, type Stroke, type Tool } from '@seedmancer/ink'

/** Banc d'essai de l'encre, sans framework : il sert dans l'app et dans la page de démonstration. */

const COLORS = [['Encre', '#14211d'], ['Bleu', '#1d4fd7'], ['Rose', '#d81b60'], ['Vert', '#0b8a5f']] as const
const SIZES = [['Fin', 2], ['Moyen', 3.4], ['Épais', 6]] as const
const TOOLS = [['pen', 'Stylo'], ['highlighter', 'Surligneur'], ['eraser', 'Gomme']] as const
const PAPERS = [['ruled', 'Ligné'], ['grid', 'Quadrillé'], ['blank', 'Blanc']] as const

/** Sauvegarde locale du banc d'essai. L'encre des vraies notes passera par le journal. */
function shelf() {
  const ready = new Promise<IDBDatabase>((resolve, reject) => {
    const r = indexedDB.open('seedmancer-encre', 1)
    r.onupgradeneeded = () => r.result.createObjectStore('page')
    r.onsuccess = () => resolve(r.result)
    r.onerror = () => reject(r.error)
  })
  ready.catch(() => {})
  return {
    async read(): Promise<Stroke[]> {
      const db = await ready
      return new Promise((resolve, reject) => {
        const r = db.transaction('page').objectStore('page').get('strokes')
        r.onsuccess = () => resolve((r.result as Stroke[] | undefined) ?? [])
        r.onerror = () => reject(r.error)
      })
    },
    async write(strokes: Stroke[]) {
      const db = await ready
      db.transaction('page', 'readwrite').objectStore('page').put(strokes, 'strokes')
    },
  }
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]> = {}, ...children: (Node | string)[]): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  Object.assign(node, props)
  node.append(...children)
  return node
}

export function mountInkLab(host: HTMLElement): () => void {
  const page = el('div', { className: 'lab-page' })
  const bar = el('div', { className: 'lab-bar' })
  const lab = el('div', { className: 'lab' }, bar, page)
  host.append(lab)

  const surface = new InkSurface(page, { desk: '#0e3b32', paper: '#ffffff', rule: '#d3e0e6' })
  const ink = { color: COLORS[0][1] as string, size: SIZES[1][1] as number, tool: 'pen' as Tool }
  const sync = () => {
    surface.tool = ink.tool
    const marker = ink.tool === 'highlighter'
    surface.color = marker && ink.color === COLORS[0][1] ? '#f2c200' : ink.color
    surface.size = marker ? ink.size * 7 : ink.size
  }

  /** Groupe de boutons dont un seul est actif. */
  function choice<T>(label: string, options: { value: T; name: string; face?: Node; className?: string }[], current: T, pick: (value: T) => void) {
    const group = el('fieldset', { className: 'lab-set' })
    group.setAttribute('aria-label', label)
    const buttons = options.map(({ value, name, face, className }) => {
      const b = el('button', { type: 'button', title: name, className: className ?? '' }, face ?? name)
      if (face) b.setAttribute('aria-label', name)
      b.setAttribute('aria-pressed', String(value === current))
      b.addEventListener('click', () => {
        buttons.forEach((o) => o.setAttribute('aria-pressed', String(o === b)))
        pick(value)
      })
      return b
    })
    group.append(...buttons)
    bar.append(group)
  }
  const button = (name: string, run: () => void) => {
    const b = el('button', { type: 'button' }, name)
    b.addEventListener('click', run)
    return b
  }

  choice<Tool>('Outil', TOOLS.map(([value, name]) => ({ value, name })), ink.tool, (tool) => { ink.tool = tool; sync() })
  choice<string>('Couleur', COLORS.map(([name, value]) => {
    const face = el('i')
    face.style.setProperty('--c', value)
    return { value, name, face, className: 'dot swatch' }
  }), ink.color, (color) => { ink.color = color; sync() })
  choice<number>('Épaisseur', SIZES.map(([name, value]) => {
    const face = el('i')
    face.style.width = face.style.height = `${value * 2.4}px`
    return { value, name, face, className: 'dot' }
  }), ink.size, (size) => { ink.size = size; sync() })
  choice<Paper>('Papier', PAPERS.map(([value, name]) => ({ value, name })), 'ruled', (paper) => surface.setPaper(paper))

  const undo = button('Annuler', () => surface.undo())
  const redo = button('Refaire', () => surface.redo())
  const clear = button('Effacer tout', () => surface.clear())
  const measures = button('Mesures', () => {
    panel.hidden = !panel.hidden
    measures.setAttribute('aria-pressed', String(!panel.hidden))
  })
  measures.setAttribute('aria-pressed', 'false')
  const history = el('div', { className: 'lab-set' }, undo, redo, clear, measures)
  bar.append(history)

  const rows = el('dl')
  const toggle = (name: string, checked: boolean, set: (on: boolean) => void) => {
    const input = el('input', { type: 'checkbox', checked })
    input.addEventListener('change', () => { set(input.checked); surface.resetStats() })
    return el('label', {}, name, input)
  }
  let report = ''
  const copy = button('Copier les mesures', () => {
    navigator.clipboard.writeText(report).then(
      () => (copy.textContent = 'Copié'),
      () => (copy.textContent = 'Copie refusée par le navigateur'),
    )
    setTimeout(() => (copy.textContent = 'Copier les mesures'), 2000)
  })
  copy.className = 'lab-copy'
  const panel = el('div', { className: 'lab-panel', hidden: true },
    rows,
    toggle('Prédiction du trait', surface.prediction, (on) => (surface.prediction = on)),
    toggle('Dessiner au doigt, sans stylet', surface.fingerDraws, (on) => (surface.fingerDraws = on)),
    el('p', {}, "Le délai s'arrête à la fin du dessin. Le temps d'affichage de l'écran s'y ajoute."),
    copy)
  page.append(panel)

  surface.onStats = (s: Stats) => {
    const yes = (v: boolean) => (v ? 'oui' : 'pas vu')
    const values: [string, string][] = [
      ['Pointeur', s.pointer || 'aucun'],
      ['Délai médian', `${s.delayMedian.toFixed(1)} ms`],
      ['Délai, pires 5 %', `${s.delayWorst.toFixed(1)} ms`],
      ['Points par seconde', s.pointsPerSecond.toFixed(0)],
      ['Pression', yes(s.pressure)],
      ['Points intermédiaires', yes(s.coalesced)],
      ['Points prédits', yes(s.predicted)],
      ['Contacts de paume ignorés', String(s.palmsIgnored)],
    ]
    rows.replaceChildren(...values.flatMap(([k, v]) => [el('dt', {}, k), el('dd', {}, v)]))
    report = [...values, ['Prédiction active', surface.prediction ? 'oui' : 'non'], ['Navigateur', navigator.userAgent]].map(([k, v]) => `${k} : ${v}`).join('\n')
  }
  const buttons = () => {
    undo.disabled = !surface.ink.canUndo
    redo.disabled = !surface.ink.canRedo
    clear.disabled = surface.ink.strokes.length === 0
  }
  const store = shelf()
  let touched = false
  surface.onChange = () => {
    touched = true
    buttons()
    store.write(surface.ink.strokes).catch(() => {})
  }
  store.read().then((strokes) => { if (!touched) { surface.load(strokes); buttons() } }, () => {})
  sync()
  buttons()
  surface.resetStats()

  const keys = (e: KeyboardEvent) => {
    if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return
    e.preventDefault()
    if (e.shiftKey) surface.redo()
    else surface.undo()
  }
  addEventListener('keydown', keys)
  return () => {
    removeEventListener('keydown', keys)
    surface.destroy()
    lab.remove()
  }
}
