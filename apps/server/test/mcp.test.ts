import { spawn } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { afterEach, beforeEach, expect, test } from 'vitest'
import * as Y from 'yjs'
import { START, TITLE, addMarker, blocksOf, openProposals, plainText, replay, titleOf, toBase64, type ClientChange, type DocMeta } from '@seedmancer/core'
import { createApp } from '../src/app.ts'
import { Store } from '../src/store.ts'
import { updateYFragment } from '@tiptap/y-tiptap'
import { parseMarkdown } from '../src/markdown.ts'
import { schema } from '../src/trilium/convert.ts'

const device = crypto.randomUUID()
const ludo = { kind: 'user', name: 'Ludo' } as const
let dir: string
let store: Store
let app: ReturnType<typeof createApp>
const clients: Client[] = []

const start = () => {
  store = new Store(join(dir, 'test.db'))
  app = createApp(store)
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seedmancer-'))
  start()
})
afterEach(async () => {
  for (const c of clients.splice(0)) await c.close()
  store.close()
  rmSync(dir, { recursive: true })
})

const base = (docId: string) => ({ id: crypto.randomUUID(), docId, at: new Date().toISOString() })
const mark = (docId: string, kind: 'trash' | 'restore' | 'purge') => store.push([{ ...base(docId), kind }], ludo, device)
const describe = (docId: string, set: DocMeta) => store.push([{ ...base(docId), kind: 'meta', set }], ludo, device)
/** Note écrite par l'utilisateur. */
function note(title: string, markdown = '', space = 'we-fly', meta: DocMeta = {}): string {
  const id = crypto.randomUUID()
  const doc = new Y.Doc()
  doc.getText(TITLE).insert(0, title)
  updateYFragment(doc, doc.getXmlFragment('body'), schema().node('doc', null, parseMarkdown(markdown || 'vide')), { mapping: new Map(), isOMark: new Map() })
  const changes: ClientChange[] = [
    { ...base(id), kind: 'create', doc: { type: 'note', space } },
    { ...base(id), kind: 'meta', set: meta },
    { ...base(id), kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc)) },
  ]
  expect(store.push(changes, ludo, device).map((r) => r.status)).toEqual(['accepted', 'accepted', 'accepted'])
  return id
}
async function claude(project = 'we-fly') {
  const token = store.addToken({ kind: 'ai', name: 'Claude', project })
  const client = new Client({ name: 'test', version: '1' })
  await client.connect(new StreamableHTTPClientTransport(new URL('http://seedmancer.test/mcp'), {
    requestInit: { headers: { authorization: `Bearer ${token}` } },
    fetch: async (url, init) => app.request(String(url), init as RequestInit),
  }))
  clients.push(client)
  const call = async (name: string, args: Record<string, unknown>) => {
    const r = await client.callTool({ name, arguments: args })
    return { text: (r.content as { text: string }[]).map((c) => c.text).join('\n'), error: r.isError === true }
  }
  return { client, call }
}
const idIn = (text: string) => text.match(/Identifiant : ([0-9a-f-]{36})/)![1]!
const textOf = (id: string) => plainText(replay(store.docInfo(id)!.updates))

