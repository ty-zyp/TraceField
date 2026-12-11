import { EventDispatcher, OrthographicCamera, Quaternion, Vector2, Vector3 } from 'three'
import { TrackballControls } from 'three/addons/controls/TrackballControls.js'
import { isInteractionSensitivity } from '../../shared/interactionSettings'

interface ZoomAnchor { cursor: Vector2; world: Vector3; zoom: number }
interface RotationGesture { pointerId: number; previous: Vector2; yawDirection: number }

/** Turntable rotation without polar stops, retaining orthographic cursor zoom. */
export class FreeViewControls extends EventDispatcher<{ change: {} }> {
  readonly target = new Vector3()
  zoomToCursor = true
  private inner!: TrackballControls
  private readonly host: HTMLElement
  private readonly initialTouchAction: string
  private readonly captures = new Set<number>()
  private readonly lastPosition = new Vector3(NaN, NaN, NaN)
  private readonly lastTarget = new Vector3(NaN, NaN, NaN)
  private readonly lastQuaternion = new Quaternion()
  private lastZoom = NaN
  private anchor?: ZoomAnchor
  private rotationGesture?: RotationGesture
  private yawDirection = 1
  private active = true
  private rotate = true
  private disposed = false
  private rotationScale = 1
  private zoomScale = 1

  constructor(private readonly camera: OrthographicCamera, private readonly canvas: HTMLElement) {
    super()
    this.host = canvas.parentElement ?? canvas
    this.initialTouchAction = canvas.style.touchAction
    this.rebuild()
    this.host.addEventListener('pointermove', this.pointerMoved)
    this.canvas.addEventListener('pointerdown', this.pointerDown, true)
    this.canvas.addEventListener('pointerup', this.pointerUp, true)
    this.canvas.addEventListener('pointercancel', this.pointerCancelled, true)
    this.canvas.addEventListener('lostpointercapture', this.pointerCaptureLost, true)
    this.canvas.addEventListener('wheel', this.wheelStarting, { capture: true, passive: false })
    window.addEventListener('blur', this.inputBlurred)
  }

  get enabled() { return this.active }
  get rotationSensitivity() { return this.rotationScale }
  set rotationSensitivity(value: number) { if (isInteractionSensitivity(value)) this.rotationScale = value }
  get zoomSensitivity() { return this.zoomScale }
  set zoomSensitivity(value: number) { if (isInteractionSensitivity(value)) this.zoomScale = value }

  set enabled(value: boolean) {
    if (this.active === value || this.disposed) return
    this.active = value
    this.rebuild()
  }

  get enableRotate() { return this.rotate }
  set enableRotate(value: boolean) {
    if (this.rotate === value || this.disposed) return
    this.rotate = value
    this.rebuild()
  }

