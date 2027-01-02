import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect, test, type BrowserContext, type Page } from '@playwright/test'

const TOKEN = 'cle-de-test-sans-valeur-0123456789abcdef'
const BASE = 'http://localhost:8799'

async function signIn(page: Page) {
  await page.goto(BASE)
  await page.getByLabel("Clé d'accès").fill(TOKEN)
  await page.getByRole('button', { name: 'Ouvrir mes notes' }).click()
  await expect(page.getByRole('button', { name: 'Nouvelle note' })).toBeVisible()
  // L'app doit être disponible hors ligne avant de couper le réseau.
  await page.evaluate(() => navigator.serviceWorker.ready)
}
const body = (page: Page) => page.getByLabel('Texte de la note')
const synced = (page: Page) => expect(page.getByRole('status')).toHaveText('Synchronisé', { timeout: 15_000 })
const open = (page: Page, title: string) => page.getByRole('link', { name: new RegExp(title) }).click()

async function browser(profile: string): Promise<{ context: BrowserContext; page: Page }> {
  const context = await chromium.launchPersistentContext(profile, { ...test.info().project.use.launchOptions })
  return { context, page: context.pages()[0] ?? (await context.newPage()) }
}

test("critère de l'étape 1 : deux appareils hors ligne, arrêt brutal, aucune perte", async () => {
  const title = `Carnet ${crypto.randomUUID().slice(0, 8)}`
  const profiles = [0, 1].map(() => mkdtempSync(join(tmpdir(), 'seedmancer-profil-')))
  const a = await browser(profiles[0]!)
  let b = await browser(profiles[1]!)
  await signIn(a.page)
  await a.page.getByRole('button', { name: 'Nouvelle note' }).click()
  await a.page.getByLabel('Titre', { exact: true }).fill(title)
  await body(a.page).pressSequentially('Commun.')
  await synced(a.page)
  await signIn(b.page)
  await open(b.page, title)
  await expect(body(b.page)).toContainText('Commun.')

  await a.context.setOffline(true)
  await b.context.setOffline(true)
  await body(a.page).press('End')
  await body(a.page).pressSequentially(' Écrit sur A.')
  await body(b.page).press('Home')
  await body(b.page).pressSequentially('Écrit sur B. ')
  // Une écriture sur l'appareil dure quelques millisecondes : on coupe juste après.
  await b.page.waitForTimeout(100)

  // Arrêt brutal du processus : ni fermeture propre, ni événement de sortie.
  const cdp = await b.context.browser()?.newBrowserCDPSession().catch(() => null)
  const killed = b.context.waitForEvent('close')
  if (cdp) void cdp.send('Browser.crash' as 'Browser.close').catch(() => {})
  else void (await b.context.newCDPSession(b.page)).send('Browser.crash' as 'Browser.close').catch(() => {})
  await killed

  b = await browser(profiles[1]!)
  await b.context.setOffline(true)
  await b.page.goto(BASE) // servi par le service worker
  await open(b.page, title)
  await expect(body(b.page)).toHaveText('Écrit sur B. Commun.')

  await a.context.setOffline(false)
  await b.context.setOffline(false)
  const merged = 'Écrit sur B. Commun. Écrit sur A.'
  await expect(body(a.page)).toHaveText(merged, { timeout: 20_000 })
  await expect(body(b.page)).toHaveText(merged, { timeout: 20_000 })
  await synced(a.page)
  await synced(b.page)
  await a.context.close()
  await b.context.close()
})

test("revenir à une ancienne version garde la mise en forme et l'historique", async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Nouvelle note' }).click()
  await page.getByLabel('Titre', { exact: true }).fill('Recette')
  await body(page).click()
  await page.getByRole('button', { name: 'Gras' }).click()
  await body(page).pressSequentially('Important')
  await synced(page)
  await page.getByRole('button', { name: 'Historique' }).click()
  const versions = page.getByRole('complementary', { name: 'Historique' }).getByRole('listitem')
  await expect(versions).toHaveCount(1)

  // Les versions rapprochées sont réunies : on avance l'horloge de la page pour en créer une seconde.
  await page.evaluate(() => { const real = Date; const shift = 3_600_000; globalThis.Date = class extends real { constructor(...a: []) { if (a.length) super(...a); else super(real.now() + shift) } static override now() { return real.now() + shift } } as DateConstructor })
  await page.getByLabel('Titre', { exact: true }).fill('Abîmé')
  await body(page).press('ControlOrMeta+a')
  await body(page).press('Delete')
  await synced(page)
  await expect(versions).toHaveCount(2)
  await versions.nth(1).getByRole('button').click()
  await expect(page.locator('.sheet strong')).toHaveText('Important')
  await page.getByRole('button', { name: 'Revenir à cette version' }).click()
  await expect(body(page).locator('strong')).toHaveText('Important')
  await expect(page.getByLabel('Titre', { exact: true })).toHaveValue('Recette')
  await synced(page)
  await expect(versions).toHaveCount(3)
  await expect(versions.first()).toContainText('Retour à la version du')
  await page.reload()
  await expect(body(page).locator('strong')).toHaveText('Important')
})