test("critère de l'étape 3 : déposer une idée et une note depuis we-fly, sans lire un autre espace ni purger", async () => {
  const secret = note('Journal intime', 'altimètre secret', 'perso')
  const { client, call } = await claude()
  const tools = (await client.listTools()).tools.map((t) => t.name)
  expect(tools.sort()).toEqual(['add_to_inbox', 'create_note', 'outline', 'propose_edit', 'read_blocks', 'search'])

  const idea = idIn((await call('add_to_inbox', { title: 'Alerte de vent', markdown: 'Prévenir **avant** le vol.', source: 'commit abc123' })).text)
  const created = idIn((await call('create_note', { title: 'Choix de la carte', markdown: '# Carte\n\n- [x] MapLibre\n- [ ] Tuiles' })).text)
  const log = store.pull(START).changes
  for (const id of [idea, created]) {
    const mine = log.filter((c) => c.docId === id)
    expect(mine.map((c) => c.kind)).toEqual(['create', 'meta', 'edit'])
    expect(mine.every((c) => c.author.kind === 'ai' && c.author.project === 'we-fly' && c.author.session)).toBe(true)
    expect(store.docInfo(id)!.meta.unreviewed).toBe(true)
  }
  expect(log.find((c) => c.docId === idea && c.kind === 'edit')?.reason).toBe('Source : commit abc123')
  expect(log.find((c) => c.docId === idea && c.kind === 'create')).toMatchObject({ doc: { type: 'idea', space: 'we-fly' } })

  // Ni par la recherche, ni par l'identifiant.
  expect((await call('search', { query: 'altimètre' })).text).toBe('Aucune note ne correspond.')
  const block = blocksOf(replay(store.docInfo(secret)!.updates))[0]!.id
  for (const [name, args] of [['outline', {}], ['read_blocks', { blocks: [block] }], ['propose_edit', { why: 'x', new_title: 'y' }]] as const) {
    const r = await call(name, { note_id: secret, ...args })
    expect(r.error).toBe(true)
    expect(r.text).not.toMatch(/secret|Journal/)
  }
  // Même avec un accès direct au journal, une IA ne jette ni ne purge.
  for (const kind of ['trash', 'restore', 'purge'] as const) expect(store.push([{ ...base(created), kind }], { kind: 'ai', name: 'Claude', project: 'we-fly' }, device)[0]).toMatchObject({ status: 'rejected', reason: 'forbidden' })
})

