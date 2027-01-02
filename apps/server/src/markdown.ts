import type { Node as DocNode } from '@tiptap/pm/model'
import { DOMParser as ProseMirrorParser } from '@tiptap/pm/model'
import { calloutKind } from '@seedmancer/editor'
import type { FileRef } from '@seedmancer/core'
import { parseHTML } from 'linkedom'
import { Marked } from 'marked'
import { schema } from './trilium/convert.ts'

const marked = new Marked({ gfm: true })
const SAFE_URL = /^(https?:|mailto:|tel:|#\/[nf]\/)/i

/**
 * Blocs d'une note à partir du Markdown écrit par une IA.
 * Seul ce que le schéma connaît est gardé : ni script, ni style, ni adresse dangereuse.
 * Une image n'est reprise que si elle fait déjà partie des fichiers de la note.
 */
export function parseMarkdown(markdown: string, files: FileRef[] = []): DocNode[] {
  const { document } = parseHTML('<!doctype html><html><body></body></html>')
  const root = document.createElement('div')
  root.innerHTML = marked.parse(markdown, { async: false })

  for (const el of root.querySelectorAll('script, style, template, iframe')) el.remove()
  // Le saut de ligne final d'un bloc de code appartient au HTML, pas au code.
  for (const code of root.querySelectorAll('pre > code')) code.textContent = (code.textContent ?? '').replace(/\n$/, '')
  for (const a of root.querySelectorAll('a')) if (!SAFE_URL.test(a.getAttribute('href') ?? '')) a.replaceWith(...a.childNodes)
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? ''
    const alt = img.getAttribute('alt') ?? ''
    const file = files.find((f) => src === `fichier:${f.hash}`)
    if (file) {
      img.setAttribute('data-file', file.hash)
      img.setAttribute('data-mime', file.mime)
    } else if (/^https?:/i.test(src)) {
      const a = document.createElement('a')
      a.setAttribute('href', src)
      a.textContent = `Image en ligne : ${alt || src}`
      img.replaceWith(a)
    } else img.replaceWith(`[Image manquante${alt ? ` : ${alt}` : ''}]`)
  }
  for (const box of root.querySelectorAll('li input[type="checkbox"]')) {
    const li = box.closest('li')!
    li.setAttribute('data-type', 'taskItem')
    li.setAttribute('data-checked', String(box.hasAttribute('checked')))
    li.parentElement!.setAttribute('data-type', 'taskList')
    box.remove()
  }
  // Une liste qui mélange cases et puces devient entièrement une liste de tâches.
  for (const li of root.querySelectorAll('ul[data-type="taskList"] > li:not([data-type])')) li.setAttribute('data-type', 'taskItem')
  // Encadrés écrits comme sur GitHub : « > [!TIP] ».
  for (const q of root.querySelectorAll('blockquote')) {
    const first = q.querySelector('p')
    const kind = first?.innerHTML.match(/^\s*\[!(\w+)\]\s*(?:<br\s*\/?>)?\s*/)
    if (!first || !kind) continue
    first.innerHTML = first.innerHTML.slice(kind[0].length)
    if (!first.textContent?.trim() && q.children.length > 1) first.remove()
    const aside = document.createElement('aside')
    aside.setAttribute('data-callout', calloutKind(kind[1]!.toLowerCase()))
    aside.append(...q.childNodes)
    q.replaceWith(aside)
  }

  const doc = ProseMirrorParser.fromSchema(schema()).parse(root as unknown as HTMLElement)
  doc.check()
  return doc.content.content.slice()
}
