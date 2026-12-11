import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { cleanPreferences, defaultPreferences, type Preferences, type RecentFile } from '../shared/desktop'

export interface WindowPlacement { x: number; y: number; width: number; height: number; maximized: boolean }
export class SettingsStore {
  preferences: Preferences = { ...defaultPreferences }
  recent: RecentFile[] = []
  window?: WindowPlacement
  private saving: Promise<void> = Promise.resolve()
  constructor(private file: string) {}

  async load() {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8'))
      this.preferences = cleanPreferences(data.preferences)
      if (Array.isArray(data.recent)) {
        this.recent = data.recent.filter((r: RecentFile) => r && typeof r.path === 'string' && isAbsolute(r.path))
          .slice(0, 10).map((r: RecentFile) => this.entry(r.path))
      }
      const w = data.window
      if (w && ['x', 'y', 'width', 'height'].every(k => Number.isFinite(w[k])) && w.width >= 860 && w.height >= 600) {
        this.window = { x: w.x, y: w.y, width: w.width, height: w.height, maximized: w.maximized === true }
      }
    } catch { /* A missing or damaged settings file uses safe defaults. */ }
  }
  private entry(path: string): RecentFile {
    const key = process.platform === 'win32' ? path.toLowerCase() : path
    return { id: createHash('sha256').update(key).digest('hex').slice(0, 24), name: basename(path), path }
  }
  remember(path: string) {
    const entry = this.entry(path)
    this.recent = [entry, ...this.recent.filter(r => r.id !== entry.id)].slice(0, 10)
    return this.save()
  }
  save() {
    const contents = JSON.stringify({ preferences: this.preferences, recent: this.recent, window: this.window }, null, 2)
    const write = this.saving.catch(() => {}).then(async () => {
      await mkdir(dirname(this.file), { recursive: true })
      await writeFile(this.file + '.tmp', contents, 'utf8')
      for (let attempt = 0; ; attempt++) {
        try { await rename(this.file + '.tmp', this.file); break }
        catch (error) {
          if (attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
          await delay(30 * (attempt + 1))
        }
      }
    })
    this.saving = write
    return write
  }
  flush() { return this.saving }
}