test("la clé d'une IA n'ouvre que /mcp, celle de l'utilisateur n'y entre pas, et une clé révoquée ne sert plus", async () => {
  const user = store.addToken(ludo)
  const api = (path: string, token: string, method = 'GET', body?: object) => app.request(path, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
  const made = await api('/api/accesses', user, 'POST', { project: ' we-fly ' })
  const { token } = (await made.json()) as { token: string }
  const list = (await (await api('/api/accesses', user)).json()) as { id: string; project: string }[]
  expect(list).toMatchObject([{ project: 'we-fly' }])
  expect(JSON.stringify(list)).not.toContain(token)

  const ping = { jsonrpc: '2.0', id: 1, method: 'ping' }
  expect((await app.request('/mcp', { method: 'POST' })).status).toBe(401)
  expect((await api('/mcp', user, 'POST', ping)).status).toBe(403)
  for (const path of ['/api/accesses', '/api/import/trilium', `/api/files/${'0'.repeat(64)}`]) expect((await api(path, token)).status).toBe(403)
  expect((await api('/api/accesses', token, 'POST', { project: 'perso' })).status).toBe(403)

  expect((await api(`/api/accesses/${list[0]!.id}`, user, 'DELETE')).status).toBe(200)
  expect((await api('/mcp', token, 'POST', ping)).status).toBe(401)
  expect((await api('/api/me', user)).status).toBe(200)
})

test('corbeille, note locale et changement d\'espace : la note disparaît aussitôt pour Claude', async () => {
  const id = note('Altimètre', 'réglage du zéro')
  const { call } = await claude()
  const seen = async () => [(await call('search', { query: 'reglage' })).text.includes(id), !(await call('outline', { note_id: id })).error]
  expect(await seen()).toEqual([true, true])
  mark(id, 'trash')
  expect(await seen()).toEqual([false, false])
  mark(id, 'restore')
  expect(await seen()).toEqual([true, true])
  describe(id, { localOnly: true })
  expect(await seen()).toEqual([false, false])
  describe(id, { localOnly: false })
  describe(id, { space: 'perso' })
  expect(await seen()).toEqual([false, false])
  describe(id, { space: 'we-fly' })
  expect(await seen()).toEqual([true, true])
})

test('recherche : accents, débuts de mots, expressions, étiquettes, dates, et textes non relus en dernier', async () => {
  const a = note('Météo des vols', 'Le vent souffle en rafales près de la côte', 'we-fly', { labels: [{ name: 'saison', value: 'Été' }] })
  const b = note('Divers', 'rafales et vent')
  const find = (q: string, f = {}) => store.search('we-fly', q, f).map((r) => r.id)
  expect(find('METEO')).toEqual([a])
  expect(find('rafal').sort()).toEqual([a, b].sort())
  expect(find('"vent souffle"')).toEqual([a])
  expect(find('#saison=ete')).toEqual([a])
  expect(find('vent #saison')).toEqual([a])
  expect(find('#saison=hiver')).toEqual([])
  expect(find('vent', { after: '2999-01-01' })).toEqual([])
  expect(find('vent', { type: 'idea' })).toEqual([])
  // Aucune syntaxe de la base ne passe à travers.
  for (const odd of ['"', '*', 'NEAR(', "l'eau AND", 'title:x', '-', '#', '#x="', 'a"b"c']) expect(() => find(odd)).not.toThrow()

  describe(a, { unreviewed: true })
  note('Vent', 'vent vent vent', 'we-fly', { unreviewed: true })
  expect(store.search('we-fly', 'vent').at(0)?.unreviewed).toBeDefined()
  const same = [note('Jumelle brise', 'texte'), note('Jumelle brise', 'texte', 'we-fly', { unreviewed: true })]
  expect(find('jumelle')).toEqual(same)
  for (let i = 0; i < 15; i++) note(`Série ${i}`)
  expect(find('série')).toHaveLength(10)
})

test('le plan puis les passages : titres avec leur partie, suite des textes longs, blocs disparus signalés', async () => {
  const id = note('Manuel', `Intro\n\n## Un\n\ntexte un\n\n### Détail\n\ntexte détail\n\n## Deux\n\n${'long '.repeat(3000)}`)
  const { call } = await claude()
  const outline = (await call('outline', { note_id: id })).text
  const ids = [...outline.matchAll(/^\[([\w-]+)\] (.{0,12})/gm)].map((m) => [m[2], m[1]!] as const)
  expect(ids.map(([t]) => t!.replace(/ \(.*/, ''))).toEqual(['Intro', '## Un', '### Détail', '## Deux'])
  const one = (await call('read_blocks', { note_id: id, blocks: [ids[1]![1]] })).text
  expect(one).toContain('texte un')
  expect(one).toContain('texte détail')
  expect(one).not.toContain('## Deux')
  const long = (await call('read_blocks', { note_id: id, blocks: [ids[3]![1], 'zz-1'] })).text
  expect(long.length).toBeLessThan(7500)
  expect(long).toContain('Blocs introuvables : zz-1')
  const offset = Number(long.match(/offset=(\d+)/)![1])
  expect((await call('read_blocks', { note_id: id, blocks: [ids[3]![1]], offset })).text).toContain('long long')
})

test('un appel relancé ne crée rien de plus, et une note écartée ne revient pas', async () => {
  const { call } = await claude()
  const input = { title: 'Carte hors ligne', markdown: 'Tuiles', key: 'k1' }
  const first = idIn((await call('create_note', input)).text)
  expect(idIn((await call('create_note', input)).text)).toBe(first)
  expect((await call('create_note', { title: 'Carte en ligne', markdown: 'Autre' })).text).toContain(`Doublons possibles :\n- Carte hors ligne [${first}]`)
  // Une même clé anti-doublon dans un autre projet ne désigne pas la même note.
  const other = await claude('perso')
  expect(idIn((await other.call('create_note', input)).text)).not.toBe(first)
  mark(first, 'trash')
  expect((await call('create_note', input)).error).toBe(true)
  mark(first, 'purge')
  expect((await call('create_note', input)).error).toBe(true)
  expect(store.docInfo(first)!.updates).toEqual([])
})

test('une proposition ne change rien avant accord, puis se fusionne avec ce que l\'utilisateur a écrit entre-temps', async () => {
  const id = note('Plan de vol', 'Premier\n\nDeuxième\n\nTroisième')
  const { call } = await claude()
  const [first, second, third] = blocksOf(replay(store.docInfo(id)!.updates)).map((b) => b.id)
  const edit = { note_id: id, why: 'Plus précis', changes: [{ action: 'replace', block: second, markdown: 'Deuxième **corrigé**' }, { action: 'insert_after', block: third, markdown: '> [!TIP]\n> Astuce' }] }
  const answer = await call('propose_edit', edit)
  expect(answer.text).toContain('Retiré :\nDeuxième')
  expect(answer.text).toContain('Ajouté :\nDeuxième **corrigé**')
  expect((await call('propose_edit', edit)).text).toContain('déjà envoyée')
  expect(textOf(id)).toBe('Premier\nDeuxième\nTroisième')
  expect((await call('propose_edit', { ...edit, changes: [{ action: 'delete', block: 'zz-9' }] })).error).toBe(true)

  // L'utilisateur écrit dans le premier bloc avant d'accepter.
  const doc = replay(store.docInfo(id)!.updates)
  const before = Y.encodeStateVector(doc)
  ;((doc.getXmlFragment('body').get(0) as Y.XmlElement).get(0) as Y.XmlText).insert(0, 'Tout ')
  store.push([{ ...base(id), kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc, before)) }], ludo, device)
  const [proposal] = openProposals(store.pull(START).changes)
  store.push([{ ...base(id), kind: 'edit', update: proposal!.update, proposal: proposal!.id }], ludo, device)
  const blocks = blocksOf(replay(store.docInfo(id)!.updates))
  expect(blocks.map((b) => b.text)).toEqual(['Tout Premier', 'Deuxième **corrigé**', 'Troisième', '> [!TIP]\n> Astuce'])
  expect([blocks[0]!.id, blocks[2]!.id]).toEqual([first, third])
  expect(openProposals(store.pull(START).changes)).toEqual([])
})