  private releaseCaptures() {
    for (const id of this.captures) {
      try { if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id) }
      catch { /* A cancelled pointer may already have been released by the browser. */ }
    }
    this.captures.clear()
  }

  private rebuild() {
    this.anchor = undefined
    this.rotationGesture = undefined
    this.releaseCaptures()
    if (this.inner) {
      this.inner.removeEventListener('start', this.started)
      this.inner.removeEventListener('end', this.ended)
      this.inner.dispose()
    }
    const controls = new TrackballControls(this.camera, null)
    controls.target = this.target
    controls.staticMoving = true
    controls.keys = ['', '', '']
    controls.enabled = this.active
    // Use Trackball only for its existing pan/pinch/wheel handling. Rotation is
    // a world-Z yaw and screen-right pitch, so combined drags retain a stable horizon.
    controls.noRotate = true
    // Keep pinch/wheel arithmetic finite at the extremes of orthographic zoom.
    controls.minZoom = 0.000001
    controls.maxZoom = 1_000_000
    controls.connect(this.canvas)
    controls.handleResize()
    controls.addEventListener('start', this.started)
    controls.addEventListener('end', this.ended)
    this.inner = controls
    this.update()
  }

  private pointerDown = (event: PointerEvent) => {
    if (!this.active || this.disposed) return
    this.handleResize()
    this.captures.add(event.pointerId)
    this.rotationGesture = undefined
    if (this.rotate && this.captures.size === 1 && (event.pointerType === 'touch' || event.button === 0)) {
      this.startRotation(event)
    }
  }
  private pointerUp = (event: PointerEvent) => {
    if (!this.captures.has(event.pointerId)) return
    if (this.active && this.rotate && this.captures.size === 1) this.rotatePointer(event)
    this.captures.delete(event.pointerId)
    // A remaining finger starts with a fresh baseline on its next move.
    this.rotationGesture = undefined
    this.update()
  }
  private pointerCancelled = (event: PointerEvent) => {
    // Discard all pending gestures, including remaining fingers in a cancelled pinch.
    if (this.disposed) return
    if (this.captures.has(event.pointerId)) this.rebuild()
  }
  private pointerCaptureLost = (event: PointerEvent) => {
    if (!this.disposed && this.captures.has(event.pointerId)) this.rebuild()
  }
  private inputBlurred = () => { if (!this.disposed && this.captures.size) this.rebuild() }

  private startRotation(event: PointerEvent) {
    // Lock the direction for this whole drag: crossing a pole mid-gesture must
    // not abruptly reverse horizontal motion. A new inverted drag follows the hand.
    if (Math.abs(this.camera.up.z) > 0.000001) this.yawDirection = Math.sign(this.camera.up.z)
    this.rotationGesture = { pointerId: event.pointerId,
      previous: new Vector2(event.clientX, event.clientY), yawDirection: this.yawDirection }
  }

  private rotatePointer(event: PointerEvent) {
    const gesture = this.rotationGesture
    if (!gesture || gesture.pointerId !== event.pointerId) return
    const dx = event.clientX - gesture.previous.x, dy = event.clientY - gesture.previous.y
    gesture.previous.set(event.clientX, event.clientY)
    if (!dx && !dy) return
    const rect = this.canvas.getBoundingClientRect()
    // One full short-edge drag is one turn, independent of model scale and zoom.
    const radiansPerPixel = 2 * Math.PI * this.rotationScale / Math.max(1, Math.min(rect.width, rect.height))
    const eye = this.camera.position.clone().sub(this.target)
    const yaw = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), -dx * radiansPerPixel * gesture.yawDirection)
    eye.applyQuaternion(yaw)
    this.camera.up.applyQuaternion(yaw)
    const right = new Vector3().crossVectors(this.camera.up, eye).normalize()
    const pitch = new Quaternion().setFromAxisAngle(right, -dy * radiansPerPixel)
    eye.applyQuaternion(pitch)
    this.camera.up.applyQuaternion(pitch)
    this.camera.position.copy(this.target).add(eye)
  }

  private pointerMoved = (event: PointerEvent) => {
    // Bubble from the canvas so Trackball has consumed every pointer sample first.
    if (!this.active || !this.captures.has(event.pointerId)) return
    if (this.rotate && this.captures.size === 1 && (event.pointerType === 'touch' || event.buttons === 1)) {
      if (!this.rotationGesture) this.startRotation(event)
      else this.rotatePointer(event)
    } else this.rotationGesture = undefined
    this.update()
  }
  private started = () => {
    if (this.host === this.canvas) {
      // A detached canvas has no parent for bubbling. Place this listener after the
      // controls' dynamically installed move listener at the start of each gesture.
      this.canvas.removeEventListener('pointermove', this.pointerMoved)
      this.canvas.addEventListener('pointermove', this.pointerMoved)
    }
    this.update()
  }
  private ended = () => { this.update() }

  private worldAt(cursor: Vector2) {
    this.camera.updateMatrixWorld(true)
    const depth = this.target.clone().project(this.camera).z
    return new Vector3(cursor.x, cursor.y, depth).unproject(this.camera)
  }
  private wheelStarting = (event: WheelEvent) => {
    if (!this.active || this.disposed) return
    this.update()
    this.anchor = undefined
    if (!this.zoomToCursor) return
    const rect = this.canvas.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    const cursor = new Vector2((event.clientX - rect.left) / rect.width * 2 - 1,
      1 - (event.clientY - rect.top) / rect.height * 2)
    this.anchor = { cursor, world: this.worldAt(cursor), zoom: this.camera.zoom }
  }

  update() {
    if (this.disposed) return
    // Old top/bottom bookmarks had up almost parallel to the viewing direction.
    // Preserve their visual roll, but use the actual screen-up for stable rotation.
    this.camera.lookAt(this.target)
    this.camera.up.set(0, 1, 0).applyQuaternion(this.camera.quaternion).normalize()
    this.inner.panSpeed = Math.max(1, this.canvas.clientWidth)
      / Math.max(0.000000000001, this.camera.position.distanceTo(this.target))
    const anchor = this.anchor
    this.anchor = undefined
    const previousZoom = this.camera.zoom
    const previousTarget = this.zoomScale === 1 ? undefined : this.target.clone()
    this.inner.update()
    if (this.zoomScale !== 1 && this.camera.zoom !== previousZoom) {
      // Scale logarithmic zoom increments so wheel, middle drag and pinch share
      // the setting without changing their direction or the cursor anchor.
      const rawZoom = this.camera.zoom
      this.camera.zoom = Math.max(this.inner.minZoom, Math.min(this.inner.maxZoom,
        previousZoom * (rawZoom / previousZoom) ** this.zoomScale))
      // Trackball pans a two-finger gesture using the zoom it just calculated.
      // Re-scale that translation to the adjusted zoom to retain pixel panning.
      const panCorrection = this.target.clone().sub(previousTarget!).multiplyScalar(rawZoom / this.camera.zoom - 1)
      this.target.add(panCorrection); this.camera.position.add(panCorrection)
      this.camera.updateProjectionMatrix()
    }
    if (anchor && this.camera.zoom !== anchor.zoom) {
      const shift = anchor.world.sub(this.worldAt(anchor.cursor))
      this.camera.position.add(shift)
      this.target.add(shift)
      this.camera.updateMatrixWorld(true)
    }
    if (!this.camera.position.equals(this.lastPosition) || !this.target.equals(this.lastTarget)
      || this.camera.zoom !== this.lastZoom
      || 1 - Math.abs(this.lastQuaternion.dot(this.camera.quaternion)) > 0.000000000001) {
      this.lastPosition.copy(this.camera.position)
      this.lastTarget.copy(this.target)
      this.lastQuaternion.copy(this.camera.quaternion)
      this.lastZoom = this.camera.zoom
      this.dispatchEvent({ type: 'change' })
    }
  }

  handleResize() {
    if (!this.disposed) this.inner.handleResize()
  }

  dispose() {
    if (this.disposed) return
    this.disposed = true
    this.anchor = undefined
    this.rotationGesture = undefined
    this.host.removeEventListener('pointermove', this.pointerMoved)
    this.canvas.removeEventListener('pointerdown', this.pointerDown, true)
    this.canvas.removeEventListener('pointerup', this.pointerUp, true)
    this.canvas.removeEventListener('pointercancel', this.pointerCancelled, true)
    this.canvas.removeEventListener('lostpointercapture', this.pointerCaptureLost, true)
    this.canvas.removeEventListener('wheel', this.wheelStarting, true)
    window.removeEventListener('blur', this.inputBlurred)
    this.releaseCaptures()
    this.inner.removeEventListener('start', this.started)
    this.inner.removeEventListener('end', this.ended)
    this.inner.dispose()
    this.canvas.style.touchAction = this.initialTouchAction
  }
}
