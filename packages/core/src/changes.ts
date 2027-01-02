import { z } from 'zod'

// Sans génération de code à la volée, que la politique de sécurité du navigateur refuse.
z.config({ jitless: true })

/**
 * Le journal des changements est la source de vérité. Une note n'est jamais
 * stockée « telle quelle » : son état se reconstruit en rejouant ses changements.
 */

/**
 * Version du contenu des notes. Le serveur refuse les apps d'une autre version :
 * un éditeur plus ancien effacerait les blocs qu'il ne connaît pas.
 */
export const SCHEMA = 5

const id = z.uuid()
const hash = z.string().regex(/^[0-9a-f]{64}$/)

export const fileRef = z.strictObject({
  hash,
  name: z.string().max(500),
  mime: z.string().max(200),
  size: z.int().min(0),
  /** `main` : la note est ce fichier. `original` : source d'une note importée. */
  role: z.enum(['main', 'image', 'attachment', 'original', 'preview', 'version']),
})
export type FileRef = z.infer<typeof fileRef>

export const spaceName = z.string().trim().min(1).max(80)

/** Informations d'une note hors de son texte. Chaque champ est remplacé en entier par le dernier changement reçu. */
export const docMeta = z.strictObject({
  /** Emplacements. Une note peut en avoir plusieurs, ou aucun si elle est à la racine. */
  parents: z.array(z.strictObject({ doc: id, position: z.number(), prefix: z.string().max(500).optional() })).max(200),
  /** Place à la racine, quand elle y figure. */
  root: z.strictObject({ position: z.number() }),
  labels: z.array(z.strictObject({ name: z.string().max(500), value: z.string().max(100_000) })).max(5000),
  relations: z.array(z.strictObject({ name: z.string().max(500), to: id })).max(20_000),
  files: z.array(fileRef).max(5000),
  origin: z.strictObject({ app: z.string().max(40), id: z.string().max(200), type: z.string().max(100), mime: z.string().max(200), fingerprint: hash }),
  /** La note est une carte : cette image, citée aussi dans `files`, porte les marqueurs. */
  map: z.strictObject({ file: hash }),
  notice: z.enum(['canvas', 'search', 'script', 'unsupported']),
  /** Espace actuel, s'il a changé depuis la création. Une IA ne voit que l'espace de sa clé. */
  space: spaceName,
  /** « Locale uniquement » : invisible pour toute IA externe, MCP compris. */
  localOnly: z.boolean(),
  /** Écrite par une IA et pas encore relue par l'utilisateur. */
  unreviewed: z.boolean(),
}).partial()
export type DocMeta = z.infer<typeof docMeta>

const base = { id, docId: id, at: z.iso.datetime(), reason: z.string().max(500).optional() }

export const clientChange = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('create'),
    doc: z.strictObject({ type: z.string().min(1).max(40), space: spaceName }),
  }),
  /** `update` : mise à jour Yjs encodée en base64. `proposal` : la proposition d'IA que l'utilisateur accepte ainsi. */
  z.strictObject({ ...base, kind: z.literal('edit'), update: z.base64().max(20_000_000), proposal: id.optional() }),
  /** Modification proposée par une IA, sans effet tant qu'un `edit` ne la reprend pas en citant son identifiant. */
  z.strictObject({ ...base, kind: z.literal('propose'), update: z.base64().max(20_000_000) }),
  /** Proposition refusée par l'utilisateur. */
  z.strictObject({ ...base, kind: z.literal('dismiss'), proposal: id }),
  z.strictObject({ ...base, kind: z.literal('meta'), set: docMeta }),
  z.strictObject({ ...base, kind: z.literal('trash') }),
  z.strictObject({ ...base, kind: z.literal('restore') }),
  /** Effacement définitif. Accepté seulement pour une note déjà dans la corbeille. */
  z.strictObject({ ...base, kind: z.literal('purge') }),
])
export type ClientChange = z.infer<typeof clientChange>

/**
 * L'auteur est toujours déduit du jeton par le serveur, jamais lu dans un changement :
 * le schéma strict ci-dessus refuse d'ailleurs un champ `author`.
 */
export type Author =
  | { kind: 'user'; name: string }
  | { kind: 'ai'; name: string; project?: string; session?: string }
  | { kind: 'import'; name: string }

export type Change = ClientChange & { seq: number; author: Author; deviceId: string; receivedAt: string }

/** Espace d'une note : celui de sa création, sauf si elle a été déplacée. */
export const spaceOf = (created: { space: string }, meta: DocMeta) => meta.space ?? created.space

/** Propositions d'IA auxquelles l'utilisateur n'a pas encore répondu. */
export function openProposals<T extends ClientChange>(changes: T[]): (T & { kind: 'propose' })[] {
  const answered = new Set(changes.flatMap((c) => ((c.kind === 'edit' || c.kind === 'dismiss') && c.proposal ? [c.proposal] : [])))
  return changes.filter((c): c is T & { kind: 'propose' } => c.kind === 'propose' && !answered.has(c.id))
}

/** Clé d'accès d'une IA, sans le secret. */
export type Access = { id: string; project: string; createdAt: string }

/** Position dans le journal. L'identifiant permet de détecter un serveur restauré depuis une sauvegarde. */
export const cursor = z.strictObject({ seq: z.int().min(0), id: id.nullable() })
export type Cursor = z.infer<typeof cursor>
export const START: Cursor = { seq: 0, id: null }

export const syncRequest = z.strictObject({
  schema: z.literal(SCHEMA),
  deviceId: id,
  /** Génération du journal connue de l'appareil. `null` : il n'a encore jamais échangé. */
  generation: z.string().max(60).nullable(),
  cursor,
  changes: z.array(z.unknown()).max(500),
})
export type SyncRequest = { schema: typeof SCHEMA; deviceId: string; generation: string | null; cursor: Cursor; changes: ClientChange[] }

export type RejectReason = 'invalid' | 'unknown_doc' | 'purged' | 'not_trashed' | 'forbidden'
export type PushResult = { id: string; status: 'accepted' | 'duplicate' } | { id: string; status: 'rejected'; reason: RejectReason }

export type SyncResponse =
  /** Le serveur ne reconnaît pas le curseur : l'appareil repart de zéro et renvoie tout. */
  | { reset: true }
  /** L'utilisateur a vidé Seedmancer : l'appareil efface sa copie au lieu de la renvoyer. */
  | { wiped: true; generation: string }
  | { reset: false; generation: string; results: PushResult[]; changes: Change[]; cursor: Cursor; more: boolean }

/* Import */

export type ImportIssue = { title: string; docId?: string; kind: 'protected' | 'text' | 'missing' | 'readonly' | 'conflict' | 'purged' | 'failed'; detail: string }
export type ImportReport = {
  backup: { name: string; modified: string; bytes: number }
  dryRun: boolean
  notes: { found: number; created: number; updated: number; unchanged: number; skipped: number }
  byType: Record<string, number>
  versions: { found: number; kept: number; identical: number; skipped: number }
  files: { found: number; kept: number; skipped: number; bytes: number }
  links: { labels: number; relations: number; brokenRelations: number; clones: number }
  /** Éléments HTML sans équivalent, dont seul le texte est repris. */
  simplified: { element: string; count: number }[]
  issues: ImportIssue[]
}
export type ImportState = {
  backups: { name: string; modified: string; bytes: number }[]
  /** Faux quand le serveur n'a pas de dossier de sauvegardes Trilium. */
  configured: boolean
  running: { dryRun: boolean; done: number; total: number } | null
  report: ImportReport | null
  error: string | null
}
