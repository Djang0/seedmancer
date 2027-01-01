import { Node, getSchema, mergeAttributes, type Extensions } from '@tiptap/core'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { Subscript } from '@tiptap/extension-subscript'
import { Superscript } from '@tiptap/extension-superscript'
import { BackgroundColor, Color, TextStyle } from '@tiptap/extension-text-style'
import StarterKit from '@tiptap/starter-kit'

/**
 * Ce qu'une note peut contenir, partagé par l'éditeur et par l'import.
 *
 * Ne jamais retirer un type de bloc : Yjs effacerait de la note, pour tous les appareils,
 * les blocs que l'éditeur ne connaît pas. Pour la même raison, tout ajout ici oblige à
 * augmenter SCHEMA dans packages/core/src/changes.ts : les apps plus anciennes sont alors
 * refusées par le serveur au lieu d'abîmer les notes.
 */

/** Image enregistrée avec les fichiers de la note. `file` est l'empreinte du fichier. */
export const FileImage = Node.create({
  name: 'image',
  group: 'block',
  draggable: true,
  addAttributes() {
    const data = (name: string) => ({
      default: null as string | null,
      parseHTML: (el: HTMLElement) => el.getAttribute(`data-${name}`),
      renderHTML: (attrs: Record<string, unknown>) => (attrs[name] ? { [`data-${name}`]: attrs[name] } : {}),
    })
    return { file: data('file'), mime: data('mime'), width: data('width'), alt: { default: '' } }
  },
  parseHTML: () => [{ tag: 'img[data-file]' }],
  renderHTML: ({ HTMLAttributes }) => ['img', mergeAttributes(HTMLAttributes)],
})

export const contentExtensions = (image: Node = FileImage): Extensions => [
  // `undoRedo` est assuré par Yjs. `trailingNode` écrirait dans une note rien qu'en l'ouvrant.
  StarterKit.configure({ undoRedo: false, trailingNode: false, link: { openOnClick: false, autolink: true, protocols: ['mailto', 'tel'] } }),
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit.configure({ table: { resizable: false } }),
  Subscript,
  Superscript,
  TextStyle,
  Color,
  BackgroundColor,
  image,
]

export const contentSchema = () => getSchema(contentExtensions())
