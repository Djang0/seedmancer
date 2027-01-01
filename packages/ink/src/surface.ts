import { Ink, PAGE_HEIGHT, PAGE_WIDTH, boxOf, hits, widthAt, type Box, type Point, type Stroke, type Tool } from './model.ts'

export type Paper = 'blank' | 'ruled' | 'grid'
export type Stats = {
  /** Délai entre la lecture du stylet par le navigateur et la fin du dessin. N'inclut pas l'écran. */
  delayMedian: number
  delayWorst: number
  pointsPerSecond: number
  pressure: boolean
  coalesced: boolean
  predicted: boolean
  palmsIgnored: number
  pointer: string
}
export type Theme = { desk: string; paper: string; rule: string }

type Live = { pointer: number; stroke: Stroke; drawn: number; smooth: number }

const PALM_QUIET_MS = 500
const PAN_THRESHOLD = 8
const GAP = 28

/**
 * Surface d'écriture. Deux calques :
 * - `base` : le papier et l'encre, y compris le trait en cours, dessiné segment par segment ;
 * - `over` : ce qui change à chaque image (prédiction, surligneur en cours, gomme).
 */
export class InkSurface {
  readonly ink = new Ink()
  tool: Tool = 'pen'
  color = '#14211d'
  size = 3
  paper: Paper = 'ruled'
  prediction = true
  /** Sans stylet, le doigt peut dessiner. Dès qu'un stylet est vu, il ne sert plus qu'à défiler. */
  fingerDraws = false
  pages = 3

  onChange: () => void = () => {}
  onStats: (stats: Stats) => void = () => {}

  readonly #host: HTMLElement
  readonly #base: HTMLCanvasElement
  readonly #over: HTMLCanvasElement
  readonly #b: CanvasRenderingContext2D
  readonly #o: CanvasRenderingContext2D
  readonly #boxes = new WeakMap<Stroke, Box>()
  readonly #cleanup: (() => void)[] = []
  #theme: Theme
  #w = 0
  #h = 0
  #dpr = 1
  #view = { x: 0, y: 0, k: 1 }
  #fitted = false
  #frame = 0

  #live: Live | null = null
  #erasing: { pointer: number; before: Stroke[]; at: Point | null } | null = null
  #touches = new Map<number, { x: number; y: number; startX: number; startY: number; panning: boolean }>()
  #penSeen = false
  #penAt = -Infinity
  #delays: number[] = []
  #rate: number[] = []
  #palms = 0
  #caps = { pressure: false, coalesced: false, predicted: false }
  #pointer = ''

