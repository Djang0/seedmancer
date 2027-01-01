// Serveur de test : la version construite, avec une base jetable.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.SEEDMANCER_DATA_DIR = mkdtempSync(join(tmpdir(), 'seedmancer-e2e-'))
process.env.SEEDMANCER_TOKEN = 'cle-de-test-sans-valeur-0123456789abcdef'
process.env.PORT = '8799'
await import('../apps/server/dist/main.js')
