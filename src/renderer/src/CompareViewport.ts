import {
  Box3, BufferAttribute, BufferGeometry, Color, Group, LineSegments, OrthographicCamera,
  Points, Scene, ShaderMaterial, Vector3, WebGLRenderer,
} from 'three'
import type { XYZ } from '../../shared/gcode'
import type { ComparisonGeometry } from '../../shared/pathComparison'
import type { InteractionSensitivity } from '../../shared/interactionSettings'
import { FreeViewControls } from './FreeViewControls'
import { pointCircleGLSL } from './pointAppearance'

export interface CompareCameraState { position: XYZ; up: XYZ; target: XYZ; zoom: number; span: number; mode: 'top' | 'orbit' }
export type CompareBounds = { min: XYZ; max: XYZ } | null

/** A small, disposable comparison viewport. Both views use the same fit bounds,
 * and exchange full camera poses under a guarded caller, never cumulative deltas.
 */
export class CompareViewport {
  private readonly scene = new Scene()
  private readonly camera = new OrthographicCamera(-1, 1, 1, -1, 0.001, 100_000)
  private readonly renderer: WebGLRenderer
  private readonly controls: FreeViewControls
  private readonly observer: ResizeObserver
  private readonly content = new Group()
  private materials: ShaderMaterial[] = []
  private geometries: BufferGeometry[] = []
  private frame = 0
  private quiet = false
  private disposed = false
  private span = 100
  private mode: 'top' | 'orbit' = 'top'

