import * as Y from 'yjs'
import { BODY } from './replay.ts'

/**
 * Une note vue comme une suite de blocs, pour les citations, les IA et les comparaisons.
 *
 * L'identifiant d'un bloc est celui que Yjs lui a donné à sa création : il est le même sur
 * tous les appareils et ne change pas quand on modifie le texte du bloc.
 */
export type Block = { id: string; type: string; level?: number; text: string }

type Parent = Y.XmlFragment | Y.XmlElement
type Child = Y.XmlElement | Y.XmlText
const childrenOf = (node: Parent) => node.toArray().filter((c): c is Child => c instanceof Y.XmlElement || c instanceof Y.XmlText)

export function blockId(node: Child): string {
  const { client, clock } = node._item!.id
  return `${client.toString(36)}-${clock.toString(36)}`
}

export function blocksOf(doc: Y.Doc): Block[] {
  return childrenOf(doc.getXmlFragment(BODY)).map((node) => {
    const type = node instanceof Y.XmlElement ? node.nodeName : 'text'
    return { id: blockId(node), type, ...(type === 'heading' ? { level: levelOf(node as Y.XmlElement) } : {}), text: render(node) }
  })
}

const attr = (node: Y.XmlElement, name: string) => (node.getAttributes() as Record<string, unknown>)[name]
const levelOf = (node: Y.XmlElement) => Math.min(6, Math.max(1, Number(attr(node, 'level')) || 1))
const indent = (text: string, first: string, rest = ' '.repeat(first.length)) => text.split('\n').map((line, i) => (i === 0 ? first : line ? rest : '') + line).join('\n')
const quote = (text: string) => text.split('\n').map((line) => `> ${line}`.trimEnd()).join('\n')

function inline(node: Child): string {
  if (node instanceof Y.XmlElement) return node.nodeName === 'hardBreak' ? '  \n' : childrenOf(node).map(inline).join('')
  return (node.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]).map(({ insert, attributes }) => {
    if (typeof insert !== 'string') return ''
    // L'éditeur ajoute une empreinte (« link--abc ») aux marques qui peuvent se superposer.
    const marks = new Map(Object.entries(attributes ?? {}).map(([k, v]) => [k.split('--')[0], v]))
    const [, before, text, after] = insert.match(/^(\s*)([\s\S]*?)(\s*)$/)!
    if (!text) return insert
    let out = marks.has('code') ? `\`${text}\`` : text
    if (marks.has('strike')) out = `~~${out}~~`
    if (marks.has('italic')) out = `*${out}*`
    if (marks.has('bold')) out = `**${out}**`
    const href = (marks.get('link') as { href?: unknown } | undefined)?.href
    if (typeof href === 'string') out = `[${out}](${href})`
    return before + out + after
  }).join('')
}

/** Markdown d'un bloc. Les couleurs et les fusions de cellules n'y figurent pas. */
function render(node: Child): string {
  if (node instanceof Y.XmlText) return inline(node)
  const inside = (separator = '\n\n') => childrenOf(node).map(render).join(separator)
  switch (node.nodeName) {
    case 'paragraph':
      return inline(node)
    case 'heading':
      return `${'#'.repeat(levelOf(node))} ${inline(node)}`
    case 'bulletList':
    case 'taskList':
    case 'orderedList': {
      const start = Number(attr(node, 'start')) || 1
      return childrenOf(node).map((item, i) => {
        const text = item instanceof Y.XmlElement ? childrenOf(item).map(render).join('\n') : inline(item)
        if (node.nodeName === 'orderedList') return indent(text, `${start + i}. `)
        const done = node.nodeName === 'taskList' && item instanceof Y.XmlElement && String(attr(item, 'checked')) === 'true'
        return indent(text, node.nodeName === 'taskList' ? `- [${done ? 'x' : ' '}] ` : '- ', '  ')
      }).join('\n')
    }
    case 'blockquote':
      return quote(inside())
    case 'callout':
      return quote(`[!${String(attr(node, 'kind') ?? 'note').toUpperCase()}]\n${inside()}`)
    case 'codeBlock': {
      const code = childrenOf(node).map((c) => (c instanceof Y.XmlText ? c.toDelta().map((d: { insert?: unknown }) => (typeof d.insert === 'string' ? d.insert : '')).join('') : '')).join('')
      const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`{3,}/g)].map((m) => m[0].length + 1)))
      return `${fence}${String(attr(node, 'language') ?? '')}\n${code}\n${fence}`
    }
    case 'horizontalRule':
      return '---'
    case 'image':
      return `![${String(attr(node, 'alt') ?? '')}](fichier:${String(attr(node, 'file') ?? '')})`
    case 'table': {
      const rows = childrenOf(node).map((row) => (row instanceof Y.XmlElement ? childrenOf(row).map((cell) => (cell instanceof Y.XmlElement ? childrenOf(cell).map(render).join(' ') : inline(cell)).replace(/\s*\n\s*/g, ' ').replaceAll('|', '\\|')) : []))
      const line = (cells: string[]) => `| ${cells.join(' | ')} |`
      return rows.flatMap((r, i) => (i === 0 ? [line(r), line(r.map(() => '---'))] : [line(r)])).join('\n')
    }
    default:
      return inside()
  }
}

export type DiffLine = { kind: 'same' | 'removed' | 'added'; text: string }

/** Comparaison bloc par bloc. */
export function compareBlocks(before: string[], after: string[]): DiffLine[] {
  // Les débuts et fins identiques sont écartés d'abord : le calcul qui suit grandit avec le carré du reste.
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++
  const a = before.slice(start, before.length - end)
  const b = after.slice(start, after.length - end)
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!)
  const middle: DiffLine[] = []
  for (let i = 0, j = 0; i < a.length || j < b.length; ) {
    if (i < a.length && j < b.length && a[i] === b[j]) { middle.push({ kind: 'same', text: a[i++]! }); j++ }
    else if (i < a.length && (j === b.length || common[i + 1]![j]! >= common[i]![j + 1]!)) middle.push({ kind: 'removed', text: a[i++]! })
    else middle.push({ kind: 'added', text: b[j++]! })
  }
  const same = (text: string): DiffLine => ({ kind: 'same', text })
  return [...before.slice(0, start).map(same), ...middle, ...before.slice(before.length - end).map(same)]
}
