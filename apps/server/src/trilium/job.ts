import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ImportState } from '@seedmancer/core'
import type { Store } from '../store.ts'
import { importTrilium } from './import.ts'

/** Un import à la fois, suivi depuis l'app. */
export class TriliumJob {
  #state: Pick<ImportState, 'running' | 'report' | 'error'> = { running: null, report: null, error: null }
  readonly #store: Store
  readonly #backups: string | null
  readonly #scratch: string

  constructor(store: Store, backupsDir: string | null, scratch: string) {
    this.#store = store
    this.#backups = backupsDir
    this.#scratch = scratch
    rmSync(scratch, { recursive: true, force: true })
  }

  state(): ImportState {
    return { ...this.#state, configured: this.#backups !== null && existsSync(this.#backups), backups: this.#list() }
  }

  #list(): ImportState['backups'] {
    if (!this.#backups || !existsSync(this.#backups)) return []
    return readdirSync(this.#backups, { withFileTypes: true })
      // `document.db` est la base active : la copier pendant que Trilium écrit donnerait un fichier incohérent.
      .filter((f) => f.isFile() && f.name.endsWith('.db') && f.name !== 'document.db')
      .map((f) => {
        const s = statSync(join(this.#backups!, f.name))
        return { name: f.name, modified: s.mtime.toISOString(), bytes: s.size }
      })
      .sort((a, b) => b.modified.localeCompare(a.modified))
  }

  /** Rend false si un import est déjà en cours ou si la sauvegarde n'existe pas. */
  start(name: string, dryRun: boolean): boolean {
    const backup = this.#list().find((b) => b.name === name)
    if (this.#state.running || !backup) return false
    this.#state = { running: { dryRun, done: 0, total: 0 }, report: null, error: null }
    void this.#run(backup, dryRun)
    return true
  }

  async #run(backup: ImportState['backups'][number], dryRun: boolean) {
    await new Promise((resolve) => setImmediate(resolve))
    try {
      // SQLite peut devoir écrire à côté du fichier : on travaille sur une copie, jamais dans le dossier de Trilium.
      mkdirSync(this.#scratch, { recursive: true, mode: 0o700 })
      const copy = join(this.#scratch, 'trilium.db')
      copyFileSync(join(this.#backups!, backup.name), copy)
      const report = await importTrilium(copy, this.#store, { dryRun, backup, onProgress: (done, total) => { this.#state.running = { dryRun, done, total } } })
      this.#state = { running: null, report, error: null }
    } catch (err) {
      console.error(err)
      this.#state = { running: null, report: null, error: String(err) }
    } finally {
      rmSync(this.#scratch, { recursive: true, force: true })
    }
  }
}