test('le Markdown lu puis réécrit reste le même, et rien de dangereux ne passe', () => {
  const source = ['## Titre', 'Du **gras**, de l\'*italique*, du `code` et un [lien](https://example.org).', '- un\n- deux\n  - trois', '3. a\n4. b', '- [x] fait\n- [ ] à faire', '> citation', '> [!WARNING]\n> prudence', '```js\nconst a = 1\n\n```', '| a | b |\n| --- | --- |\n| 1 | 2 \\| 3 |', '---'].join('\n\n')
  const write = (md: string) => {
    const doc = new Y.Doc()
    updateYFragment(doc, doc.getXmlFragment('body'), schema().node('doc', null, parseMarkdown(md)), { mapping: new Map(), isOMark: new Map() })
    return blocksOf(doc).map((b) => b.text).join('\n\n')
  }
  const once = write(source)
  expect(once).toContain('> [!WARNING]\n> prudence')
  expect(once).toContain('- [x] fait\n- [ ] à faire')
  expect(once).toContain('3. a\n4. b')
  expect(once).toContain('| 1 | 2 \\| 3 |')
  expect(write(once)).toBe(once)
  const risky = write('<script>alert(1)</script>\n\n<b onclick="x()">ok</b>\n\n[clic](javascript:alert(1)) ![x](data:image/png;base64,AA)')
  expect(risky).toContain('**ok**')
  expect(risky).not.toMatch(/script|alert|onclick|base64/)
})

test("purge : ni le texte ni l'index ni les propositions ne restent sur le disque", async () => {
  const id = note('Confidence', 'motextremementrare')
  const { call } = await claude()
  await call('propose_edit', { note_id: id, why: 'x', changes: [{ action: 'insert_after', markdown: 'propositionextremementrare' }] })
  const onDisk = (s: string) => readdirSync(dir).filter((f) => f !== 'files').some((f) => readFileSync(join(dir, f)).includes(s))
  expect(onDisk('motextremementrare')).toBe(true)
  mark(id, 'trash')
  mark(id, 'purge')
  expect(onDisk('motextremementrare')).toBe(false)
  expect(onDisk('propositionextremementrare')).toBe(false)
  note('Autre', 'deuxiememotrare')
  store.wipe()
  expect(onDisk('deuxiememotrare')).toBe(false)
  expect(store.search('we-fly', 'deuxiememotrare')).toEqual([])
})

