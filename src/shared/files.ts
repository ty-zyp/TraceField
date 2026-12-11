export const gcodeExtensions = ['gcode', 'nc', 'tap', 'ngc', 'lf']
export const modelExtensions = ['glb', 'obj', '3mf', 'stl', 'ply', 'pcd']
export const fileExtensions = [...gcodeExtensions, ...modelExtensions]
export const maxFileBytes = 512 * 1024 * 1024
export const maxGcodeBytes = 2 * 1024 * 1024 * 1024
export const maxLfBytes = 512 * 1024 * 1024
export const unsupportedFileMessage = '请选择受支持的非空文件。G-code 上限为 2 GiB，LF 为 512 MiB，三维模型为 512 MiB。'
export const fileExtension = (name: string) => name.split('.').pop()?.toLowerCase() ?? ''
export const fileSizeLimit = (extension: string) =>
  extension === 'lf' ? maxLfBytes : gcodeExtensions.includes(extension) ? maxGcodeBytes : maxFileBytes
export const isFileSizeAllowed = (extension: string, size: number) =>
  size > 0 && size <= fileSizeLimit(extension)

export interface DiskFile {
  /** Desktop LF files keep their original identity and a separate disk-backed G-code source. */
  extractedSource?: DiskFile
  sourceKey?: string
  id?: string
  snapshot?: boolean
  modified?: number
  name: string
  size: number
  url: string
}

export async function readFileBytes(file: Blob | DiskFile, start = 0, end = file.size, signal?: AbortSignal) {
  if (start === end) return new ArrayBuffer(0)
  if (file instanceof Blob) {
    try {
      return await file.slice(start, end).arrayBuffer()
    } catch (error) {
      if (error instanceof DOMException && ['NotReadableError', 'NotFoundError'].includes(error.name)) {
        throw new Error('原文件无法继续读取，可能已被覆盖、移动或删除。请重新加载文件。', { cause: error })
      }
      throw error
    }
  }
  const response = await fetch(`${file.url}?start=${start}&end=${end}`, { signal })
  if (response.status === 409) throw new Error('原文件已被修改，请重新加载文件以更新源码和轨迹。')
  if (!response.ok) throw new Error('无法读取原文件，文件可能已更改或移走。')
  return response.arrayBuffer()
}