  constructor(private readonly host: HTMLElement, private readonly onCamera: (state: CompareCameraState) => void,
    private readonly onError: (message: string) => void) {
    let renderer: WebGLRenderer | undefined
    for (const antialias of [true, false]) {
      try { renderer = new WebGLRenderer({ antialias, powerPreference: 'low-power' }); break }
      catch { /* Retry without multisampling on constrained graphics drivers. */ }
    }
    if (!renderer) throw new Error('无法初始化对比视口的 WebGL，请关闭其他三维窗口后重试。')
    this.renderer = renderer
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.scene.background = new Color('#101922')
    this.content.scale.y = -1 // The same program-coordinate convention as the primary G-code viewport.
    this.scene.add(this.content)
    host.append(this.renderer.domElement)
    this.renderer.domElement.addEventListener('webglcontextlost', this.contextLost)
    this.renderer.domElement.addEventListener('webglcontextrestored', this.contextRestored)
    this.camera.position.set(0, -200, 150); this.camera.up.set(0, 0, 1)
    this.controls = new FreeViewControls(this.camera, this.renderer.domElement)
    this.controls.addEventListener('change', this.changed)
    this.observer = new ResizeObserver(() => this.resize())
    this.observer.observe(host)
    this.resize()
  }
  private contextLost = (event: Event) => { event.preventDefault(); this.onError('对比视口图形资源暂不可用，可关闭对比后重新打开。') }
  private contextRestored = () => this.render()
  private changed = () => { this.render(); if (!this.quiet) this.onCamera(this.state()) }
  private render() {
    if (this.disposed || this.frame) return
    this.frame = requestAnimationFrame(() => {
      this.frame = 0
      if (!this.disposed && !this.renderer.getContext().isContextLost()) this.renderer.render(this.scene, this.camera)
    })
  }
  private resize() {
    if (this.disposed) return
    const width = Math.max(1, this.host.clientWidth), height = Math.max(1, this.host.clientHeight), aspect = width / height
    const x = this.span / 2 * Math.max(1, aspect), y = this.span / 2 * Math.max(1, 1 / aspect)
    Object.assign(this.camera, { left: -x, right: x, top: y, bottom: -y })
    this.camera.updateProjectionMatrix(); this.renderer.setSize(width, height); this.controls.handleResize(); this.render()
  }
  setSensitivity(value: InteractionSensitivity) {
    this.controls.rotationSensitivity = value.rotationSensitivity
    this.controls.zoomSensitivity = value.zoomSensitivity
  }
  state(): CompareCameraState {
    return { position: this.camera.position.toArray() as XYZ, up: this.camera.up.toArray() as XYZ,
      target: this.controls.target.toArray() as XYZ, zoom: this.camera.zoom, span: this.span, mode: this.mode }
  }
  restore(state: CompareCameraState) {
    this.quiet = true
    try {
      this.span = state.span; this.mode = state.mode
      this.camera.position.set(...state.position); this.camera.up.set(...state.up)
      this.camera.zoom = state.zoom; this.camera.near = this.span * 0.0001; this.camera.far = this.span * 500
      this.controls.target.set(...state.target); this.controls.enableRotate = state.mode === 'orbit'
      this.controls.update(); this.resize()
    } finally { this.quiet = false }
  }
  fit(bounds: CompareBounds, mode: 'top' | 'orbit' = this.mode) {
    const box = bounds ? new Box3(new Vector3(bounds.min[0], -bounds.max[1], bounds.min[2]),
      new Vector3(bounds.max[0], -bounds.min[1], bounds.max[2])) : new Box3()
    const center = box.isEmpty() ? new Vector3() : box.getCenter(new Vector3())
    this.span = Math.max(box.isEmpty() ? 100 : box.getSize(new Vector3()).length() * 1.16, 0.01)
    const offset = mode === 'top' ? new Vector3(0, 0, 1) : new Vector3(0.8, -1, 0.85).normalize()
    this.restore({ position: center.addScaledVector(offset, this.span * 2).toArray() as XYZ,
      target: (box.isEmpty() ? new Vector3() : box.getCenter(new Vector3())).toArray() as XYZ,
      up: mode === 'top' ? [0, 1, 0] : [0, 0, 1], zoom: 1, span: this.span, mode })
  }
  clear() {
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    this.geometries = []; this.materials = []; this.content.clear(); this.render()
  }
  show(data: ComparisonGeometry, side: 'a' | 'b', onlyDifferences: boolean) {
    this.clear()
    const common = new Float32Array(data.kinds.length * 2), lineIndices: number[] = [], pointIndices: number[] = []
    for (let i = 0; i < data.kinds.length; i++) {
      common[i * 2] = common[i * 2 + 1] = data.common[i]
      if (data.kinds[i] === 3) pointIndices.push(i * 2 + 1)
      else lineIndices.push(i * 2, i * 2 + 1)
    }
    const position = new BufferAttribute(data.positions, 3), shared = new BufferAttribute(common, 1)
    for (const [point, indices] of [[false, lineIndices], [true, pointIndices]] as const) {
      if (!indices.length) continue
      const geometry = new BufferGeometry()
      geometry.setAttribute('position', position); geometry.setAttribute('commonEntry', shared)
      geometry.setIndex(indices)
      const material = new ShaderMaterial({
        uniforms: { onlyDifferences: { value: onlyDifferences }, isPoint: { value: point },
          uniqueColor: { value: new Color(side === 'a' ? '#ff7169' : '#65e1aa') },
          commonColor: { value: new Color('#8197a8') }, pointSize: { value: 3 * this.renderer.getPixelRatio() } },
        vertexShader: `attribute float commonEntry; varying float sharedEntry; uniform float pointSize;
          void main(){sharedEntry=commonEntry;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);gl_PointSize=pointSize;}`,
        fragmentShader: `${pointCircleGLSL}
          uniform bool onlyDifferences; uniform bool isPoint; uniform vec3 uniqueColor; uniform vec3 commonColor;
          varying float sharedEntry;
          void main(){if(onlyDifferences && sharedEntry>0.5)discard;
            float coverage=isPoint?pointCoverage():1.0;
            gl_FragColor=vec4(sharedEntry>0.5?commonColor:uniqueColor,coverage);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
        transparent: true, depthWrite: false,
      })
      this.content.add(point ? new Points(geometry, material) : new LineSegments(geometry, material))
      this.geometries.push(geometry); this.materials.push(material)
    }
    this.render()
  }
  onlyDifferences(value: boolean) { for (const material of this.materials) material.uniforms.onlyDifferences.value = value; this.render() }
  dispose() {
    if (this.disposed) return
    this.disposed = true
    if (this.frame) cancelAnimationFrame(this.frame)
    this.observer.disconnect(); this.controls.dispose()
    this.renderer.domElement.removeEventListener('webglcontextlost', this.contextLost)
    this.renderer.domElement.removeEventListener('webglcontextrestored', this.contextRestored)
    for (const geometry of this.geometries) geometry.dispose()
    for (const material of this.materials) material.dispose()
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.renderer.domElement.remove()
  }
}