  constructor(host: HTMLElement, theme: Theme) {
    this.#host = host
    this.#theme = theme
    const canvas = () => {
      const c = document.createElement('canvas')
      c.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none'
      host.append(c)
      return c
    }
    this.#base = canvas()
    this.#over = canvas()
    this.#b = this.#base.getContext('2d', { alpha: false, desynchronized: true })!
    this.#o = this.#over.getContext('2d', { desynchronized: true })!

    const on = <K extends keyof HTMLElementEventMap>(type: K, fn: (e: HTMLElementEventMap[K]) => void) => {
      this.#over.addEventListener(type, fn, { passive: false })
      this.#cleanup.push(() => this.#over.removeEventListener(type, fn))
    }
    on('pointerdown', (e) => this.#down(e))
    on('pointermove', (e) => this.#move(e))
    on('pointerup', (e) => this.#up(e, false))
    on('pointercancel', (e) => this.#up(e, true))
    on('wheel', (e) => this.#wheel(e))
    on('contextmenu', (e) => e.preventDefault())
    // Safari : sans cela, la loupe, la sélection et le zoom au double appui interrompent l'écriture.
    for (const type of ['touchstart', 'touchmove', 'touchend'] as const) on(type, (e) => e.cancelable && e.preventDefault())

    const resize = new ResizeObserver(() => this.#resize())
    resize.observe(host)
    this.#cleanup.push(() => resize.disconnect())
    this.#resize()
  }

  destroy() {
    cancelAnimationFrame(this.#frame)
    this.#cleanup.forEach((fn) => fn())
    this.#base.remove()
    this.#over.remove()
  }

  setTheme(theme: Theme) {
    this.#theme = theme
    this.redraw()
  }
  setPaper(paper: Paper) {
    this.paper = paper
    this.redraw()
  }
  load(strokes: Stroke[]) {
    this.ink.strokes = strokes
    this.redraw()
  }
  undo() {
    this.ink.undo()
    this.#committed()
  }
  redo() {
    this.ink.redo()
    this.#committed()
  }
  clear() {
    if (this.ink.strokes.length === 0) return
    this.ink.commit([])
    this.#committed()
  }
  resetStats() {
    this.#delays = []
    this.#rate = []
    this.#palms = 0
    this.#report()
  }

  #committed() {
    this.redraw()
    this.onChange()
  }

  /* Vue */

  #resize() {
    const { width, height } = this.#host.getBoundingClientRect()
    if (width === 0 || height === 0) return
    this.#w = width
    this.#h = height
    this.#dpr = Math.min(3, devicePixelRatio || 1)
    for (const c of [this.#base, this.#over]) {
      c.width = Math.round(width * this.#dpr)
      c.height = Math.round(height * this.#dpr)
    }
    if (!this.#fitted) {
      this.#view.k = Math.min((width - 32) / PAGE_WIDTH, 1.15)
      this.#view.y = 16
      this.#fitted = true
    }
    this.#clamp()
    this.#paint()
  }

  #clamp() {
    const v = this.#view
    const min = Math.min((this.#w - 32) / PAGE_WIDTH, 1)
    v.k = Math.min(6, Math.max(min * 0.6, v.k))
    const w = PAGE_WIDTH * v.k
    const h = (this.pages * (PAGE_HEIGHT + GAP) - GAP) * v.k
    v.x = w + 32 <= this.#w ? (this.#w - w) / 2 : Math.min(16, Math.max(this.#w - w - 16, v.x))
    v.y = h + 32 <= this.#h ? 16 : Math.min(16, Math.max(this.#h - h - 16, v.y))
  }

  #toPage(x: number, y: number) {
    return { x: (x - this.#view.x) / this.#view.k, y: (y - this.#view.y) / this.#view.k }
  }
  #local(e: PointerEvent | WheelEvent) {
    const r = this.#over.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  redraw() {
    if (this.#frame) return
    this.#frame = requestAnimationFrame(() => {
      this.#frame = 0
      this.#paint()
    })
  }

  #pageTransform(c: CanvasRenderingContext2D) {
    const k = this.#view.k * this.#dpr
    c.setTransform(k, 0, 0, k, this.#view.x * this.#dpr, this.#view.y * this.#dpr)
  }

  #paint() {
    const c = this.#b
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.fillStyle = this.#theme.desk
    c.fillRect(0, 0, this.#base.width, this.#base.height)
    this.#pageTransform(c)
    const top = this.#toPage(0, 0)
    const end = this.#toPage(this.#w, this.#h)
    for (let i = 0; i < this.pages; i++) this.#sheet(c, i * (PAGE_HEIGHT + GAP), top.y, end.y)
    for (const s of this.ink.strokes) {
      let box = this.#boxes.get(s)
      if (!box) this.#boxes.set(s, (box = boxOf(s)))
      if (box.x1 < top.x || box.x0 > end.x || box.y1 < top.y || box.y0 > end.y) continue
      this.#stroke(c, s)
    }
    // Un redimensionnement en plein trait ne doit pas effacer ce qui vient d'être écrit.
    if (this.#live?.stroke.tool === 'pen') this.#stroke(c, this.#live.stroke)
    this.#overlay()
  }

  #sheet(c: CanvasRenderingContext2D, y: number, from: number, to: number) {
    if (y > to || y + PAGE_HEIGHT < from) return
    c.fillStyle = this.#theme.paper
    c.fillRect(0, y, PAGE_WIDTH, PAGE_HEIGHT)
    if (this.paper === 'blank') return
    c.lineCap = 'butt'
    c.strokeStyle = this.#theme.rule
    c.lineWidth = 1
    c.beginPath()
    const step = this.paper === 'ruled' ? 38 : 25
    for (let l = step * 2; l < PAGE_HEIGHT - step / 2; l += step) {
      c.moveTo(0, y + l)
      c.lineTo(PAGE_WIDTH, y + l)
    }
    if (this.paper === 'grid') for (let l = step; l < PAGE_WIDTH; l += step) {
      c.moveTo(l, y)
      c.lineTo(l, y + PAGE_HEIGHT)
    }
    c.stroke()
  }

  /* Encre */

  #stroke(c: CanvasRenderingContext2D, s: Stroke) {
    if (s.tool === 'highlighter') this.#marker(c, s)
    else this.#segments(c, s, s.points, 0)
  }

  #marker(c: CanvasRenderingContext2D, s: Stroke) {
    c.globalAlpha = 0.34
    c.strokeStyle = s.color
    c.lineWidth = s.size
    c.lineCap = c.lineJoin = 'round'
    c.beginPath()
    const [first, ...rest] = s.points
    c.moveTo(first!.x, first!.y)
    if (rest.length === 0) c.lineTo(first!.x + 0.01, first!.y)
    s.points.forEach((p, i) => {
      const next = s.points[i + 1]
      if (i > 0 && next) c.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2)
      else if (i > 0) c.lineTo(p.x, p.y)
    })
    c.stroke()
    c.globalAlpha = 1
  }

  /**
   * Courbe passant par les milieux des segments. Le même code sert en direct et à la relecture :
   * le trait ne change pas d'aspect quand on lève le stylet.
   */
  #segments(c: CanvasRenderingContext2D, s: Stroke, pts: Point[], from: number) {
    c.strokeStyle = c.fillStyle = s.color
    c.lineCap = c.lineJoin = 'round'
    if (from === 0) {
      const p = pts[0]!
      c.beginPath()
      c.arc(p.x, p.y, widthAt(s.size, p.p) / 2, 0, Math.PI * 2)
      c.fill()
    }
    for (let i = Math.max(1, from); i < pts.length; i++) {
      const a = pts[i - 1]!
      const b = pts[i]!
      const before = pts[i - 2] ?? a
      c.beginPath()
      c.lineWidth = widthAt(s.size, (a.p + b.p) / 2)
      c.moveTo((before.x + a.x) / 2, (before.y + a.y) / 2)
      c.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2)
      c.stroke()
    }
  }

  /** Dernier demi-segment et points prédits : redessinés à chaque image, jamais enregistrés. */
  #overlay(predicted: Point[] = []) {
    const c = this.#o
    c.setTransform(1, 0, 0, 1, 0, 0)
    c.clearRect(0, 0, this.#over.width, this.#over.height)
    this.#pageTransform(c)
    if (this.#live) {
      const { stroke } = this.#live
      if (stroke.tool === 'highlighter') this.#marker(c, { ...stroke, points: [...stroke.points, ...predicted] })
      else this.#tail(c, stroke, predicted)
    }
    const eraser = this.#erasing?.at
    if (eraser) {
      c.strokeStyle = '#7a8a84'
      c.lineWidth = 1.5 / this.#view.k
      c.beginPath()
      c.arc(eraser.x, eraser.y, this.#eraserRadius(), 0, Math.PI * 2)
      c.stroke()
    }
  }

  #tail(c: CanvasRenderingContext2D, s: Stroke, predicted: Point[]) {
    const last = s.points.at(-1)!
    const before = s.points.at(-2) ?? last
    c.strokeStyle = s.color
    c.lineCap = c.lineJoin = 'round'
    c.lineWidth = widthAt(s.size, last.p)
    c.beginPath()
    c.moveTo((before.x + last.x) / 2, (before.y + last.y) / 2)
    c.lineTo(last.x, last.y)
    for (const p of predicted) c.lineTo(p.x, p.y)
    c.stroke()
  }

  #eraserRadius() {
    return 11 / this.#view.k
  }

  /* Pointeurs */

  #isPalm(e: PointerEvent): boolean {
    if (e.pointerType !== 'touch') return false
    return this.#live !== null || this.#erasing !== null || performance.now() - this.#penAt < PALM_QUIET_MS
  }

  #down(e: PointerEvent) {
    e.preventDefault()
    if (e.pointerType === 'pen') {
      this.#penSeen = true
      this.#penAt = performance.now()
      // La paume touche souvent l'écran juste avant la pointe : on abandonne ce défilement.
      this.#palms += this.#touches.size
      this.#touches.clear()
    }
    if (this.#isPalm(e)) {
      this.#palms++
      return
    }
    const draws = e.pointerType === 'pen' || (e.pointerType === 'mouse' && e.button === 0) || (e.pointerType === 'touch' && this.fingerDraws && !this.#penSeen && this.#touches.size === 0)
    if (e.pointerType === 'touch' && !draws) {
      if (this.#live || this.#erasing) return
      const { x, y } = this.#local(e)
      this.#touches.set(e.pointerId, { x, y, startX: x, startY: y, panning: this.#touches.size > 0 })
      this.#capture(e)
      return
    }
    if (!draws || this.#live || this.#erasing) return
    this.#capture(e)
    this.#pointer = { pen: 'stylet', touch: 'doigt', mouse: 'souris' }[e.pointerType] ?? e.pointerType
    const { x, y } = this.#local(e)
    const at = this.#toPage(x, y)
    // Bouton gomme des stylets qui en ont un.
    if (this.tool === 'eraser' || (e.buttons & 32) !== 0) {
      this.#erasing = { pointer: e.pointerId, before: this.ink.strokes, at: null }
      this.#eraseAt(at)
      this.#overlay()
      return
    }
    const p = this.#pressure(e)
    const stroke: Stroke = { id: crypto.randomUUID(), tool: this.tool === 'highlighter' ? 'highlighter' : 'pen', color: this.color, size: this.size, points: [{ ...at, p }] }
    this.#live = { pointer: e.pointerId, stroke, drawn: 0, smooth: p }
    this.#drawLive([])
    this.#measure(e, 1)
  }

  #move(e: PointerEvent) {
    const touch = this.#touches.get(e.pointerId)
    if (touch) return this.#pan(e, touch)
    if (this.#erasing?.pointer === e.pointerId) {
      if (e.pointerType === 'pen') this.#penAt = performance.now()
      for (const ev of this.#coalesced(e)) {
        const { x, y } = this.#local(ev)
        this.#eraseAt(this.#toPage(x, y))
      }
      this.#overlay()
      return
    }
    const live = this.#live
    if (live?.pointer !== e.pointerId) return
    if (e.pointerType === 'pen') this.#penAt = performance.now()
    const events = this.#coalesced(e)
    for (const ev of events) this.#add(live, ev)
    this.#drawLive(this.prediction ? this.#predicted(e, live.smooth) : [])
    this.#measure(events.at(-1)!, events.length)
  }

  #add(live: Live, e: PointerEvent) {
    const { x, y } = this.#local(e)
    const at = this.#toPage(x, y)
    const last = live.stroke.points.at(-1)!
    if (Math.hypot(at.x - last.x, at.y - last.y) * this.#view.k < 0.4) return
    live.smooth += (this.#pressure(e) - live.smooth) * 0.35
    live.stroke.points.push({ ...at, p: live.smooth })
  }

  #up(e: PointerEvent, cancelled: boolean) {
    if (this.#touches.delete(e.pointerId)) return
    if (this.#erasing?.pointer === e.pointerId) {
      const { before } = this.#erasing
      this.#erasing = null
      const after = this.ink.strokes
      if (after.length !== before.length) {
        this.ink.strokes = before
        this.ink.commit(after)
        this.onChange()
      }
      this.#overlay()
      return
    }
    const live = this.#live
    if (live?.pointer !== e.pointerId) return
    if (e.pointerType === 'pen') this.#penAt = performance.now()
    if (!cancelled) for (const ev of this.#coalesced(e)) this.#add(live, ev)
    this.#live = null
    // Un trait interrompu par le système est gardé : mieux vaut un trait de trop qu'un trait perdu.
    const { stroke } = live
    const last = stroke.points.at(-1)!
    if (stroke.points.length > 1) stroke.points.push({ ...last })
    this.ink.commit([...this.ink.strokes, stroke])
    this.#pageTransform(this.#b)
    if (stroke.tool === 'highlighter') this.#marker(this.#b, stroke)
    else this.#segments(this.#b, stroke, stroke.points, live.drawn)
    this.#overlay()
    this.#report()
    this.onChange()
  }

  #drawLive(predicted: Point[]) {
    const live = this.#live!
    if (live.stroke.tool === 'pen') {
      this.#pageTransform(this.#b)
      this.#segments(this.#b, live.stroke, live.stroke.points, live.drawn)
      live.drawn = live.stroke.points.length
    }
    this.#overlay(predicted)
  }

  #eraseAt(at: { x: number; y: number }) {
    this.#erasing!.at = { ...at, p: 0 }
    const r = this.#eraserRadius()
    const left = this.ink.strokes.filter((s) => !hits(s, at.x, at.y, r))
    if (left.length === this.ink.strokes.length) return
    this.ink.strokes = left
    this.redraw()
  }

  #pan(e: PointerEvent, t: { x: number; y: number; startX: number; startY: number; panning: boolean }) {
    const { x, y } = this.#local(e)
    if (!t.panning) {
      if (Math.hypot(x - t.startX, y - t.startY) < PAN_THRESHOLD) return
      t.panning = true
      t.x = x
      t.y = y
      return
    }
    const others = [...this.#touches.entries()].filter(([id]) => id !== e.pointerId).map(([, o]) => o)
    const other = others[0]
    if (other) {
      // Le point sous les deux doigts reste sous les deux doigts.
      const oldMid = { x: (t.x + other.x) / 2, y: (t.y + other.y) / 2 }
      const mid = { x: (x + other.x) / 2, y: (y + other.y) / 2 }
      const was = Math.hypot(t.x - other.x, t.y - other.y)
      const ratio = was > 0 ? Math.hypot(x - other.x, y - other.y) / was : 1
      this.#zoom(oldMid, mid, ratio)
    } else {
      this.#view.x += x - t.x
      this.#view.y += y - t.y
    }
    t.x = x
    t.y = y
    this.#clamp()
    this.redraw()
  }

  #zoom(from: { x: number; y: number }, to: { x: number; y: number }, ratio: number) {
    const page = this.#toPage(from.x, from.y)
    const min = Math.min((this.#w - 32) / PAGE_WIDTH, 1) * 0.6
    this.#view.k = Math.min(6, Math.max(min, this.#view.k * ratio))
    this.#view.x = to.x - page.x * this.#view.k
    this.#view.y = to.y - page.y * this.#view.k
  }

  #wheel(e: WheelEvent) {
    e.preventDefault()
    if (this.#live || this.#erasing) return
    const at = this.#local(e)
    if (e.ctrlKey || e.metaKey) this.#zoom(at, at, Math.exp(-e.deltaY * 0.01))
    else {
      this.#view.x -= e.deltaX
      this.#view.y -= e.deltaY
    }
    this.#clamp()
    this.redraw()
  }

  #capture(e: PointerEvent) {
    try {
      this.#over.setPointerCapture(e.pointerId)
    } catch { /* pointeur déjà relâché */ }
  }

  #pressure(e: PointerEvent): number {
    if (e.pointerType !== 'pen') return 0.5
    if (e.pressure > 0 && e.pressure !== 0.5) this.#caps.pressure = true
    return e.pressure || 0.5
  }
  #coalesced(e: PointerEvent): PointerEvent[] {
    const list = e.getCoalescedEvents?.() ?? []
    if (list.length > 1) this.#caps.coalesced = true
    return list.length > 0 ? list : [e]
  }
  #predicted(e: PointerEvent, p: number): Point[] {
    const list = e.getPredictedEvents?.() ?? []
    if (list.length > 0) this.#caps.predicted = true
    return list.map((ev) => {
      const { x, y } = this.#local(ev)
      return { ...this.#toPage(x, y), p }
    })
  }

  /* Mesures */

  #measure(e: PointerEvent, points: number) {
    const now = performance.now()
    const delay = now - e.timeStamp
    // Certains navigateurs datent les événements autrement : on ignore les valeurs absurdes.
    if (delay >= 0 && delay < 1000) this.#delays.push(delay)
    if (this.#delays.length > 600) this.#delays.splice(0, 200)
    for (let i = 0; i < points; i++) this.#rate.push(now)
    while (this.#rate.length > 0 && now - this.#rate[0]! > 1000) this.#rate.shift()
  }

  #report() {
    const sorted = [...this.#delays].sort((a, b) => a - b)
    const at = (q: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0
    const span = this.#rate.length > 1 ? (this.#rate.at(-1)! - this.#rate[0]!) / 1000 : 0
    this.onStats({
      delayMedian: at(0.5),
      delayWorst: at(0.95),
      pointsPerSecond: span > 0.1 ? this.#rate.length / span : 0,
      palmsIgnored: this.#palms,
      pointer: this.#pointer,
      ...this.#caps,
    })
  }
}
