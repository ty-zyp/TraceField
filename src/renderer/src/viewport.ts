import {
  Box3, Box3Helper, BufferAttribute, BufferGeometry, Color, DirectionalLight, GridHelper, Group,
  HemisphereLight, LineBasicMaterial, LineSegments, Matrix4, Mesh, MeshBasicMaterial, OrthographicCamera,
  GLSL3, Points, PointsMaterial, Scene, ShaderMaterial, SphereGeometry, Texture, Vector3, WebGLRenderer, WebGLRenderTarget,
  type Material, type Object3D,
} from 'three'
import { FreeViewControls } from './FreeViewControls'
import { engraving, layerChange, pulse, rapid, type PathData, type XYZ } from '../../shared/gcode'
import { pathLength } from '../../shared/gcodeTimeline'
import { defaultPointSize, pointCircleGLSL, pointColorGLSL, pointSliceGLSL, pointSliceUniforms, pointUniforms, updatePointUniforms, type PointAppearance, type PointHeight } from './pointAppearance'
import { computePointRegion, exportPointRegion, inspectPointRegion, type PointBounds, type PointCloudInfo, type PointRegionSource, type PointRegionStats } from '../../shared/pointRegions'

export type ViewMode = 'top' | 'orbit'
export interface ViewOrientation {
  transform: string
  facing: XYZ
  axes: [number, number][]
  unitsPerPixel: number
}
export interface CameraBookmark { position: XYZ; target: XYZ; up: XYZ; zoom: number; span: number; mode: ViewMode }

function createRenderer() {
  try {
    return new WebGLRenderer({ antialias: true })
  } catch (error) {
    console.warn('WebGL initialization failed. Retrying without antialiasing.', error)
    return new WebGLRenderer({ antialias: false, powerPreference: 'low-power' })
  }
}

function drawThrough(geometry: BufferGeometry, vertexLimit: number) {
  const indices = geometry.index?.array
  if (!indices || vertexLimit === Infinity) {
    geometry.setDrawRange(0, vertexLimit)
    return
  }
  let low = 0
  let high = indices.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    if (indices[middle] < vertexLimit) low = middle + 1
    else high = middle
  }
  geometry.setDrawRange(0, low)
}

export function disposeObject(root: Object3D) {
  const materials = new Set<Material>()
  const geometries = new Set<BufferGeometry>()
  const textures = new Set<Texture>()
  const bitmaps = new Set<ImageBitmap>()
  root.traverse((object) => {
    const drawable = object as Mesh
    if (drawable.geometry) geometries.add(drawable.geometry)
    const material = drawable.material
    if (material) for (const item of Array.isArray(material) ? material : [material]) materials.add(item)
  })
  for (const material of materials) {
    for (const value of Object.values(material)) if (value instanceof Texture) textures.add(value)
    material.dispose()
  }
  for (const texture of textures) {
    if (texture.image instanceof ImageBitmap) bitmaps.add(texture.image)
    texture.dispose()
  }
  for (const bitmap of bitmaps) bitmap.close()
  for (const geometry of geometries) geometry.dispose()
}

