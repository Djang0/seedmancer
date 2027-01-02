import { DOMParser as ProseMirrorParser, type Node as DocNode, type Schema } from '@tiptap/pm/model'
import { calloutKind, contentSchema } from '@seedmancer/editor'
import { parseHTML } from 'linkedom'

/** Conversion du HTML d'une note Trilium vers le contenu d'une note Seedmancer. */

export type Target = {
  /** Lien vers une note Trilium : adresse dans Seedmancer et titre, ou null si elle n'est pas reprise. */
  note(noteId: string): { href: string; title: string } | null
  /** Image citée par l'adresse `api/images/…` ou `api/attachments/…`. */
  file(id: string): { hash: string; name: string; mime: string } | null
}
export type Converted = { doc: DocNode; simplified: string[]; missing: string[]; lostText: string[] }

let cached: Schema | undefined
export const schema = () => (cached ??= contentSchema())

const squash = (s: string) => s.replace(/[\s\u200b\ufeff]+/g, '')
/** Éléments dont la mise en forme est reprise, ou sans effet visible. */
const KNOWN = new Set('a b blockquote br code col colgroup div em figcaption figure h1 h2 h3 h4 h5 h6 hr i img input label li ol p pre s span strong sub sup table tbody td tfoot th thead tr u ul del strike'.split(' '))
const MARKERS: Record<string, string> = { yellow: '#fdfd77', green: '#62f962', pink: '#fc7899', blue: '#72ccfd' }
const SAFE_URL = /^(https?:|mailto:|tel:)/i

