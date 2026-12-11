import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { maxGcodeBytes, maxLfBytes, readFileBytes, type DiskFile } from './files'

export const maxLfGcodeBytes = maxGcodeBytes
// Standalone browser previews have no private disk cache. Keep their memory fallback bounded.
const maxBrowserLfBytes = 128 * 1024 * 1024
const maxBrowserLfGcodeBytes = 256 * 1024 * 1024

/** Executed in the G-code worker; never extracts archive paths to the filesystem. */
export async function extractLfGcode(file: Blob | DiskFile): Promise<File> {
  if (!file.size || file.size > maxLfBytes) throw new Error('LF 文件须非空且不超过 512 MiB。')
  if (file.size > maxBrowserLfBytes) throw new Error('此 LF 文件较大，请在 TraceField 桌面版中打开，以使用磁盘缓存解压。')
  const bytes = new Uint8Array(await readFileBytes(file))
  let target = ''
  let size = 0
  try {
    // Inspect the central directory before allocating any expanded content.
    unzipSync(bytes, { filter: entry => {
      if (entry.name.toLowerCase() === 'print.gcode') {
        if (target) throw new Error('LF 内存在多个 print.gcode，无法确定预览内容。')
        target = entry.name
        size = entry.originalSize
        if (!size || size > maxLfGcodeBytes) throw new Error('LF 内的 print.gcode 须非空且解压后不超过 2 GiB。')
        if (size > maxBrowserLfGcodeBytes) throw new Error('LF 内部源码较大，请在 TraceField 桌面版中打开，以使用磁盘缓存解压。')
      }
      return false
    } })
    if (!target) throw new Error('LF 内未找到根目录下的 print.gcode。')
    const parts = unzipSync(bytes, { filter: entry => entry.name === target })
    const content = parts[target]
    if (!content || content.length !== size) throw new Error('LF 内的 print.gcode 数据不完整。')
    return new File([content as Uint8Array<ArrayBuffer>], 'print.gcode')
  } catch (error) {
    const message = error instanceof Error ? error.message : ''
    if (message.startsWith('LF ') || message.startsWith('LF 内部')) throw error
    throw new Error('LF 文件损坏、已加密或不是受支持的 ZIP 格式，请重新导出。', { cause: error })
  }
}
