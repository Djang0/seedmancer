import type { FileRef } from '@seedmancer/core'

/** Fichiers des notes : demandés au serveur une fois, puis gardés sur l'appareil pour la lecture hors ligne. */

const CACHE = 'seedmancer-fichiers'
let token: () => string | null = () => null
const urls = new Map<string, Promise<string>>()

export function useToken(read: () => string | null) {
  token = read
}

export async function readFile(hash: string): Promise<ArrayBuffer> {
  const path = `/api/files/${hash}`
  const cache = await caches.open(CACHE).catch(() => null)
  const kept = await cache?.match(path)
  if (kept) return kept.arrayBuffer()
  const response = await fetch(path, { headers: { authorization: `Bearer ${token()}` } })
  if (!response.ok) throw new Error(`Fichier indisponible (${response.status})`)
  await cache?.put(path, response.clone()).catch(() => {}) // appareil plein : le fichier reste lisible en ligne
  return response.arrayBuffer()
}

/** Fichier gardé sur l'appareil, ou null. Ne demande rien au serveur. */
export async function keptFile(hash: string): Promise<ArrayBuffer | null> {
  if (typeof caches === 'undefined') return null
  const kept = await caches.open(CACHE).then((c) => c.match(`/api/files/${hash}`)).catch(() => undefined)
  return kept ? kept.arrayBuffer() : null
}

/** Envoie un fichier au serveur et le garde sur l'appareil. Demande une connexion. */
async function sendFile(file: File): Promise<FileRef> {
  const bytes = await file.arrayBuffer()
  const response = await fetch('/api/files', { method: 'POST', headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/octet-stream' }, body: bytes })
  if (!response.ok) throw new Error(`Envoi refusé (${response.status})`)
  const { hash, size } = (await response.json()) as { hash: string; size: number }
  const cache = await caches.open(CACHE).catch(() => null)
  await cache?.put(`/api/files/${hash}`, new Response(bytes)).catch(() => {}) // appareil plein : relu en ligne
  return { hash, size, name: file.name.slice(0, 500) || 'Image', mime: file.type, role: 'main' }
}

/** Formats que tous les navigateurs affichent. Un iPad convertit alors lui-même ses photos HEIC. */
export const PICTURES = 'image/png,image/jpeg,image/webp,image/gif'

/** Vérifie qu'une image s'affiche, puis l'envoie. Les erreurs sont écrites pour l'utilisateur. */
export async function sendPicture(file: File): Promise<FileRef> {
  await createImageBitmap(file).then((b) => b.close(), () => { throw new Error("Cette image n'est pas lisible. Essayez un fichier PNG ou JPEG.") })
  return sendFile(file).catch(() => { throw new Error("L'image n'a pas pu être envoyée au serveur. Vérifiez la connexion, puis réessayez.") })
}

/** Une note effacée ou retirée n'a plus à occuper l'appareil. */
export async function keepOnly(hashes: Set<string>) {
  const cache = await caches.open(CACHE).catch(() => null)
  for (const request of (await cache?.keys()) ?? []) {
    const hash = new URL(request.url).pathname.split('/').at(-1)!
    if (!hashes.has(hash)) await cache!.delete(request)
  }
}

/** Types que le navigateur affiche sans exécuter de code. Un SVG ne l'est que dans une balise `img`. */
const SHOWN = /^(image\/(png|jpe?g|gif|webp|avif|bmp)|application\/pdf|audio\/[\w.+-]+|video\/[\w.+-]+|text\/plain)$/

export function imageUrl(hash: string, mime: string): Promise<string> {
  let url = urls.get(hash)
  if (!url) {
    url = readFile(hash).then((bytes) => URL.createObjectURL(new Blob([bytes], { type: mime })))
    url.catch(() => urls.delete(hash))
    urls.set(hash, url)
  }
  return url
}

export async function openFile(file: { hash: string; name: string; mime: string }) {
  const shown = SHOWN.test(file.mime)
  // Ouvert avant l'attente : Safari bloque une fenêtre demandée trop longtemps après le geste.
  const tab = shown ? window.open('', '_blank') : null
  try {
    const url = URL.createObjectURL(new Blob([await readFile(file.hash)], { type: shown ? file.mime : 'application/octet-stream' }))
    if (tab) tab.location.href = url
    else Object.assign(document.createElement('a'), { href: url, download: file.name }).click()
    setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000)
  } catch (err) {
    tab?.close()
    throw err
  }
}

export const sizeOf = (bytes: number) =>
  bytes < 1000 ? `${bytes} octets` : bytes < 1e6 ? `${Math.round(bytes / 1000)} ko` : `${(bytes / 1e6).toLocaleString('fr', { maximumFractionDigits: 1 })} Mo`