test("mise à jour d'une base de l'étape 2 : ses notes rejoignent la recherche, même après une coupure", async () => {
  const id = note('Ancienne', 'contenu conservé')
  const hidden = note('Cachée', 'contenu local', 'we-fly', { localOnly: true })
  store.close()
  const raw = new DatabaseSync(join(dir, 'test.db'))
  raw.exec('DROP TABLE search_docs; DROP TABLE search_text; PRAGMA user_version = 3')
  raw.close()
  start()
  expect(store.search('we-fly', 'contenu').map((f) => f.id)).toEqual([id])
  // Coupure avant la fin de l'indexation : la structure est là, pas le contenu.
  store.close()
  const cut = new DatabaseSync(join(dir, 'test.db'))
  cut.exec('DELETE FROM search_docs; DELETE FROM search_text')
  cut.close()
  start()
  expect(store.search('we-fly', 'contenu').map((f) => f.id)).toEqual([id])
  expect(store.readable(hidden, 'we-fly')).toBeNull()
  expect(textOf(id)).toBe('contenu conservé')
})

test("serveur tué en pleine écriture : tout ce qui était confirmé est là, et l'index lui correspond", async () => {
  store.close()
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', '--import', 'tsx', join(import.meta.dirname, 'writer.ts'), join(dir, 'test.db')], { cwd: join(import.meta.dirname, '..'), stdio: ['ignore', 'pipe', 'inherit'] })
  const confirmed: string[] = []
  await new Promise<void>((done) => {
    let rest = ''
    child.stdout.on('data', (chunk: Buffer) => {
      const lines = (rest + chunk.toString()).split('\n')
      rest = lines.pop()!
      confirmed.push(...lines)
      if (confirmed.length >= 25) child.kill('SIGKILL')
    })
    child.on('exit', () => done())
  })
  start()
  expect(confirmed.length).toBeGreaterThanOrEqual(25)
  for (const id of confirmed) {
    expect(titleOf(replay(store.docInfo(id)!.updates))).toBe(`Note ${id}`)
    expect(store.readable(id, 'we-fly')).not.toBeNull()
  }
  const all = new Set(store.pull(START).changes.map((c) => c.docId))
  expect(store.search('we-fly', 'note', { limit: 10_000 })).toHaveLength(all.size)
}, 30_000)

test("carte : Claude trouve et lit les marqueurs, page par page, sans apprendre quelle note leur est liée", async () => {
  const secret = note('Journal intime', 'secret', 'perso')
  const id = note('Faerûn')
  const doc = new Y.Doc()
  for (let i = 0; i < 40; i++) addMarker(doc, { id: `m${i}`, x: 0, y: 0, title: `Ville ${String(i).padStart(2, '0')}`, text: 'port '.repeat(200), note: secret })
  store.push([{ ...base(id), kind: 'edit', update: toBase64(Y.encodeStateAsUpdate(doc)) }], ludo, device)
  const { call } = await claude()
  expect((await call('search', { query: 'ville 07' })).text).toContain(id)
  const seen: string[] = []
  for (let offset: number | undefined = 0; offset !== undefined; ) {
    const { text } = await call('outline', { note_id: id, offset })
    expect(text.length).toBeLessThan(8000)
    expect(text).not.toMatch(/Journal/)
    expect(text).not.toContain(secret)
    seen.push(...[...text.matchAll(/^Marqueur : (Ville \d+)\./gm)].map((m) => m[1]!))
    const next: string | undefined = text.match(/offset=(\d+)/)?.[1]
    offset = next === undefined ? undefined : Number(next)
  }
  expect(seen).toHaveLength(40)
  expect(new Set(seen).size).toBe(40)
})
