import { DoubleSide, type LoadingManager } from 'three'
import { MTLLoader, type MaterialInfo } from 'three/addons/loaders/MTLLoader.js'
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js'
import { readFileBytes, type DiskFile } from '../../shared/files'
import { modelResourcePath, type ModelResource } from '../../shared/modelLibrary'

async function readResource(file: DiskFile, limit: number, signal?: AbortSignal) {
  if (file.size > 0) return readFileBytes(file, 0, file.size, signal)
  // Cloud listings do not include sizes; the main process enforces a streaming download limit.
  const response = await fetch(file.url, { signal })
  if (!response.ok) throw new Error('配套资源暂时无法下载。')
  const bytes = await response.arrayBuffer()
  if (bytes.byteLength > limit) throw new Error('配套资源过大。')
  return bytes
}

export async function loadOBJ(text: string, path: string, resources: ModelResource[], manager: LoadingManager,
  warnings: string[], urls: string[], signal?: AbortSignal) {
  const available = new Map(resources.map(resource => [resource.path, resource.file]))
  const materials: Record<string, MaterialInfo> = {}
  const mtlLoader = new MTLLoader(manager)
  mtlLoader.setMaterialOptions({ side: DoubleSide })
  const textureUrls = new Map<string, string>()
  let textureBytes = 0
  for (const match of text.matchAll(/^\s*mtllib\s+(.+)$/gm)) {
    const reference = match[1].trim()
    const wholePath = modelResourcePath(path, reference)
    const names = wholePath && available.has(wholePath) ? [reference] : reference.match(/"[^"]+"|'[^']+'|\S+/g) ?? []
    for (const name of names) {
      signal?.throwIfAborted()
      const mtlPath = modelResourcePath(path, name)
      const file = mtlPath && available.get(mtlPath)
      if (!file) { warnings.push(`未找到配套材质 ${name}，已保留几何显示。`); continue }
      if (file.size > 8 * 1024 * 1024) { warnings.push(`材质文件 ${name} 超过 8 MiB，已跳过。`); continue }
      let content: ArrayBuffer
      try { content = await readResource(file, 8 * 1024 * 1024, signal) }
      catch { signal?.throwIfAborted(); warnings.push(`材质 ${name} 无法读取，已保留几何显示。`); continue }
      const creator = mtlLoader.parse(new TextDecoder().decode(content), '')
      for (const material of Object.values(creator.materialsInfo)) {
        for (const field of ['map_kd', 'map_ks', 'map_ke', 'norm', 'map_bump', 'bump', 'disp', 'map_d'] as const) {
          const value = material[field]
          if (!value) continue
          const textureName = creator.getTextureParams(value, {}).url
          const texturePath = modelResourcePath(mtlPath!, textureName)
          const texture = texturePath && available.get(texturePath)
          if (!texture || texture.size > 32 * 1024 * 1024) {
            delete material[field]
            warnings.push(`贴图 ${textureName} 缺失或过大，已使用材质颜色。`)
            continue
          }
          let url = textureUrls.get(texturePath!)
          if (!url) {
            let bytes: ArrayBuffer
            try { bytes = await readResource(texture, 32 * 1024 * 1024, signal) }
            catch { signal?.throwIfAborted(); delete material[field]; warnings.push(`贴图 ${textureName} 无法读取，已使用材质颜色。`); continue }
            signal?.throwIfAborted()
            if (textureBytes + bytes.byteLength > 128 * 1024 * 1024) {
              delete material[field]; warnings.push('配套贴图合计超过 128 MiB，已跳过其余贴图。'); continue
            }
            url = URL.createObjectURL(new Blob([bytes]))
            urls.push(url)
            textureUrls.set(texturePath!, url)
            textureBytes += bytes.byteLength
          }
          material[field] = value.slice(0, value.lastIndexOf(textureName)) + url
        }
      }
      Object.assign(materials, creator.materialsInfo)
    }
  }
  const loader = new OBJLoader(manager)
  if (Object.keys(materials).length) {
    const creator = mtlLoader.parse('', '')
    creator.setMaterials(materials)
    loader.setMaterials(creator)
  }
  signal?.throwIfAborted()
  return loader.parse(text)
}
