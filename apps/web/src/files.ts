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
