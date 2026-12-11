import { loadGcodeFile, type GcodeLineRange, type GcodeSourceIndex } from '../../shared/gcodeFile'
import { fileExtension, type DiskFile } from '../../shared/files'
import { extractLfGcode } from '../../shared/lfFile'

self.onmessage = async ({ data }: MessageEvent<{ file: File | DiskFile; index?: GcodeSourceIndex; range?: GcodeLineRange; sourceVersion?: string }>) => {
  try {
    const extractedSource = fileExtension(data.file.name) === 'lf'
      ? ('extractedSource' in data.file && data.file.extractedSource || await extractLfGcode(data.file)) : undefined
    const result = await loadGcodeFile(extractedSource ?? data.file, data.index, data.range,
      data.range ? progress => self.postMessage({ progress }) : undefined, data.sourceVersion)
    const { path } = result
    const arrays = [path.positions, path.kinds, path.powers, path.lines, path.distances, path.feeds, path.motions]
    if (path.display) arrays.push(path.display.positions, path.display.kinds, path.display.powers,
      path.display.lines, path.display.distances, path.display.starts)
    const transfer = [...new Set(arrays.map(array => array.buffer as ArrayBuffer))]
    self.postMessage({ ...result, extractedSource }, { transfer })
  } catch (error) {
    self.postMessage({ error: (error as Error).message })
  }
}
