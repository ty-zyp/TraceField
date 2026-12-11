import { readFileBytes, type DiskFile } from './files'
import { readSourcePage, sourcePageLines, type GcodeSourceIndex } from './gcodeFile'

// Keep ordinary exports stable if LDS overwrites its working print.gcode.
// Large files retain on-demand reads instead of making a whole-file memory copy.
export const maxSourceSnapshotBytes = 32 * 1024 * 1024
export async function snapshotGcodeSource(file: File | DiskFile, signal?: AbortSignal): Promise<File | DiskFile> {
  signal?.throwIfAborted()
  if (file.size > maxSourceSnapshotBytes || !(file instanceof File) && file.snapshot) return file
  const bytes = await readFileBytes(file, 0, file.size, signal)
  signal?.throwIfAborted()
  return new File([bytes], file.name)
}

type SourcePage = Awaited<ReturnType<typeof readSourcePage>>
const covers = (page: SourcePage, row: number, count: number) =>
  row >= page.first && row + count <= page.first + page.lines.length

/** Bounded recent-page cache; scrolling within a pending page shares its read. */
export class SourcePageReader {
  private pages = new Map<number, { page: SourcePage; bytes: number }>()
  private pending = new Map<number, Promise<SourcePage>>()
  private bytes = 0

  constructor(private file: Blob | DiskFile, private index: GcodeSourceIndex,
    private byteLimit = 8 * 1024 * 1024, private pageLimit = 4) {}

  cached(row: number, count = 1): SourcePage | undefined {
    for (const [key, entry] of this.pages) {
      if (!covers(entry.page, row, count)) continue
      this.pages.delete(key)
      this.pages.set(key, entry)
      return entry.page
    }
  }

  text(row: number): string | undefined {
    const page = this.cached(row)
    return page?.lines[row - page.first]
  }

  read(row: number, count = 1): Promise<SourcePage> {
    const cached = this.cached(row, count)
    if (cached) return Promise.resolve(cached)
    const key = Math.floor(row / sourcePageLines)
    const pending = this.pending.get(key)
    if (pending) return pending
    const request = readSourcePage(this.file, this.index, row).then(page => {
      const bytes = page.lines.reduce((sum, text) => sum + text.length * 2 + 64, 0)
      if (bytes <= this.byteLimit) {
        const previous = this.pages.get(key)
        if (previous) this.bytes -= previous.bytes
        this.pages.delete(key)
        this.pages.set(key, { page, bytes })
        this.bytes += bytes
        while (this.pages.size > this.pageLimit || this.bytes > this.byteLimit) {
          const oldest = this.pages.keys().next().value!
          this.bytes -= this.pages.get(oldest)!.bytes
          this.pages.delete(oldest)
        }
      }
      return page
    }).finally(() => { this.pending.delete(key) })
    this.pending.set(key, request)
    return request
  }
}