test('encadré : créer, changer de genre, retirer', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Nouvelle note' }).click()
  await page.getByLabel('Titre', { exact: true }).fill('Encadrés')
  await body(page).click()
  await body(page).pressSequentially('À retenir')
  await page.getByRole('button', { name: 'Encadré' }).click()
  await page.getByLabel("Genre de l'encadré").selectOption('tip')
  await expect(body(page).locator('aside[data-callout="tip"]')).toHaveText('À retenir')
  await synced(page)
  await page.reload()
  await body(page).locator('aside p').click()
  await page.getByRole('button', { name: 'Encadré' }).click()
  await expect(body(page).locator('aside')).toHaveCount(0)
  await expect(body(page)).toHaveText('À retenir')
})

test('corbeille, restauration et effacement définitif', async ({ page }) => {
  await signIn(page)
  await page.getByRole('button', { name: 'Nouvelle note' }).click()
  await page.getByLabel('Titre', { exact: true }).fill('À jeter')
  await page.getByRole('button', { name: 'Mettre à la corbeille' }).click()
  await expect(page.getByRole('link', { name: /À jeter/ })).toHaveCount(0)
  await page.getByRole('link', { name: 'Corbeille' }).click()
  await open(page, 'À jeter')
  await page.getByRole('button', { name: 'Effacer définitivement' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Effacer définitivement' }).click()
  await expect(page.getByText('La corbeille est vide.')).toBeVisible()
  await synced(page)
})

test('encre : le stylet écrit, la paume est ignorée, le doigt fait défiler, annuler fonctionne', async ({ page }) => {
  await page.goto(`${BASE}/`)
  await signIn(page)
  await page.getByRole('link', { name: 'Essai du stylet' }).click()
  const canvas = page.locator('.lab-page canvas').last()
  await expect(canvas).toBeVisible()
  const send = (type: string, pointerType: string, id: number, x: number, y: number, pressure = 0.5) =>
    canvas.evaluate((node, a) => {
      const r = node.getBoundingClientRect()
      node.dispatchEvent(new PointerEvent(a.type, { bubbles: true, cancelable: true, pointerId: a.id, pointerType: a.pointerType, clientX: r.left + a.x, clientY: r.top + a.y, pressure: a.pressure, buttons: a.type === 'pointerup' ? 0 : 1 }))
    }, { type, pointerType, id, x, y, pressure })
  const differs = (x: string, y: string) => page.evaluate(async ([x, y]) => {
    const pixels = await Promise.all([x!, y!].map(async (src) => {
      const img = new Image()
      img.src = src
      await img.decode()
      const c = Object.assign(document.createElement('canvas'), { width: img.width, height: img.height }).getContext('2d')!
      c.drawImage(img, 0, 0)
      return c.getImageData(0, 0, img.width, img.height).data
    }))
    let n = pixels[0]!.length === pixels[1]!.length ? 0 : 1e9
    if (n === 0) for (let i = 0; i < pixels[0]!.length; i += 4) if (Math.abs(pixels[0]![i]! - pixels[1]![i]!) > 8) n++
    return n
  }, [x, y])
  const picture = () => page.locator('.lab-page canvas').first().evaluate((c: HTMLCanvasElement) => new Promise<string>((ok) => requestAnimationFrame(() => requestAnimationFrame(() => ok(c.toDataURL())))))
  const undo = page.getByRole('button', { name: 'Annuler' })

  const empty = await picture()
  await send('pointerdown', 'touch', 50, 300, 300) // la paume se pose juste avant la pointe
  await send('pointerdown', 'pen', 1, 200, 120, 0.2)
  for (let i = 1; i <= 20; i++) {
    await send('pointermove', 'pen', 1, 200 + i * 10, 120 + Math.sin(i / 2) * 30, 0.2 + i / 30)
    await send('pointermove', 'touch', 50, 300, 300 + i * 5)
  }
  const live = await picture()
  await send('pointerup', 'pen', 1, 400, 120, 0)
  await send('pointerup', 'touch', 50, 300, 400)
  await expect(undo).toBeEnabled()
  const written = await picture()
  expect(await differs(live, empty)).toBeGreaterThan(300)

  await page.reload()
  await expect(page.getByRole('button', { name: 'Effacer tout' })).toBeEnabled()
  expect(await differs(await picture(), written)).toBe(0)

  await send('pointerdown', 'touch', 2, 200, 400)
  await send('pointermove', 'touch', 2, 200, 380)
  await send('pointermove', 'touch', 2, 200, 300)
  await send('pointerup', 'touch', 2, 200, 300)
  expect(await differs(await picture(), written)).toBeGreaterThan(300)

  await page.reload()
  await expect(page.getByRole('button', { name: 'Effacer tout' })).toBeEnabled()
  await page.getByRole('button', { name: 'Gomme' }).click()
  await send('pointerdown', 'pen', 3, 200, 120)
  await send('pointerup', 'pen', 3, 200, 120)
  const erased = await picture()
  expect(await differs(erased, empty)).toBe(0)
  await undo.click()
  expect(await differs(await picture(), written)).toBe(0)
})

test("import Trilium : analyse, import, lecture, et ouvrir une note importée n'y change rien", async ({ page }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'Importer' }).click()
  await page.getByRole('button', { name: 'Analyser' }).click()
  await page.getByRole('button', { name: 'Importer 10 notes' }).click()
  await expect(page.getByRole('heading', { name: 'Import terminé' })).toBeVisible()
  await synced(page)

  await page.getByRole('button', { name: 'Déplier Voyages' }).click()
  await page.getByRole('link', { name: 'Semaine dans les Alpes' }).click()
  await expect(body(page).getByRole('cell', { name: 'Annecy' })).toBeVisible()
  await expect(body(page).getByRole('img')).toHaveJSProperty('complete', true)
  await expect(body(page).getByRole('img')).toHaveCSS('border-radius', '8px')
  await expect(body(page).getByRole('img')).toHaveAttribute('style', /60%/)
  expect(await body(page).getByRole('img').evaluate((i: HTMLImageElement) => i.decode().then(() => i.naturalWidth))).toBeGreaterThan(0)
  await expect(body(page).locator('aside[data-callout="warning"]')).toHaveText('Réserver le refuge')
  await expect(page.getByText('saison : été')).toBeVisible()
  await page.getByRole('button', { name: 'Historique' }).click()
  const versions = page.getByRole('complementary', { name: 'Historique' }).getByRole('listitem')
  await expect(versions).toHaveCount(2)
  await versions.nth(1).getByRole('button').click()
  await expect(page.locator('.sheet')).toContainText('Idée : une semaine en montagne')
  await page.getByRole('button', { name: 'Fermer' }).click()

  await body(page).getByRole('link', { name: 'Liste de départ' }).click({ modifiers: ['ControlOrMeta'] })
  await expect(body(page).getByRole('checkbox').first()).toBeChecked()
  await expect(body(page).getByRole('checkbox').nth(1)).not.toBeChecked()
  await page.getByRole('link', { name: 'Croquis du chalet' }).click()
  await expect(page.getByText('en lecture seule pour le moment')).toBeVisible()
  await expect(page.locator('.picture')).toBeVisible()

  // Ouvrir toutes ces notes n'a créé aucun changement : l'import reste « inchangé ».
  await page.waitForTimeout(1500)
  await synced(page)
  await page.getByRole('link', { name: 'Importer' }).click()
  await page.getByRole('button', { name: 'Analyser' }).click()
  await expect(page.getByText('Déjà importées')).toBeVisible()
  const edits = await page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((ok) => { const r = indexedDB.open('seedmancer'); r.onsuccess = () => ok(r.result) })
    const log = await new Promise<{ author: { kind: string }; docId: string }[]>((ok) => { const r = db.transaction('log').objectStore('log').getAll(); r.onsuccess = () => ok(r.result as never) })
    const imported = new Set(log.filter((c) => c.author.kind === 'import').map((c) => c.docId))
    return log.filter((c) => c.author.kind === 'user' && imported.has(c.docId)).length
  })
  expect(edits).toBe(0)
})

