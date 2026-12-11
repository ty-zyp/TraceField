import { Color, DirectionalLight, HemisphereLight, OrthographicCamera, Scene, Vector3, WebGLRenderer } from 'three'
import { readFileBytes } from '../../shared/files'
import type { LibrarySelection } from '../../shared/modelLibrary'
import { loadModel, setPointSize } from './models'
import { disposeObject } from './viewport'

/** One reusable renderer serves the thumbnail queue; cards themselves are plain images. */
export class ModelThumbnail {
  private renderer = new WebGLRenderer({ antialias: true, powerPreference: 'low-power' })
  private scene = new Scene()
  private camera = new OrthographicCamera(-1, 1, 1, -1, .001, 10_000)
  constructor() {
    this.renderer.setPixelRatio(1)
    this.renderer.setSize(320, 224)
    this.scene.background = new Color('#14212b')
    this.scene.add(new HemisphereLight(0xe9f7ff, 0x273943, 2.2))
    const key = new DirectionalLight(0xffffff, 3)
    key.position.set(3, -4, 6)
    this.scene.add(key)
    const fill = new DirectionalLight(0x85dfcf, 1)
    fill.position.set(-3, 2, 2)
    this.scene.add(fill)
    this.camera.up.set(0, 0, 1)
  }
  async render(selection: LibrarySelection, signal: AbortSignal) {
    const { file, entry, resources } = selection
    const bytes = await readFileBytes(file, 0, file.size, signal)
    signal.throwIfAborted()
    const loaded = await loadModel(new File([bytes], file.name), entry.extension, false, { path: entry.path, resources }, signal)
    const root = loaded.root
    try {
      signal.throwIfAborted()
      const center = loaded.bounds.getCenter(new Vector3())
      const size = Math.max(1e-6, loaded.bounds.getSize(new Vector3()).length())
      const half = size * .61
      Object.assign(this.camera, { left: -half * 320 / 224, right: half * 320 / 224, top: half, bottom: -half,
        near: Math.max(size / 10000, .000001), far: size * 10 })
      this.camera.position.copy(center).add(new Vector3(1, -1.5, 1).normalize().multiplyScalar(size * 2))
      this.camera.lookAt(center)
      this.camera.updateProjectionMatrix()
      setPointSize(root, 2)
      this.scene.add(root)
      this.renderer.render(this.scene, this.camera)
      const png = await new Promise<Blob>((resolve, reject) => this.renderer.domElement.toBlob(blob => {
        if (blob) resolve(blob); else reject(new Error('无法生成模型缩略图。'))
      }, 'image/png'))
      signal.throwIfAborted()
      return png.arrayBuffer()
    } finally { this.scene.remove(root); disposeObject(root); this.renderer.renderLists.dispose() }
  }
  dispose() { this.renderer.dispose(); this.renderer.forceContextLoss() }
}
