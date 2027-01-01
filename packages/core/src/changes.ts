import { z } from 'zod'

// Sans génération de code à la volée, que la politique de sécurité du navigateur refuse.
z.config({ jitless: true })

/**
 * Le journal des changements est la source de vérité. Une note n'est jamais
 * stockée « telle quelle » : son état se reconstruit en rejouant ses changements.
 */

const id = z.uuid()
const base = { id, docId: id, at: z.iso.datetime(), reason: z.string().max(500).optional() }

export const clientChange = z.discriminatedUnion('kind', [
  z.strictObject({
    ...base,
    kind: z.literal('create'),
    doc: z.strictObject({ type: z.string().min(1).max(40), space: z.string().min(1).max(80) }),
  }),
  /** `update` : mise à jour Yjs encodée en base64. */
  z.strictObject({ ...base, kind: z.literal('edit'), update: z.base64().max(20_000_000) }),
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

/** Position dans le journal. L'identifiant permet de détecter un serveur restauré depuis une sauvegarde. */
export const cursor = z.strictObject({ seq: z.int().min(0), id: id.nullable() })
export type Cursor = z.infer<typeof cursor>
export const START: Cursor = { seq: 0, id: null }

export const syncRequest = z.strictObject({
  deviceId: id,
  cursor,
  changes: z.array(z.unknown()).max(500),
})
export type SyncRequest = { deviceId: string; cursor: Cursor; changes: ClientChange[] }

export type RejectReason = 'invalid' | 'unknown_doc' | 'purged' | 'not_trashed'
export type PushResult = { id: string; status: 'accepted' | 'duplicate' } | { id: string; status: 'rejected'; reason: RejectReason }

export type SyncResponse =
  /** Le serveur ne reconnaît pas le curseur : l'appareil repart de zéro et renvoie tout. */
  | { reset: true }
  | { reset: false; results: PushResult[]; changes: Change[]; cursor: Cursor; more: boolean }
