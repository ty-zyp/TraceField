import { unzipSync } from 'three/addons/libs/fflate.module.js'
import { ThreeMFLoader } from 'three/addons/loaders/3MFLoader.js'
import type { LoadingManager } from 'three'

/** Bound expansion before the loader inflates XML and textures. Coordinates are converted to mm. */
export function loadThreeMF(bytes: ArrayBuffer, manager: LoadingManager) {
  let expanded = 0
  unzipSync(new Uint8Array(bytes), { filter: entry => {
    expanded += entry.originalSize
    if (expanded > 256 * 1024 * 1024) throw new Error('3MF 解压后超过 256 MiB，请先简化模型。')
    return false
  } })
  const parts = unzipSync(new Uint8Array(bytes), { filter: entry => entry.name === '_rels/.rels' })
  const relationships = parts['_rels/.rels']
  if (!relationships) throw new Error('3MF 缺少模型关联信息。')
  const xml = new DOMParser().parseFromString(new TextDecoder().decode(relationships), 'application/xml')
  const modelPath = [...xml.querySelectorAll('Relationship')].find(node =>
    /\/3dmodel$/.test(node.getAttribute('Type') ?? ''))?.getAttribute('Target')?.replace(/^\//, '')
  if (!modelPath) throw new Error('3MF 中没有可预览的三维模型。')
  const models = unzipSync(new Uint8Array(bytes), { filter: entry => entry.name === modelPath })
  if (!models[modelPath]) throw new Error('3MF 中找不到关联的模型数据。')
  const modelXml = new DOMParser().parseFromString(new TextDecoder().decode(models[modelPath]), 'application/xml')
  const node = modelXml.querySelector('model')
  if (!node || modelXml.querySelector('parsererror')) throw new Error('3MF 模型描述无效。')
  const units: Record<string, number> = { micron: .001, millimeter: 1, centimeter: 10, inch: 25.4, foot: 304.8, meter: 1000 }
  const unit = node.getAttribute('unit') ?? 'millimeter'
  if (!(unit in units)) throw new Error('3MF 使用了无法识别的尺寸单位：' + unit)
  const root = new ThreeMFLoader(manager).parse(bytes)
  root.scale.multiplyScalar(units[unit])
  return root
}