export function convert(html: string, target: Target): Converted {
  const { document } = parseHTML('<!doctype html><html><body></body></html>')
  const root = document.createElement('div')
  root.innerHTML = html
  const simplified: string[] = []
  const missing: string[] = []

  for (const el of root.querySelectorAll('script, style, template')) el.remove()
  const sourceText = texts(root)

  const link = (href: string, text: string) => {
    const a = document.createElement('a')
    a.setAttribute('href', href)
    a.textContent = text
    return a
  }
  const paragraph = (...children: (Node | string)[]) => {
    const p = document.createElement('p')
    p.append(...children)
    return p
  }

  for (const el of [...root.querySelectorAll('*')] as HTMLElement[]) {
    if (!root.contains(el)) continue
    const tag = el.localName
    const classes = (el.getAttribute('class') ?? '').split(/\s+/)
    const signature = () => tag + (classes[0] ? `.${classes[0]}` : '')

    if (classes.includes('include-note')) {
      const id = el.getAttribute('data-note-id') ?? ''
      const note = target.note(id)
      const caption = el.querySelector('figcaption')
      if (!note) missing.push(`Note incluse introuvable (${id})`)
      el.replaceWith(paragraph('Note incluse : ', note ? link(note.href, note.title) : id), ...(caption ? [paragraph(...caption.childNodes)] : []))
      simplified.push('note incluse, devenue un lien')
      continue
    }
    if (tag === 'a') {
      const href = el.getAttribute('href') ?? ''
      const attachment = href.match(/attachmentId=([\w-]+)/)?.[1]
      const noteId = href.match(/^#(?:root|_hidden)\b[^?]*?([\w]+)(?:-[\w]+)?(?:\?|$)/)?.[1]
      const file = attachment ? target.file(attachment) : null
      const note = !file && noteId ? target.note(noteId) : null
      if (file) el.setAttribute('href', `#/f/${file.hash}`)
      else if (note) el.setAttribute('href', note.href)
      else if (!SAFE_URL.test(href)) {
        if (/^#(root|_hidden)/.test(href)) missing.push(`Lien vers une note absente : « ${el.textContent?.trim() || href} »`)
        else if (href && !href.startsWith('#')) simplified.push('lien non web, gardé en texte')
        el.replaceWith(...el.childNodes)
      }
      continue
    }
    if (tag === 'img') {
      const src = el.getAttribute('src') ?? ''
      const id = src.match(/api\/(?:images|attachments)\/([\w-]+)/)?.[1]
      const file = id ? target.file(id) : null
      if (file) {
        el.setAttribute('data-file', file.hash)
        el.setAttribute('data-mime', file.mime)
        const width = (el.getAttribute('style') || el.closest('figure')?.getAttribute('style') || '').match(/(?:^|;)\s*width:\s*([\d.]+(?:px|%))/)?.[1]
        if (width) el.setAttribute('data-width', width)
        if (!el.getAttribute('alt')) el.setAttribute('alt', file.name)
      } else if (/^https?:/i.test(src)) {
        el.replaceWith(link(src, `Image en ligne : ${el.getAttribute('alt') || src}`))
        simplified.push('image en ligne, devenue un lien')
      } else {
        missing.push(src.startsWith('data:') ? 'Image intégrée au texte, gardée dans le fichier original' : `Image introuvable : ${src.slice(0, 120)}`)
        el.replaceWith(`[Image manquante${el.getAttribute('alt') ? ` : ${el.getAttribute('alt')}` : ''}]`)
      }
      continue
    }
    if (tag === 'ul' && classes.includes('todo-list')) {
      el.setAttribute('data-type', 'taskList')
      for (const li of [...el.children]) {
        const box = li.querySelector('input[type="checkbox"]')
        li.setAttribute('data-type', 'taskItem')
        li.setAttribute('data-checked', String(box?.hasAttribute('checked') ?? false))
        const label = [...li.children].find((c) => c.localName === 'label')
        if (label) {
          for (const input of label.querySelectorAll('input')) input.remove()
          const p = paragraph(...label.childNodes)
          const rest = [...li.childNodes].filter((n) => n !== label)
          // CKEditor place parfois la suite du texte à côté du label.
          while (rest[0] && (rest[0].nodeType === 3 || ['span', 'strong', 'em', 'i', 'b', 'a', 'code', 'u', 's'].includes((rest[0] as Element).localName))) p.append(rest.shift()!)
          li.replaceChildren(p, ...rest)
        }
      }
      continue
    }
    if (tag === 'span' && classes.includes('math-tex')) {
      const code = document.createElement('code')
      code.textContent = el.textContent
      el.replaceWith(code)
      simplified.push('formule, gardée en LaTeX')
      continue
    }
    // Aperçus de liens, vidéos et cadres : leur contenu est dans les attributs, pas dans le texte.
    const urls = ['data-url', 'data-href', 'data-oembed-url', 'url', 'src'].map((a) => el.getAttribute(a) ?? '').filter((u) => /^https?:/i.test(u))
    if (urls[0] && !el.querySelector('a[href]')) {
      const title = el.getAttribute('data-title') || el.textContent?.trim() || urls[0]
      const about = el.getAttribute('data-description')
      const extra = el.textContent?.trim() && el.textContent.trim() !== title ? [` ${el.textContent.trim()}`] : []
      const inline = tag === 'span' || el.closest('p, li, td, th') !== null
      const parts = [link(urls[0], title), ...extra, ...(about ? [` : ${about}`] : [])]
      if (inline) el.replaceWith(...parts)
      else el.replaceWith(paragraph(...parts))
      simplified.push(`${signature()}, devenu un lien`)
      continue
    }
    if (tag === 'mark') {
      const span = document.createElement('span')
      const color = Object.keys(MARKERS).find((c) => classes.some((k) => k.includes(c))) ?? 'yellow'
      span.setAttribute('style', `background-color: ${MARKERS[color]}`)
      span.append(...el.childNodes)
      el.replaceWith(span)
      continue
    }
    if (tag === 'aside' && classes.includes('admonition')) {
      const kind = classes.find((c) => c !== 'admonition') ?? 'note'
      el.setAttribute('data-callout', calloutKind(kind))
      if (calloutKind(kind) !== kind) simplified.push(`encadré « ${kind} », devenu « note »`)
      continue
    }
    if (tag === 'figcaption' || tag === 'caption') {
      const p = paragraph(...el.childNodes)
      const figure = el.closest('figure') ?? el.closest('table')
      if (figure) {
        el.remove()
        figure.after(p)
      }
      continue
    }
    if (!KNOWN.has(tag)) simplified.push(signature())
    else if ([...el.attributes].some((a) => a.name.startsWith('data-')) && !el.textContent?.trim() && !el.querySelector('img') && !['td', 'th', 'li', 'br', 'col'].includes(tag)) {
      missing.push(`Élément « ${signature()} » sans texte, gardé dans le fichier original`)
    }
  }

  const doc = ProseMirrorParser.fromSchema(schema()).parse(root as unknown as HTMLElement)
  doc.check()

  // Chaque morceau de texte de la source doit se retrouver dans la note.
  const result = squash(doc.textBetween(0, doc.content.size, ''))
  const lostText = sourceText.filter((t) => !result.includes(squash(t))).map((t) => t.trim().slice(0, 120))
  return { doc, simplified, missing, lostText }
}

function texts(node: Node): string[] {
  if (node.nodeType === 3) return squash(node.textContent ?? '') ? [node.textContent!] : []
  return [...node.childNodes].flatMap(texts)
}

/** Note faite d'un seul bloc de code ou de quelques paragraphes simples. */
export function codeDoc(text: string, language: string | null): DocNode {
  const s = schema()
  return s.node('doc', null, [s.node('codeBlock', { language }, text ? [s.text(text)] : [])])
}
export const emptyDoc = () => schema().node('doc', null, [schema().node('paragraph')])
