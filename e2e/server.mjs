// Serveur de test : la version construite, avec une base jetable.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sampleBackup } from './trilium.mjs'

process.env.SEEDMANCER_DATA_DIR = mkdtempSync(join(tmpdir(), 'seedmancer-e2e-'))
process.env.SEEDMANCER_TOKEN = 'cle-de-test-sans-valeur-0123456789abcdef'
const backups = mkdtempSync(join(tmpdir(), 'seedmancer-trilium-'))
sampleBackup(join(backups, 'backup-now.db'))
process.env.SEEDMANCER_TRILIUM_BACKUPS = backups
process.env.PORT = '8799'
await import('../apps/server/dist/main.js')