test('carte : créer depuis une image, placer, déplacer, annuler, et retrouver ses marqueurs', async ({ page }) => {
  await signIn(page)
  const png = await page.evaluate(() => {
    const c = Object.assign(document.createElement('canvas'), { width: 1200, height: 800 })
    const g = c.getContext('2d')!
    g.fillStyle = '#9cc7e0'
    g.fillRect(0, 0, 1200, 800)
    g.fillStyle = '#b9c98d'
    g.fillRect(300, 150, 600, 450)
    return c.toDataURL('image/png').split(',')[1]!
  })
  await page.getByLabel('Image de la carte').setInputFiles({ name: 'faerun.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await page.getByLabel('Titre', { exact: true }).fill('Carte de test')
  const map = page.getByRole('region', { name: 'Carte' })
  const canvas = map.locator('.map-canvas')
  await expect(canvas.locator('.leaflet-image-layer')).toBeVisible()
  const box = (await canvas.boundingBox())!

  await page.mouse.click(box.x + box.width / 2 - 120, box.y + box.height / 2 + 60, { button: 'right' })
  await page.getByLabel('Nom du marqueur').fill('Eauprofonde')
  await page.getByLabel('Description').fill('Port de la côte')
  await map.getByRole('button', { name: 'Fermer' }).click()
  const pin = canvas.locator('.pin')
  await expect(pin).toHaveAttribute('title', 'Eauprofonde')
  if (process.env.CAPTURES) await page.screenshot({ path: `${process.env.CAPTURES}/carte.png` })

  const before = (await pin.boundingBox())!
  // Le marqueur pointe l'endroit cliqué.
  expect(Math.abs(before.x + 16 - (box.x + box.width / 2 - 120))).toBeLessThan(3)
  expect(Math.abs(before.y + 41 - (box.y + box.height / 2 + 60))).toBeLessThan(3)
  await page.mouse.move(before.x + 16, before.y + 16)
  await page.mouse.down()
  await page.mouse.move(before.x + 116, before.y - 34, { steps: 6 })
  await page.mouse.up()
  const moved = (await pin.boundingBox())!
  expect(Math.round(moved.x - before.x)).toBe(100)
  await synced(page)

  await page.reload()
  await page.context().setOffline(true)
  await page.reload()
  await expect(pin).toHaveAttribute('title', 'Eauprofonde')
  expect(Math.abs((await pin.boundingBox())!.x - moved.x)).toBeLessThan(3)
  await pin.click()
  await expect(page.getByLabel('Description')).toHaveValue('Port de la côte')
  await map.getByRole('button', { name: 'Retirer' }).click()
  await expect(pin).toHaveCount(0)
  await page.getByRole('button', { name: 'Annuler sur la carte' }).click()
  await expect(pin).toHaveAttribute('title', 'Eauprofonde')
  await page.context().setOffline(false)
  await synced(page)
})

test("critère de l'étape 3 : une clé de projet, une idée, une note à relire et une proposition acceptée", async ({ page, request }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'Accès des IA' }).click()
  await page.getByLabel('Espace du projet').fill('we-fly')
  await page.getByRole('button', { name: 'Créer une clé' }).click()
  const command = await page.getByRole('region', { name: 'Nouvelle clé' }).locator('pre').textContent()
  const [, url, key] = command!.match(/^claude mcp add --transport http seedmancer (\S+) --header "Authorization: Bearer (\S+)"$/)!
  const call = async (name: string, args: object) => {
    const r = await request.post(url!, { headers: { authorization: `Bearer ${key}`, accept: 'application/json, text/event-stream' }, data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    expect(r.status()).toBe(200)
    const raw = await r.text()
    return (JSON.parse(raw.match(/^data: (.*)$/m)?.[1] ?? raw) as { result: { content: { text: string }[] } }).result.content[0]!.text
  }

  await call('add_to_inbox', { title: 'Alerte de rafales', markdown: 'Prévenir avant le décollage.' })
  const id = (await call('create_note', { title: 'Choix des tuiles', markdown: '## Fournisseur\n\nMapLibre convient.\n\nLe cache reste à étudier, avec un mot rare : zéphyrin.' })).match(/Identifiant : (\S+)/)![1]!
  await page.getByRole('button', { name: 'À relire (2)' }).click()
  await expect(page.getByRole('link', { name: /Alerte de rafales/ })).toBeVisible()
  await open(page, 'Choix des tuiles')
  await page.getByRole('button', { name: 'Marquer comme relue' }).click()
  await expect(page.getByRole('button', { name: 'À relire (1)' })).toBeVisible()

  const plan = await call('outline', { note_id: id })
  const text = await call('read_blocks', { note_id: id, blocks: [plan.match(/^\[(\S+)\] ## Fournisseur/m)![1]] })
  const block = text.match(/^\[(\S+)\]\nMapLibre/m)![1]
  await call('propose_edit', { note_id: id, why: 'Version précisée', changes: [{ action: 'replace', block, markdown: 'MapLibre 5 convient.' }] })
  await page.getByRole('button', { name: 'Comparer' }).click()
  const diff = page.getByRole('region', { name: 'Comparaison' })
  await expect(diff.locator('del')).toContainText('MapLibre convient.')
  await expect(diff.locator('ins')).toContainText('MapLibre 5 convient.')
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/proposition.png` })
  await page.getByRole('button', { name: 'Accepter' }).click()
  await expect(body(page)).toContainText('MapLibre 5 convient.')
  await synced(page)
  await page.getByRole('button', { name: 'Historique' }).click()
  await expect(page.getByRole('complementary', { name: 'Historique' })).toContainText('Claude (IA), we-fly, accepté par Moi')
  await page.getByRole('button', { name: 'Historique' }).click()

  // Recherche dans tout le texte, même hors ligne.
  await page.context().setOffline(true)
  await page.getByLabel('Chercher dans les notes').fill('ZEPHYRIN')
  await expect(page.getByRole('link', { name: /Choix des tuiles/ })).toBeVisible()
  await page.context().setOffline(false)
  await page.getByLabel('Chercher dans les notes').fill('')

  await page.getByLabel('Locale uniquement, invisible pour Claude').click()
  await expect.poll(() => call('search', { query: 'zéphyrin' })).toBe('Aucune note ne correspond.')
  await expect(page.getByLabel('Locale uniquement, invisible pour Claude')).toBeChecked()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/note.png` })

  await page.getByRole('link', { name: 'Accès des IA' }).click()
  await page.getByRole('button', { name: 'Révoquer' }).click()
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/acces.png` })
  await page.getByRole('button', { name: "Confirmer : couper l'accès" }).click()
  await expect(page.getByText("Aucune IA n'a accès à vos notes.")).toBeVisible()
  expect((await request.post(url!, { headers: { authorization: `Bearer ${key}` }, data: {} })).status()).toBe(401)
})

test("carte d'une note de rendu Trilium : reprise avec ses marqueurs et leurs notes, sans exécuter le script", async ({ page }) => {
  await signIn(page)
  await page.getByRole('link', { name: 'Jeu de rôle' }).click()
  await expect(page.getByText('une carte avec 2 marqueurs')).toBeVisible()
  await page.getByRole('button', { name: 'Reprendre la carte' }).click()
  const pins = page.locator('.map-canvas .pin')
  await expect(pins).toHaveCount(2)
  await expect(page.getByText('jamais exécuté')).toHaveCount(0)
  const image = (await page.locator('.leaflet-image-layer').boundingBox())!
  const bourg = (await page.locator('.pin[title="Bourg"]').boundingBox())!
  // lat se compte depuis le bas : 600 sur 800 est au quart de la hauteur.
  expect(Math.abs(bourg.x + 16 - (image.x + image.width / 4))).toBeLessThan(3)
  expect(Math.abs(bourg.y + 41 - (image.y + image.height / 4))).toBeLessThan(3)
  if (process.env.CAPTURES) await page.screenshot({ path: `${process.env.CAPTURES}/reprise.png` })
  await synced(page)
  await page.reload()
  await page.locator('.pin[title="Bourg"]').click()
  await page.getByRole('link', { name: 'Ouvrir « Liste de départ »' }).click()
  await expect(page.getByLabel('Titre', { exact: true })).toHaveValue('Liste de départ')
})