export class Viewport {
  private isPointInSlice(position: XYZ) {
    const { x: min, y: max } = this.slice.pointSlice.value
    return min > max || position[2] >= min && position[2] <= max
  }
  pathEndpoint(path: PathData, index: number, x: number, y: number) {
    const data = path.display ?? path
    if (data.kinds[index] === pulse) return 3
    const rect = this.host.getBoundingClientRect()
    const distance = (vertex: number) => {
      const p = new Vector3().fromArray(data.positions, index * 6 + vertex)
      p.y = -p.y; p.project(this.camera)
      return ((p.x + 1) * rect.width / 2 + rect.left - x) ** 2 + ((1 - p.y) * rect.height / 2 + rect.top - y) ** 2
    }
    return distance(0) < distance(3) ? 0 : 3
  }
  bookmark(): CameraBookmark {
    return { position: this.camera.position.toArray(), target: this.controls.target.toArray(),
      up: this.camera.up.toArray(), zoom: this.camera.zoom, span: this.span, mode: this.mode }
  }
  restoreBookmark(bookmark: CameraBookmark) {
    this.camera.position.set(...bookmark.position); this.camera.up.set(...bookmark.up)
    this.controls.target.set(...bookmark.target); this.camera.zoom = bookmark.zoom; this.span = bookmark.span
    this.mode = bookmark.mode; this.controls.enableRotate = bookmark.mode === 'orbit'
    this.camera.updateProjectionMatrix(); this.controls.update(); this.resize()
  }
  setBoxSelection(enabled: boolean) { this.controls.enabled = !enabled }
  selectPathRegion(path: PathData, from: [number, number], to: [number, number]) {
    const rect = this.host.getBoundingClientRect()
    const left = Math.min(from[0], to[0]) - rect.left, right = Math.max(from[0], to[0]) - rect.left
    const top = Math.min(from[1], to[1]) - rect.top, bottom = Math.max(from[1], to[1]) - rect.top
    const data = path.display ?? path
    const material = (this.pathLines ?? this.pathPoints)?.material
    if (!material || this.content?.visible === false) return null
    const visible = (this.pathLines ?? this.pathPoints)!.geometry.getAttribute('entryVisible')
    const point = new Vector3()
    const project = (index: number) => {
      point.fromArray(data.positions, index).setY(-data.positions[index + 1]).project(this.camera)
      return { x: (point.x + 1) * rect.width / 2, y: (1 - point.y) * rect.height / 2, z: point.z }
    }
    let first = Infinity, last = 0, count = 0
    const ratio = material.uniforms.cursor.value as number
    const total = pathLength(path)
    for (let i = 0; i < data.lines.length; i++) {
      if (visible.getX(i * 2) < 0.5 || material.uniforms.hideTravel.value && data.kinds[i] < 2) continue
      if (ratio >= 0 && (path.display?.starts[i] ?? data.distances[i - 1] ?? 0) / total > ratio) continue
      const a = project(i * 6), b = project(i * 6 + 3)
      if (a.z < -1 && b.z < -1 || a.z > 1 && b.z > 1) continue
      if (data.kinds[i] === pulse) {
        if (ratio >= 0 && data.distances[i] / total > ratio || !this.isPointInSlice([data.positions[i * 6 + 3], data.positions[i * 6 + 4], data.positions[i * 6 + 5]])) continue
        if (b.x < left || b.x > right || b.y < top || b.y > bottom) continue
      } else {
        let start = 0, end = ratio < 0 ? 1 : Math.min(1, Math.max(0, (ratio * total - (path.display?.starts[i] ?? data.distances[i - 1] ?? 0)) / (data.distances[i] - (path.display?.starts[i] ?? data.distances[i - 1] ?? 0))))
        const dx = b.x - a.x, dy = b.y - a.y
        let inside = true
        for (const [p, q] of [[-dx, a.x - left], [dx, right - a.x], [-dy, a.y - top], [dy, bottom - a.y]]) {
          if (!p) { if (q < 0) inside = false; continue }
          const t = q / p
          if (p < 0) start = Math.max(start, t); else end = Math.min(end, t)
        }
        if (!inside || start > end) continue
      }
      first = Math.min(first, data.lines[i]); last = Math.max(last, data.lines[i]); count++
    }
    return count ? { first, last, count } : null
  }
  private readonly pickScene = new Scene()
  private readonly pickPixels = new Uint8Array(9 * 9 * 4)
  private pickTarget?: WebGLRenderTarget
  private pickMaterial?: ShaderMaterial
  private pickLines?: LineSegments
  private modelPickRanges: { start: number; end: number; object: Points }[] = []
  private pointRegionBox: PointBounds | null = null
  private pointRegionSelection?: Uint8Array[]
  private pointRegionMasks: Uint8Array[] = []
  private pointRegionHelper?: Box3Helper
  private pointRegionGeneration = 0
  private pointRegionOperation = 0
  private readonly inspection = new Group()
  private readonly inspectionMarkers: Group[] = []
  private reference?: Group
  private referenceMaterials = new Map<Material, { opacity: number; transparent: boolean; depthWrite: boolean }>()
  private readonly scene = new Scene()
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.001, 100_000)
  private readonly renderer: WebGLRenderer
  private readonly antialias: boolean
  private readonly controls: FreeViewControls
  private readonly observer: ResizeObserver
  private content: Object3D | null = null
  private grid: GridHelper | null = null
  private bounds = new Box3()
  private span = 100
  private mode: ViewMode = 'top'
  private pathLines: LineSegments<BufferGeometry, ShaderMaterial> | null = null
  private pathPoints: Points<BufferGeometry, ShaderMaterial> | null = null
  private readonly pointSize = { value: defaultPointSize }
  private readonly pointPixelSize = { value: defaultPointSize }
  private pathPointUniforms = pointUniforms()
  private slice = pointSliceUniforms()
  private hasCursor = false
  private marker: Mesh | null = null
  private frame = 0

  constructor(
    private readonly host: HTMLElement,
    private readonly onOrientation: (orientation: ViewOrientation) => void,
    private readonly onContextChange: (lost: boolean) => void,
  ) {
    this.scene.background = new Color('#101922')
    this.scene.add(this.inspection)
    this.renderer = createRenderer()
    this.antialias = this.renderer.getContext().getContextAttributes()?.antialias ?? false
    this.renderer.domElement.addEventListener('webglcontextlost', this.contextLost)
    this.renderer.domElement.addEventListener('webglcontextrestored', this.contextRestored)
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.host.append(this.renderer.domElement)
    this.camera.up.set(0, 0, 1)
    this.controls = new FreeViewControls(this.camera, this.renderer.domElement)
    this.controls.zoomToCursor = true
    this.controls.addEventListener('change', this.cameraChanged)
    this.scene.add(new HemisphereLight(0xffffff, 0x536273, 2))
    const light = new DirectionalLight(0xffffff, 2)
    light.position.set(4, -6, 9)
    this.scene.add(light)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    this.fit()
  }

  private contextLost = () => this.onContextChange(true)

  private contextRestored = () => {
    this.onContextChange(false)
    this.render()
  }

  private readonly viewRotation = new Matrix4()

  private cameraChanged = () => {
    const rotation = this.viewRotation.makeRotationFromQuaternion(this.camera.quaternion).transpose().elements
    // Convert between Three.js Y-up screen coordinates and CSS Y-down coordinates.
    const values = rotation.map((value, index) => (index % 4 === 1) !== (Math.floor(index / 4) === 1) ? -value : value)
    const transform = `matrix3d(${values.join(',')})`
      this.onOrientation({ transform, facing: [rotation[2], rotation[6], rotation[10]],
        axes: [0, 1, 2].map(axis => {
          const sign = axis === 1 && !!(this.pathLines || this.pathPoints) ? -1 : 1
          return [rotation[axis * 4] * sign, -rotation[axis * 4 + 1] * sign] as [number, number]
        }),
        unitsPerPixel: (this.camera.top - this.camera.bottom) / (this.camera.zoom * Math.max(1, this.host.clientHeight)) })
    this.render()
  }

  private render = () => {
    if (this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      this.updateScreenMarkers()
      this.renderer.render(this.scene, this.camera)
    })
  }

  private updateScreenMarkers() {
    // Use CSS pixels: the renderer already handles the display's pixel density.
    const radius = 4 * (this.camera.top - this.camera.bottom) / (this.camera.zoom * Math.max(1, this.host.clientHeight))
    if (this.marker?.visible) this.marker.scale.setScalar(radius)
    for (const marker of this.inspectionMarkers) marker.scale.setScalar(radius)
  }

  capture(): Promise<Blob> {
    if (this.renderer.getContext().isContextLost()) return Promise.reject(new Error('视口尚未恢复，暂时无法截图。'))
    this.updateScreenMarkers()
    this.renderer.render(this.scene, this.camera)
    return new Promise((resolve, reject) => this.renderer.domElement.toBlob(blob => {
      if (blob) resolve(blob)
      else reject(new Error('无法生成截图。'))
    }, 'image/png'))
  }

  private resize() {
    const width = Math.max(1, this.host.clientWidth)
    const height = Math.max(1, this.host.clientHeight)
    const aspect = width / height
    const x = this.span / 2 * Math.max(1, aspect)
    const y = this.span / 2 * Math.max(1, 1 / aspect)
    Object.assign(this.camera, { left: -x, right: x, top: y, bottom: -y })
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(width, height)
    this.controls.handleResize()
    this.cameraChanged()
  }

  fit(preserveDirection = false) {
    const bounds = this.content?.visible === false && this.reference?.visible ? new Box3() : this.bounds.clone()
    if (this.reference?.visible) bounds.expandByObject(this.reference)
    const center = bounds.isEmpty() ? new Vector3() : bounds.getCenter(new Vector3())
    const size = bounds.isEmpty() ? new Vector3(100, 100, 0) : bounds.getSize(new Vector3())
    this.span = Math.max(size.length() * 1.16, 0.01)
    this.camera.zoom = 1
    this.camera.near = this.span * 0.0001
    this.camera.far = this.span * 500
    const offset = preserveDirection
      ? this.camera.position.clone().sub(this.controls.target).normalize()
      : this.mode === 'top' ? new Vector3(0, 0, 1) : new Vector3(0.8, -1, 0.85)
    if (!preserveDirection) this.camera.up.set(0, this.mode === 'top' ? 1 : 0, this.mode === 'top' ? 0 : 1)
    this.camera.position.copy(center).addScaledVector(offset, this.span * 2)
    this.controls.target.copy(center)
    this.controls.enableRotate = this.mode === 'orbit'
    this.controls.update()
    this.cameraChanged()
    this.resize()
  }

  setMode(mode: ViewMode) {
    this.mode = mode
    this.fit()
  }

  setSensitivity(value: { rotationSensitivity: number; zoomSensitivity: number }) {
    this.controls.rotationSensitivity = value.rotationSensitivity
    this.controls.zoomSensitivity = value.zoomSensitivity
  }

  lookFrom(direction: XYZ) {
    const [x, y, z] = direction
    // Choosing the cube's top face in 3D changes direction without locking rotation.
    this.mode = z > 0 && this.mode === 'top' ? 'top' : 'orbit'
    const target = this.controls.target
    const distance = this.camera.position.distanceTo(target)
    const offset = new Vector3(x, y, z).normalize()
    this.camera.up.set(0, z ? 1 : 0, z ? 0 : 1)
    this.camera.position.copy(target).addScaledVector(offset, distance)
    this.controls.enableRotate = this.mode === 'orbit'
    this.controls.update()
    this.cameraChanged()
    return this.mode
  }

  clear(keepReference = false) {
    this.pointRegionGeneration++
    this.pointRegionBox = null
    this.pointRegionSelection = undefined
    this.pointRegionMasks = []
    if (this.pointRegionHelper) {
      this.scene.remove(this.pointRegionHelper)
      disposeObject(this.pointRegionHelper)
      this.pointRegionHelper = undefined
    }
    if (!keepReference) this.clearReference()
    this.hasCursor = false
    this.showInspection([])
    for (const child of this.pickScene.children) {
      if (child instanceof Points) (child.material as ShaderMaterial).dispose()
    }
    this.pickScene.clear()
    this.pickMaterial?.dispose()
    this.pickMaterial = undefined
    this.pickLines = undefined
    this.modelPickRanges = []
    if (this.content) {
      this.scene.remove(this.content)
      disposeObject(this.content)
      this.content = null
    }
    if (this.grid) {
      this.scene.remove(this.grid)
      disposeObject(this.grid)
      this.grid = null
    }
    this.pathLines = null
    this.pathPoints = null
    this.marker = null
    this.bounds.makeEmpty()
    this.render()
  }

  clearReference() {
    if (!this.reference) return
    this.scene.remove(this.reference)
    disposeObject(this.reference)
    this.reference = undefined
    this.referenceMaterials.clear()
    this.render()
  }

  showReference(root: Object3D, visible: boolean, opacity: number) {
    this.clearReference()
    this.preparePointMaterials(root)
    this.reference = new Group()
    // The reference shares the G-code display convention while keeping its source coordinates.
    this.reference.scale.y = -1
    const alignment = new Group()
    alignment.add(root)
    this.reference.add(alignment)
    root.traverse((object) => {
      const material = (object as Mesh).material
      if (!material) return
      for (const item of Array.isArray(material) ? material : [material]) {
        this.referenceMaterials.set(item, { opacity: item.opacity, transparent: item.transparent, depthWrite: item.depthWrite })
      }
    })
    this.scene.add(this.reference)
    this.setReferenceDisplay(visible, opacity)
  }

  setReferenceDisplay(visible: boolean, opacity: number) {
    if (!this.reference) return
    this.reference.visible = visible && opacity > 0
    for (const [material, original] of this.referenceMaterials) {
      const transparent = original.transparent || opacity < 1
      if (material.transparent !== transparent) material.needsUpdate = true
      material.transparent = transparent
      if (material instanceof PointsMaterial) material.alphaToCoverage = this.antialias && !transparent
      material.opacity = original.opacity * opacity
      material.depthWrite = opacity === 1 && original.depthWrite
    }
    this.render()
  }

  setReferenceTransform(position: XYZ, degrees: XYZ) {
    const root = this.reference?.children[0]
    if (!root) return
    root.position.set(...position)
    root.rotation.set(...degrees.map(value => value * Math.PI / 180) as XYZ)
    root.updateMatrixWorld(true)
    this.render()
  }

  setPathFilter(visible: Float32Array) {
    for (const object of [this.pathLines, this.pathPoints]) {
      if (!object) continue
      const attribute = object.geometry.getAttribute('entryVisible')
      if (attribute instanceof BufferAttribute && attribute.count === visible.length) {
        attribute.array.set(visible); attribute.needsUpdate = true
      } else object.geometry.setAttribute('entryVisible', new BufferAttribute(visible, 1))
    }
    this.render()
  }

  setPathVisible(visible: boolean) {
    if (this.content) this.content.visible = visible
    this.inspection.visible = visible
    this.render()
  }

  private show(object: Object3D, mode: ViewMode, bounds: Box3, gridZ: number, keepReference = false) {
    this.clear(keepReference)
    this.content = object
    this.bounds = bounds
    this.scene.add(object)
    const size = bounds.isEmpty() ? 100 : Math.max(1, bounds.getSize(new Vector3()).length())
    const spacing = 10 ** Math.floor(Math.log10(size / 8))
    this.grid = new GridHelper(spacing * 24, 24, 0x415262, 0x293745)
    this.grid.rotation.x = Math.PI / 2
    const center = bounds.isEmpty() ? new Vector3() : bounds.getCenter(new Vector3())
    this.grid.position.set(Math.round(center.x / spacing) * spacing, Math.round(center.y / spacing) * spacing, gridZ - spacing * 0.005)
    this.scene.add(this.grid)
    this.setMode(mode)
  }

  showModel(root: Object3D, slice: ReturnType<typeof pointSliceUniforms>) {
    this.preparePointMaterials(root)
    const bounds = new Box3().setFromObject(root)
    this.show(root, 'orbit', bounds, bounds.min.z)
    this.slice = slice
    let start = 0
    const seenGeometry = new Set<BufferGeometry>()
    root.traverseVisible((object) => {
      if (!(object instanceof Points)) return
      const count = object.geometry.getAttribute('position')?.count ?? 0
      if (!count) return
      if (seenGeometry.has(object.geometry)) {
        // Shared positions may be instanced at different transforms; their ROI masks differ.
        const geometry = new BufferGeometry()
        for (const name of Object.keys(object.geometry.attributes)) geometry.setAttribute(name, object.geometry.getAttribute(name))
        geometry.setIndex(object.geometry.index)
        geometry.boundingBox = object.geometry.boundingBox?.clone() ?? null
        geometry.boundingSphere = object.geometry.boundingSphere?.clone() ?? null
        geometry.setDrawRange(object.geometry.drawRange.start, object.geometry.drawRange.count)
        object.geometry = geometry
      }
      seenGeometry.add(object.geometry)
      const mask = new Uint8Array(count).fill(1)
      object.geometry.setAttribute('regionVisible', new BufferAttribute(mask, 1))
      this.pointRegionMasks.push(mask)
      const material = new ShaderMaterial({
        glslVersion: GLSL3,
        uniforms: { firstPoint: { value: start + 1 }, pointSize: this.pointSize, ...slice },
        vertexShader: `
          ${pointSliceGLSL}
          uniform int firstPoint;
          uniform float pointSize;
          in float regionVisible;
          flat out float visibleRegion;
          flat out int entry;
          flat out float sliceClipped;
          void main() {
            entry = gl_VertexID + firstPoint;
            visibleRegion = regionVisible;
            sliceClipped = outsidePointSlice((modelMatrix * vec4(position, 1.0)).z);
            gl_PointSize = max(3.0, pointSize);
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: `
          ${pointCircleGLSL}
          flat in int entry;
          flat in float visibleRegion;
          flat in float sliceClipped;
          out vec4 pickColor;
          void main() {
            if (pointRadius() > 0.5) discard;
            if (visibleRegion < 0.5) discard;
            if (sliceClipped > 0.5) discard;
            pickColor = vec4(float(entry & 255), float((entry >> 8) & 255), float((entry >> 16) & 255), 255.0) / 255.0;
          }`,
      })
      const proxy = new Points(object.geometry, material)
      proxy.matrixAutoUpdate = false
      proxy.matrix.copy(object.matrixWorld)
      this.pickScene.add(proxy)
      this.modelPickRanges.push({ start, end: start + count, object })
      start += count
    })
  }

  pointCloudInfo(): PointCloudInfo | null {
    if (!this.modelPickRanges.length) return null
    const bounds = new Box3()
    let count = 0
    for (const range of this.modelPickRanges) {
      bounds.expandByObject(range.object)
      count += range.end - range.start
    }
    return bounds.isEmpty() ? null : { count, bounds: { min: bounds.min.toArray(), max: bounds.max.toArray() } }
  }

  private pointSources(): PointRegionSource[] {
    this.content?.updateMatrixWorld(true)
    return this.modelPickRanges.map(({ object, start, end }) => {
      const position = object.geometry.getAttribute('position')
      const color = object.geometry.getAttribute('color')
      const matrix = object.matrixWorld.elements.slice()
      const indices = object.geometry.index
      const draw = object.geometry.drawRange
      let drawn: Uint8Array | undefined
      if (indices || draw.start || Number.isFinite(draw.count)) {
        drawn = new Uint8Array(position.count)
        const count = indices?.count ?? position.count
        for (let i = Math.max(0, draw.start); i < Math.min(count, draw.start + draw.count); i++) drawn[indices?.getX(i) ?? i] = 1
      }
      const srgb = (value: number) => Math.round(255 * Math.max(0, Math.min(1,
        value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055)))
      return {
        count: end - start,
        readPosition(index: number, target: XYZ) {
          if (drawn && !drawn[index]) { target[0] = NaN; target[1] = target[2] = 0; return }
          const x = position.getX(index), y = position.getY(index), z = position.getZ(index)
          target[0] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12]
          target[1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13]
          target[2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14]
        },
        readColor: color ? (index: number, target: XYZ) => {
          target[0] = srgb(color.getX(index)); target[1] = srgb(color.getY(index)); target[2] = srgb(color.getZ(index))
        } : undefined,
      }
    })
  }

  private currentPointSlice(): PointHeight | null {
    const { x, y } = this.slice.pointSlice.value
    return x <= y ? [x, y] : null
  }

  private commitPointRegion(masks: Uint8Array[], box: PointBounds | null, selection?: Uint8Array[]) {
    this.pointRegionMasks = masks
    this.pointRegionBox = box ? { min: [...box.min], max: [...box.max] } : null
    this.pointRegionSelection = selection
    this.modelPickRanges.forEach(({ object }, index) => {
      const attribute = object.geometry.getAttribute('regionVisible') as BufferAttribute
      attribute.array.set(masks[index]); attribute.needsUpdate = true
    })
    if (this.pointRegionHelper) {
      this.scene.remove(this.pointRegionHelper)
      disposeObject(this.pointRegionHelper)
      this.pointRegionHelper = undefined
    }
    if (box) {
      this.pointRegionHelper = new Box3Helper(new Box3(new Vector3(...box.min), new Vector3(...box.max)), 0x60a5fa)
      this.scene.add(this.pointRegionHelper)
    }
    this.showInspection([])
    this.render()
  }

  async filterPointCloud(box: PointBounds | null, signal?: AbortSignal,
    progress?: (processed: number, total: number) => void): Promise<PointRegionStats> {
    const generation = this.pointRegionGeneration, operation = ++this.pointRegionOperation
    const result = await computePointRegion(this.pointSources(), { box, selection: this.pointRegionSelection,
      slice: this.currentPointSlice(), signal, progress })
    signal?.throwIfAborted()
    if (generation !== this.pointRegionGeneration || operation !== this.pointRegionOperation) throw new DOMException('点云操作已取消。', 'AbortError')
    this.commitPointRegion(result.masks, box, this.pointRegionSelection)
    return result.stats
  }

  async selectPointCloudRegion(from: [number, number], to: [number, number], keep: 'inside' | 'outside',
    signal?: AbortSignal, progress?: (processed: number, total: number) => void): Promise<PointRegionStats> {
    const generation = this.pointRegionGeneration, operation = ++this.pointRegionOperation
    const rect = this.host.getBoundingClientRect()
    this.camera.updateMatrixWorld(true)
    const projection = new Matrix4().multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse).elements.slice()
    const result = await computePointRegion(this.pointSources(), { box: this.pointRegionBox,
      selection: this.pointRegionMasks, slice: this.currentPointSlice(), signal, progress,
      screen: { projection, width: rect.width, height: rect.height,
        from: [from[0] - rect.left, from[1] - rect.top], to: [to[0] - rect.left, to[1] - rect.top], keep } })
    signal?.throwIfAborted()
    if (generation !== this.pointRegionGeneration || operation !== this.pointRegionOperation) throw new DOMException('点云操作已取消。', 'AbortError')
    this.commitPointRegion(result.masks, this.pointRegionBox, result.masks)
    return result.stats
  }

  async resetPointCloudRegion(signal?: AbortSignal): Promise<PointRegionStats> {
    const generation = this.pointRegionGeneration, operation = ++this.pointRegionOperation
    const result = await computePointRegion(this.pointSources(), { slice: this.currentPointSlice(), signal })
    signal?.throwIfAborted()
    if (generation !== this.pointRegionGeneration || operation !== this.pointRegionOperation) throw new DOMException('点云操作已取消。', 'AbortError')
    this.commitPointRegion(result.masks, null)
    return result.stats
  }

  async pointCloudStats(signal?: AbortSignal): Promise<PointRegionStats> {
    const result = await inspectPointRegion(this.pointSources(), this.pointRegionMasks, this.currentPointSlice(), signal)
    return { ...result, cropped: !!this.pointRegionBox, isolated: !!this.pointRegionSelection }
  }

  async exportPointCloud(format: 'ply' | 'xyz', signal?: AbortSignal): Promise<Blob> {
    const generation = this.pointRegionGeneration
    const result = await exportPointRegion(this.pointSources(), this.pointRegionMasks, format, this.currentPointSlice(), signal)
    if (generation !== this.pointRegionGeneration) throw new DOMException('点云操作已取消。', 'AbortError')
    return result
  }

  private preparePointMaterials(root: Object3D) {
    root.traverse((object) => {
      if (!(object instanceof Points)) return
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        if (!(material instanceof PointsMaterial)) continue
        // Keep opaque point depth with MSAA; blend the feathered edge on fallback contexts.
        material.alphaToCoverage = this.antialias && !material.transparent
        if (!this.antialias) material.transparent = true
        material.needsUpdate = true
      }
    })
  }

  showPath(source: PathData, keepReference = false) {
    const path = source.display ? { ...source, ...source.display } : source
    const group = new Group()
    // Match LDS: program X goes right and program Y goes down in the top view.
    group.scale.y = -1
    group.updateMatrix()
    const bounds = path.bounds ? new Box3(new Vector3(...path.bounds.min), new Vector3(...path.bounds.max)) : new Box3()
    const minZ = path.bounds?.min[2] ?? 0
    this.show(group, path.pointMode ? 'orbit' : 'top', bounds.clone().applyMatrix4(group.matrix), path.pointMode ? minZ : Math.min(0, minZ), keepReference)
    if (!path.kinds.length) return

    const total = pathLength(source)
    const geometry = new BufferGeometry()
    geometry.setAttribute('position', new BufferAttribute(path.positions, 3))
    geometry.boundingBox = bounds
    const route = new Float32Array(path.kinds.length * 2)
    const styles = new Uint8Array(route.length)
    const strengths = new Uint8Array(route.length)
    let pointCount = 0
    let lineCount = 0
    if (path.pointMode) {
      for (const kind of path.kinds) {
        if (kind === pulse) pointCount++
        else lineCount++
      }
    }
    const pointIndices = new Uint32Array(pointCount)
    const lineIndices = path.pointMode ? new Uint32Array(lineCount * 2) : null
    let pointOffset = 0
    let lineOffset = 0
    let minPointZ = Infinity
    let maxPointZ = -Infinity
    let maxPower = 1
    for (const power of path.powers) maxPower = Math.max(maxPower, power)
    for (let index = 0; index < path.kinds.length; index++) {
      const kind = path.kinds[index]
      const vertex = index * 2
      const style = kind === pulse ? 3 : kind === engraving ? 2 : kind === rapid ? 0 : 1
      const strength = Math.round(path.powers[index] / maxPower * 255)
      styles[vertex] = styles[vertex + 1] = style
      strengths[vertex] = strengths[vertex + 1] = strength
      route[vertex] = (source.display?.starts[index] ?? path.distances[index - 1] ?? 0) / total
      route[vertex + 1] = path.distances[index] / total
      if (kind === pulse) {
        pointIndices[pointOffset++] = vertex + 1
        const z = path.positions[(vertex + 1) * 3 + 2]
        minPointZ = Math.min(minPointZ, z)
        maxPointZ = Math.max(maxPointZ, z)
      } else if (lineIndices) {
        lineIndices[lineOffset++] = vertex
        lineIndices[lineOffset++] = vertex + 1
      }
    }
    geometry.setAttribute('segmentStyle', new BufferAttribute(styles, 1))
    geometry.setAttribute('strength', new BufferAttribute(strengths, 1, true))
    geometry.setAttribute('route', new BufferAttribute(route, 1))
    geometry.setAttribute('entryVisible', new BufferAttribute(new Float32Array(route.length).fill(1), 1))
    const height: PointHeight | null = pointCount ? [minPointZ, maxPointZ] : null
    this.pathPointUniforms = pointUniforms(height ?? undefined)
    this.slice = pointSliceUniforms()
    const material = new ShaderMaterial({
      alphaToCoverage: this.antialias,
      transparent: !this.antialias,
      uniforms: { cursor: { value: -1 }, hideTravel: { value: false }, grayscale: { value: false }, pointSize: this.pointPixelSize, ...this.pathPointUniforms, ...this.slice },
      vertexShader: `
        ${pointColorGLSL}
        ${pointSliceGLSL}
        uniform bool grayscale;
        uniform float pointSize;
        attribute float segmentStyle;
        attribute float strength;
        attribute float route;
        attribute float entryVisible;
        varying float visibleEntry;
        varying vec3 lineTint;
        varying float lineRoute;
        varying float lineMoving;
        varying float isPoint;
        varying float sliceClipped;
        void main() {
          if (segmentStyle < 0.5) {
            lineTint = vec3(244.0, 141.0, 103.0) / 255.0;
          } else if (segmentStyle < 1.5) {
            lineTint = vec3(147.0, 164.0, 192.0) / 255.0;
          } else if (segmentStyle > 2.5 && pointAppearance != 0) {
            lineTint = previewPointColor(position.z);
          } else if (grayscale) {
            lineTint = vec3(mix(76.0, 255.0, strength) / 255.0);
          } else {
            lineTint = mix(vec3(78.0, 216.0, 187.0), vec3(171.0, 255.0, 228.0), strength) / 255.0;
          }
          lineRoute = route;
          visibleEntry = entryVisible;
          lineMoving = segmentStyle < 1.5 ? 1.0 : 0.0;
          isPoint = segmentStyle > 2.5 ? 1.0 : 0.0;
          sliceClipped = segmentStyle > 2.5 ? outsidePointSlice(position.z) : 0.0;
          gl_PointSize = pointSize;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        ${pointCircleGLSL}
        uniform float cursor;
        uniform bool hideTravel;
        varying vec3 lineTint;
        varying float lineRoute;
        varying float visibleEntry;
        varying float lineMoving;
        varying float isPoint;
        varying float sliceClipped;
        void main() {
          float coverage = 1.0;
          if (visibleEntry < 0.5) discard;
          if (isPoint > 0.5) coverage = pointCoverage();
          if (sliceClipped > 0.5) discard;
          if (hideTravel && lineMoving > 0.5) discard;
          if (cursor >= 0.0 && lineRoute > cursor) discard;
          gl_FragColor = vec4(lineTint, coverage);
        }`,
    })
    if (lineIndices) geometry.setIndex(new BufferAttribute(lineIndices, 1))
    if (!lineIndices || lineIndices.length) {
      this.pathLines = new LineSegments(geometry, material)
      group.add(this.pathLines)
    }
    if (pointIndices.length) {
      const points = new BufferGeometry()
      for (const [name, attribute] of Object.entries(geometry.attributes)) points.setAttribute(name, attribute)
      points.boundingBox = bounds
      points.setIndex(new BufferAttribute(pointIndices, 1))
      this.pathPoints = new Points(points, material)
      group.add(this.pathPoints)
    }
    this.pickMaterial = new ShaderMaterial({
      glslVersion: GLSL3,
      uniforms: { cursor: material.uniforms.cursor, hideTravel: material.uniforms.hideTravel, pointSize: this.pointSize, ...this.slice },
      vertexShader: `
        ${pointSliceGLSL}
        uniform float pointSize;
        in float route;
        in float entryVisible;
        flat out float visibleEntry;
        in float segmentStyle;
        flat out int entry;
        flat out float style;
        flat out float sliceClipped;
        out float distanceAlongPath;
        void main() {
          entry = gl_VertexID / 2 + 1;
          visibleEntry = entryVisible;
          style = segmentStyle;
          sliceClipped = segmentStyle > 2.5 ? outsidePointSlice(position.z) : 0.0;
          distanceAlongPath = route;
          gl_PointSize = pointSize;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: `
        ${pointCircleGLSL}
        uniform float cursor;
        uniform bool hideTravel;
        flat in int entry;
        flat in float visibleEntry;
        flat in float style;
        flat in float sliceClipped;
        in float distanceAlongPath;
        out vec4 pickColor;
        void main() {
          if (style > 2.5 && pointRadius() > 0.5) discard;
          if (visibleEntry < 0.5) discard;
          if (sliceClipped > 0.5) discard;
          if ((hideTravel && style < 1.5) || (cursor >= 0.0 && distanceAlongPath > cursor)) discard;
          pickColor = vec4(float(entry & 255), float((entry >> 8) & 255), float((entry >> 16) & 255), 255.0) / 255.0;
        }`,
    })
    const pickGroup = new Group()
    pickGroup.scale.y = group.scale.y
    if (this.pathLines) {
      this.pickLines = new LineSegments(geometry, this.pickMaterial)
      pickGroup.add(this.pickLines)
    }
    if (this.pathPoints) pickGroup.add(new Points(this.pathPoints.geometry, this.pickMaterial))
    this.pickScene.add(pickGroup)
    this.marker = new Mesh(new SphereGeometry(1, 16, 12), new MeshBasicMaterial({ color: 0xffefae, depthTest: false, depthWrite: false }))
    this.marker.renderOrder = 1
    group.add(this.marker)
    this.cameraChanged()
    return height
  }

  pickPath(clientX: number, clientY: number, pointsOnly = false) {
    if (!this.pickMaterial || !this.content?.visible) return null
    return this.pickIndex(clientX, clientY, pointsOnly)
  }

  pickModelPoint(clientX: number, clientY: number): XYZ | null {
    if (!this.modelPickRanges.length) return null
    const index = this.pickIndex(clientX, clientY)
    if (index === null) return null
    const range = this.modelPickRanges.find(item => index >= item.start && index < item.end)
    if (!range) return null
    const vertex = new Vector3().fromBufferAttribute(range.object.geometry.getAttribute('position'), index - range.start)
    return vertex.applyMatrix4(range.object.matrixWorld).toArray()
  }

  private pickIndex(clientX: number, clientY: number, pointsOnly = false) {
    if (this.renderer.getContext().isContextLost()) return null
    const rect = this.renderer.domElement.getBoundingClientRect()
    const x = Math.floor(clientX - rect.left)
    const y = Math.floor(clientY - rect.top)
    const width = Math.round(rect.width)
    const height = Math.round(rect.height)
    if (x < 0 || y < 0 || x >= width || y >= height) return null
    const size = 9
    const center = (size - 1) / 2
    const camera = this.camera.clone()
    camera.setViewOffset(width, height, x - center, y - center, size, size)
    this.pickTarget ??= new WebGLRenderTarget(size, size)
    const previous = this.renderer.getRenderTarget()
    if (pointsOnly && this.pickLines) this.pickLines.visible = false
    try {
      this.renderer.setRenderTarget(this.pickTarget)
      this.renderer.render(this.pickScene, camera)
      this.renderer.readRenderTargetPixels(this.pickTarget, 0, 0, size, size, this.pickPixels)
    } finally {
      if (pointsOnly && this.pickLines) this.pickLines.visible = true
      this.renderer.setRenderTarget(previous)
    }
    let closest = Infinity
    let result = null
    for (let row = 0; row < size; row++) {
      for (let column = 0; column < size; column++) {
        const offset = (row * size + column) * 4
        const entry = this.pickPixels[offset] | (this.pickPixels[offset + 1] << 8) | (this.pickPixels[offset + 2] << 16)
        const distance = (row - center) ** 2 + (column - center) ** 2
        if (entry && distance < closest) {
          closest = distance
          result = entry - 1
        }
      }
    }
    return result
  }

  showInspection(points: XYZ[]) {
    disposeObject(this.inspection)
    this.inspection.clear()
    this.inspectionMarkers.length = 0
    const geometry = points.length ? new SphereGeometry(1, 24, 16) : undefined
    const outlineMaterial = points.length ? new MeshBasicMaterial({ color: 0x101922, depthTest: false, depthWrite: false }) : undefined
    points.forEach((point, index) => {
      const marker = new Group()
      const outline = new Mesh(geometry!, outlineMaterial!)
      const center = new Mesh(geometry!, new MeshBasicMaterial({
        color: index === 0 ? 0x7be7c9 : 0xffb45e, depthTest: false, depthWrite: false,
      }))
      // 8 px outer diameter, with a 1 px outline and a 6 px colored center.
      center.scale.setScalar(0.75)
      outline.renderOrder = 3
      center.renderOrder = 4
      marker.add(outline, center)
      marker.position.set(...point)
      this.inspectionMarkers.push(marker)
      this.inspection.add(marker)
    })
    if (points.length === 2) {
      const geometry = new BufferGeometry().setFromPoints(points.map(point => new Vector3(...point)))
      const segment = new LineSegments(geometry, new LineBasicMaterial({ color: 0xf4f7ff, depthTest: false, depthWrite: false }))
      segment.renderOrder = 2
      this.inspection.add(segment)
    }
    this.render()
  }

  setRotationCenter(position: XYZ) {
    const center = new Vector3(...position)
    this.camera.position.add(center.clone().sub(this.controls.target))
    this.controls.target.copy(center)
    this.mode = 'orbit'
    this.controls.enableRotate = true
    this.controls.update()
    this.cameraChanged()
  }

  setCursor(position: XYZ | null, progress: { ratio: number; segments: number; completed: number } | null, reveal = false) {
    this.hasCursor = !!position
    const material = (this.pathLines ?? this.pathPoints)?.material
    if (material) material.uniforms.cursor.value = progress?.ratio ?? -1
    // Clip the active line in the shader and show each pulse only once it completes.
    if (this.pathLines) drawThrough(this.pathLines.geometry, progress ? progress.segments * 2 : Infinity)
    if (this.pathPoints) drawThrough(this.pathPoints.geometry, progress ? progress.completed * 2 : Infinity)
    if (this.marker) {
      if (position) {
        this.marker.position.set(...position)
      }
      this.updateCursorVisibility()
      if (position && reveal && this.marker.visible) {
        const world = this.marker.getWorldPosition(new Vector3())
        this.camera.updateMatrixWorld()
        const screen = world.clone().project(this.camera)
        if (Math.abs(screen.x) > 0.95 || Math.abs(screen.y) > 0.95) {
          this.camera.position.add(world.clone().sub(this.controls.target))
          this.controls.target.copy(world)
          this.controls.update()
        }
      }
    }
    this.render()
  }

  setHideTravel(hidden: boolean) {
    const material = (this.pathLines ?? this.pathPoints)?.material
    if (material) material.uniforms.hideTravel.value = hidden
    this.render()
  }

  setGrayscale(enabled: boolean) {
    const material = (this.pathLines ?? this.pathPoints)?.material
    if (material) material.uniforms.grayscale.value = enabled
    this.render()
  }

  setPointAppearance(mode: PointAppearance, color: string) {
    updatePointUniforms(this.pathPointUniforms, mode, color)
    this.render()
  }

  setPointSize(size: number) {
    this.pointSize.value = size
    // Display shaders use device pixels; the picking target uses CSS pixels.
    this.pointPixelSize.value = size * this.renderer.getPixelRatio()
    this.render()
  }

  setPointSlice(range: PointHeight | null) {
    this.slice.pointSlice.value.set(range?.[0] ?? 1, range?.[1] ?? 0)
    this.updateCursorVisibility()
    this.render()
  }

  private updateCursorVisibility() {
    if (!this.marker) return
    const { x: min, y: max } = this.slice.pointSlice.value
    const z = this.marker.position.z
    this.marker.visible = this.hasCursor && (min > max || (z >= min && z <= max))
  }

  refresh() {
    this.render()
  }

  dispose() {
    this.clear()
    cancelAnimationFrame(this.frame)
    this.observer.disconnect()
    this.controls.dispose()
    this.pickTarget?.dispose()
    this.renderer.domElement.removeEventListener('webglcontextlost', this.contextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.contextRestored)
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}
