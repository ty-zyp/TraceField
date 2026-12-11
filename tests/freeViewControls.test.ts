import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { OrthographicCamera, Quaternion, Vector3 } from 'three'
import { FreeViewControls } from '../src/renderer/src/FreeViewControls'

type Listener = { callback: EventListenerOrEventListenerObject; capture: boolean; once: boolean }
class FakeTarget {
  private listeners = new Map<string, Listener[]>()
  addEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
    if (!callback) return
    const capture = typeof options === 'boolean' ? options : options?.capture === true
    const entries = this.listeners.get(type) ?? []
    if (!entries.some(entry => entry.callback === callback && entry.capture === capture)) {
      entries.push({ callback, capture, once: typeof options === 'object' && options.once === true })
      this.listeners.set(type, entries)
    }
  }
  removeEventListener(type: string, callback: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
    const capture = typeof options === 'boolean' ? options : options?.capture === true
    this.listeners.set(type, (this.listeners.get(type) ?? []).filter(entry => entry.callback !== callback || entry.capture !== capture))
  }
  invoke(event: Event, capture: boolean) {
    Object.defineProperty(event, 'currentTarget', { value: this, configurable: true })
    for (const entry of [...(this.listeners.get(event.type) ?? [])]) {
      if (entry.capture !== capture) continue
      if (entry.once) this.removeEventListener(event.type, entry.callback, capture)
      if (typeof entry.callback === 'function') entry.callback.call(this, event)
      else entry.callback.handleEvent(event)
    }
  }
  listenerCount() { return [...this.listeners.values()].reduce((sum, entries) => sum + entries.length, 0) }
}
class FakeCanvas extends FakeTarget {
  readonly parentElement = new FakeTarget()
  readonly parentNode = this.parentElement
  readonly ownerDocument = { documentElement: { clientLeft: 0, clientTop: 0 } }
  readonly style: Record<string, string> = {}
  readonly captures = new Set<number>()
  box = { left: 20, top: 30, width: 800, height: 600 }
  get clientWidth() { return this.box.width }
  get clientHeight() { return this.box.height }
  getBoundingClientRect() { return { ...this.box, right: this.box.left + this.box.width, bottom: this.box.top + this.box.height } }
  setPointerCapture(id: number) { this.captures.add(id) }
  releasePointerCapture(id: number) { this.captures.delete(id) }
  hasPointerCapture(id: number) { return this.captures.has(id) }
  dispatch(type: string, values: Record<string, unknown>) {
    const event = new Event(type, { bubbles: true, cancelable: true })
    Object.defineProperty(event, 'target', { value: this, configurable: true })
    Object.defineProperty(event, 'composedPath', { value: () => [this, this.parentElement] })
    for (const [key, value] of Object.entries(values)) Object.defineProperty(event, key, { value, configurable: true })
    this.parentElement.invoke(event, true)
    this.invoke(event, true)
    this.invoke(event, false)
    if (!event.cancelBubble) this.parentElement.invoke(event, false)
    return event
  }
  pointer(type: 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel', x: number, y: number, button = 0, pointerType = 'mouse', pointerId = 1) {
    return this.dispatch(type, { pointerId, pointerType, button,
      buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : button === 2 ? 2 : button === 1 ? 4 : 1,
      clientX: x, clientY: y, pageX: x, pageY: y })
  }
  wheel(x: number, y: number, deltaY: number) { return this.dispatch('wheel', { clientX: x, clientY: y, pageX: x, pageY: y, deltaY, deltaMode: 0 }) }
}

const controlsToDispose: FreeViewControls[] = []
let fakeWindow: FakeTarget
beforeEach(() => {
  fakeWindow = Object.assign(new FakeTarget(), { pageXOffset: 0, pageYOffset: 0 })
  vi.stubGlobal('window', fakeWindow)
})
afterEach(() => {
  for (const controls of controlsToDispose.splice(0)) controls.dispose()
  vi.unstubAllGlobals()
})
function fixture(distance = 40, zoom = 1) {
  const camera = new OrthographicCamera(-10, 10, 7.5, -7.5, 0.001, 100_000)
  camera.position.set(0, 0, distance); camera.up.set(0, 1, 0); camera.zoom = zoom
  camera.updateProjectionMatrix(); camera.lookAt(0, 0, 0)
  const canvas = new FakeCanvas()
  const controls = new FreeViewControls(camera, canvas as unknown as HTMLElement)
  controlsToDispose.push(controls)
  controls.update()
  return { camera, canvas, controls }
}
function orbitFixture(distance = 40, zoom = 1) {
  const result = fixture(distance, zoom)
  result.camera.position.set(0, -distance, 0)
  result.camera.up.set(0, 0, 1)
  result.controls.update()
  return result
}
function drag(canvas: FakeCanvas, dx: number, dy: number, button = 0) {
  const x = canvas.box.left + canvas.box.width / 2, y = canvas.box.top + canvas.box.height / 2
  canvas.pointer('pointerdown', x, y, button)
  canvas.pointer('pointermove', x + dx, y + dy, button)
  canvas.pointer('pointerup', x + dx, y + dy, button)
}
function screen(camera: OrthographicCamera, canvas: FakeCanvas, world: Vector3) {
  camera.updateMatrixWorld(true)
  const projected = world.clone().project(camera)
  return [(projected.x + 1) * canvas.clientWidth / 2, (1 - projected.y) * canvas.clientHeight / 2]
}
function expectSamePose(camera: OrthographicCamera, position: Vector3, quaternion: Quaternion) {
  expect(camera.position.distanceTo(position)).toBeLessThan(1e-8)
  expect(1 - Math.abs(camera.quaternion.dot(quaternion))).toBeLessThan(1e-10)
}

it('scales directional rotation sensitivity without changing the camera distance or axes', () => {
  const slow = orbitFixture(), reference = orbitFixture()
  slow.controls.rotationSensitivity = 0.5
  drag(slow.canvas, 80, 40)
  drag(reference.canvas, 40, 20)
  expectSamePose(slow.camera, reference.camera.position, reference.camera.quaternion)
  expect(slow.camera.position.distanceTo(slow.controls.target)).toBeCloseTo(40, 9)
})

it('scales zoom logarithmically while keeping an off-center cursor anchor fixed', () => {
  const slower = fixture(), faster = fixture()
  slower.controls.zoomSensitivity = 0.5
  faster.controls.zoomSensitivity = 2
  const point = new Vector3(3, 2, 0)
  const before = screen(faster.camera, faster.canvas, point)
  for (const item of [slower, faster]) item.canvas.wheel(item.canvas.box.left + before[0], item.canvas.box.top + before[1], -120)
  expect(Math.log(faster.camera.zoom)).toBeCloseTo(4 * Math.log(slower.camera.zoom), 10)
  expect(screen(faster.camera, faster.canvas, point)[0]).toBeCloseTo(before[0], 8)
  expect(screen(faster.camera, faster.canvas, point)[1]).toBeCloseTo(before[1], 8)
})

it('uses zoom sensitivity for two-finger pinch and ignores invalid setting updates', () => {
  const { camera, canvas, controls } = fixture()
  controls.zoomSensitivity = 2
  controls.rotationSensitivity = 0.5
  controls.zoomSensitivity = Infinity
  controls.rotationSensitivity = 0
  expect(controls.zoomSensitivity).toBe(2)
  expect(controls.rotationSensitivity).toBe(0.5)
  const point = controls.target.clone(), before = screen(camera, canvas, point)
  canvas.pointer('pointerdown', 320, 330, 0, 'touch', 1)
  canvas.pointer('pointerdown', 520, 330, 0, 'touch', 2)
  canvas.pointer('pointermove', 620, 330, 0, 'touch', 2)
  expect(camera.zoom).toBeCloseTo(2.25, 8)
  expect(screen(camera, canvas, point)[0] - before[0]).toBeCloseTo(50, 8)
  expect(screen(camera, canvas, point)[1] - before[1]).toBeCloseTo(0, 8)
})

it('continues through both poles over multiple turns without sticking or losing the camera basis', () => {
  const { camera, canvas, controls } = fixture()
  const x = 420, y = 330
  let crossings = 0, lastSign = 1, changes = 0
  controls.addEventListener('change', () => changes++)
  canvas.pointer('pointerdown', x, y)
  for (let step = 1; step <= 180; step++) {
    const previous = camera.position.clone()
    canvas.pointer('pointermove', x, y + step * 40)
    const eye = camera.position.clone().sub(controls.target)
    const sign = Math.sign(eye.z)
    if (sign && sign !== lastSign) crossings++
    if (sign) lastSign = sign
    expect(camera.position.distanceTo(previous)).toBeGreaterThan(1e-4)
    expect(eye.length()).toBeCloseTo(40, 8)
    expect(camera.up.length()).toBeCloseTo(1, 10)
    expect(camera.up.dot(eye.clone().normalize())).toBeCloseTo(0, 9)
    expect([...camera.position, ...camera.up, ...camera.quaternion].every(Number.isFinite)).toBe(true)
  }
  canvas.pointer('pointerup', x, y + 180 * 40)
  expect(crossings).toBeGreaterThanOrEqual(4)
  expect(changes).toBeGreaterThanOrEqual(180)
})

it('consumes every pointer move immediately instead of keeping only the last same-frame increment', () => {
  const split = fixture(), combined = fixture()
  split.canvas.pointer('pointerdown', 420, 330)
  for (const y of [350, 370, 390]) split.canvas.pointer('pointermove', 420, y)
  split.canvas.pointer('pointerup', 420, 390)
  drag(combined.canvas, 0, 60)
  expectSamePose(split.camera, combined.camera.position, combined.camera.quaternion)
})

it.each([[40, 1], [40_000, 2], [0.04, 0.5]])('pans by screen pixels at camera distance %s and zoom %s', (distance, zoom) => {
  const { camera, canvas, controls } = fixture(distance, zoom)
  const point = controls.target.clone(), before = screen(camera, canvas, point)
  drag(canvas, 80, 60, 2)
  const after = screen(camera, canvas, point)
  expect(after[0] - before[0]).toBeCloseTo(80, 7)
  expect(after[1] - before[1]).toBeCloseTo(60, 7)
  expect(camera.position.distanceTo(controls.target)).toBeCloseTo(distance, 7)
})

it('keeps the cursor world anchor fixed when zooming an inclined and rolled camera', () => {
  const { camera, canvas, controls } = fixture()
  controls.target.set(3, 4, 2)
  camera.position.set(20, -35, 22); camera.up.set(0, 0, 1); camera.lookAt(controls.target)
  const eye = camera.position.clone().sub(controls.target).normalize()
  camera.up.set(0, 1, 0).applyQuaternion(camera.quaternion).applyAxisAngle(eye, Math.PI * 0.8)
  controls.update(); camera.updateMatrixWorld(true)
  const z = controls.target.clone().project(camera).z
  const point = new Vector3(0.62, -0.4, z).unproject(camera)
  const before = screen(camera, canvas, point)
  const x = canvas.box.left + before[0], y = canvas.box.top + before[1]
  canvas.wheel(x, y, -120)
  expect(camera.zoom).toBeGreaterThan(1)
  expect(screen(camera, canvas, point)[0]).toBeCloseTo(before[0], 7)
  expect(screen(camera, canvas, point)[1]).toBeCloseTo(before[1], 7)
  canvas.wheel(x, y, 120)
  expect(screen(camera, canvas, point)[0]).toBeCloseTo(before[0], 7)
  expect(screen(camera, canvas, point)[1]).toBeCloseTo(before[1], 7)
})

it('locks XY rotation while retaining panning and zooming', () => {
  const { camera, canvas, controls } = fixture()
  controls.enableRotate = false
  const position = camera.position.clone(), quaternion = camera.quaternion.clone()
  drag(canvas, 120, 160)
  expectSamePose(camera, position, quaternion)
  drag(canvas, 40, 20, 2)
  expect(controls.target.length()).toBeGreaterThan(0)
  canvas.wheel(420, 330, -100)
  expect(camera.zoom).toBeGreaterThan(1)
})

it('clears in-flight mouse and disabled-touch input when modes are changed', () => {
  const { camera, canvas, controls } = fixture()
  canvas.pointer('pointerdown', 420, 330)
  canvas.pointer('pointermove', 450, 350)
  controls.enabled = false
  const position = camera.position.clone(), quaternion = camera.quaternion.clone()
  expect(canvas.captures.size).toBe(0)
  canvas.pointer('pointermove', 640, 530); canvas.wheel(420, 330, -100)
  expectSamePose(camera, position, quaternion)
  controls.enabled = true; controls.update()
  expectSamePose(camera, position, quaternion)
  controls.enableRotate = false
  canvas.pointer('pointerdown', 420, 330, 0, 'touch')
  canvas.pointer('pointermove', 520, 430, 0, 'touch')
  canvas.pointer('pointerup', 520, 430, 0, 'touch')
  const topPosition = camera.position.clone(), topQuaternion = camera.quaternion.clone()
  controls.enableRotate = true; controls.update()
  expectSamePose(camera, topPosition, topQuaternion)
  drag(canvas, 40, 0)
  // A horizontal turn while looking down the Z axis changes azimuth in place.
  expect(1 - Math.abs(camera.quaternion.dot(topQuaternion))).toBeGreaterThan(0.01)
})

it('uses the new canvas size and offset after a layout change', () => {
  const moved = fixture(), reference = fixture()
  moved.canvas.box = { left: 420, top: 210, width: 400, height: 300 }
  reference.canvas.box = { ...moved.canvas.box }
  moved.controls.handleResize(); reference.controls.handleResize()
  drag(moved.canvas, 40, 30); drag(reference.canvas, 40, 30)
  expectSamePose(moved.camera, reference.camera.position, reference.camera.quaternion)
  const baseline = fixture()
  drag(baseline.canvas, 80, 60)
  expectSamePose(moved.camera, baseline.camera.position, baseline.camera.quaternion)
})

it('preserves a rolled bookmark and repairs nearly parallel legacy up vectors without forcing world-up', () => {
  const { camera, controls } = fixture()
  controls.target.set(2, 3, 4); camera.position.set(15, -10, 20)
  camera.up.set(1, 2, -3).normalize(); camera.lookAt(controls.target)
  const position = camera.position.clone(), quaternion = camera.quaternion.clone()
  controls.update()
  expectSamePose(camera, position, quaternion)
  camera.position.copy(controls.target).add(new Vector3(0, -0.000001, 40))
  camera.up.set(0, 0, 1); camera.lookAt(controls.target)
  const legacy = camera.quaternion.clone()
  controls.update()
  expect(1 - Math.abs(camera.quaternion.dot(legacy))).toBeLessThan(1e-10)
  expect(camera.up.dot(camera.position.clone().sub(controls.target).normalize())).toBeCloseTo(0, 9)
})

it('announces a pure roll change without invalidating idle or hover frames', () => {
  const { camera, canvas, controls } = fixture()
  let changes = 0
  controls.addEventListener('change', () => changes++)
  const position = camera.position.clone(), quaternion = camera.quaternion.clone()
  camera.up.applyAxisAngle(camera.position.clone().sub(controls.target).normalize(), 0.6)
  controls.update()
  expect(camera.position.distanceTo(position)).toBeLessThan(1e-8)
  expect(1 - Math.abs(camera.quaternion.dot(quaternion))).toBeGreaterThan(0.01)
  expect(changes).toBe(1)
  canvas.pointer('pointermove', 500, 400)
  controls.update(); controls.update()
  expect(changes).toBe(1)
})

it('disposes event listeners and pointer captures so later input cannot move the camera', () => {
  const { camera, canvas, controls } = fixture()
  canvas.pointer('pointerdown', 420, 330)
  canvas.pointer('pointermove', 450, 350)
  controls.dispose()
  expect(canvas.captures.size).toBe(0)
  expect(canvas.listenerCount()).toBe(0)
  expect(canvas.parentElement.listenerCount()).toBe(0)
  expect(fakeWindow.listenerCount()).toBe(0)
  const position = camera.position.clone(), quaternion = camera.quaternion.clone(), zoom = camera.zoom
  canvas.pointer('pointermove', 620, 530); canvas.pointer('pointerup', 620, 530); canvas.wheel(420, 330, -100)
  expectSamePose(camera, position, quaternion)
  expect(camera.zoom).toBe(zoom)
})

it('gives the same turn for equal drag increments at the center and near an edge', () => {
  const center = orbitFixture(), edge = orbitFixture()
  drag(center.canvas, 80, 40)
  const x = edge.canvas.box.left + 30, y = edge.canvas.box.top + 30
  edge.canvas.pointer('pointerdown', x, y)
  edge.canvas.pointer('pointermove', x + 80, y + 40)
  edge.canvas.pointer('pointerup', x + 80, y + 40)
  expectSamePose(edge.camera, center.camera.position, center.camera.quaternion)
})

it.each([[80, 0], [-80, 0], [0, 80], [0, -80]])('turns in direction %s/%s and reverses a single-axis drag exactly', (dx, dy) => {
  const { camera, canvas, controls } = orbitFixture()
  const originalPosition = camera.position.clone(), originalQuaternion = camera.quaternion.clone()
  drag(canvas, dx, dy)
  const eye = camera.position.clone().sub(controls.target)
  if (dx) {
    expect(Math.sign(eye.x)).toBe(-Math.sign(dx))
    expect(eye.z).toBeCloseTo(0, 9)
    expect(camera.up.z).toBeCloseTo(1, 9)
  } else {
    expect(Math.sign(eye.z)).toBe(Math.sign(dy))
    expect(eye.x).toBeCloseTo(0, 9)
    const right = camera.up.clone().cross(eye).normalize()
    expect(right.z).toBeCloseTo(0, 9)
  }
  expect(eye.length()).toBeCloseTo(40, 9)
  drag(canvas, -dx, -dy)
  expectSamePose(camera, originalPosition, originalQuaternion)
})

it('keeps the horizontal screen axis level through combined yaw and pitch instead of accumulating roll', () => {
  const { camera, canvas, controls } = orbitFixture()
  for (const [dx, dy] of [[50, 25], [-30, 20], [65, -40], [-10, 35]]) {
    drag(canvas, dx, dy)
    const eye = camera.position.clone().sub(controls.target).normalize()
    const right = camera.up.clone().cross(eye).normalize()
    expect(right.z).toBeCloseTo(0, 9)
    expect(camera.up.z).toBeGreaterThan(0)
    expect(camera.up.dot(eye)).toBeCloseTo(0, 9)
  }
})

it.each([1, -1])('continues vertical rotation in direction %s through multiple poles', direction => {
  const { camera, canvas, controls } = orbitFixture()
  let crossings = 0, previousSign = 0
  canvas.pointer('pointerdown', 420, 330)
  for (let step = 1; step <= 100; step++) {
    const previousPosition = camera.position.clone()
    canvas.pointer('pointermove', 420, 330 + direction * step * 25)
    const eye = camera.position.clone().sub(controls.target)
    const sign = Math.sign(camera.up.z)
    if (sign && previousSign && sign !== previousSign) crossings++
    if (sign) previousSign = sign
    expect(camera.position.distanceTo(previousPosition)).toBeGreaterThan(0.1)
    expect(eye.length()).toBeCloseTo(40, 8)
    expect(camera.up.clone().cross(eye).normalize().z).toBeCloseTo(0, 8)
    expect([...eye, ...camera.up, ...camera.quaternion].every(Number.isFinite)).toBe(true)
  }
  canvas.pointer('pointerup', 420, 330 + direction * 100 * 25)
  expect(crossings).toBeGreaterThanOrEqual(6)
})

it('keeps horizontal drag intuitive after an upside-down view starts a new gesture', () => {
  const { camera, canvas, controls } = orbitFixture()
  drag(canvas, 0, 300)
  expect(camera.up.z).toBeLessThan(-0.99)
  const beforeEye = camera.position.clone().sub(controls.target)
  const screenRight = new Vector3(1, 0, 0).applyQuaternion(camera.quaternion)
  drag(canvas, 25, 0)
  const movement = camera.position.clone().sub(controls.target).sub(beforeEye)
  expect(movement.dot(screenRight)).toBeLessThan(0)
  expect(camera.up.z).toBeLessThan(-0.99)
})

it('does not reverse yaw midway through one diagonal drag when crossing a pole', () => {
  const whole = orbitFixture(), split = orbitFixture()
  const x = 420, y = 330
  // Initial front view crosses the first pole after 150 px of vertical movement.
  whole.canvas.pointer('pointerdown', x, y)
  whole.canvas.pointer('pointermove', x + 80, y + 220)
  whole.canvas.pointer('pointerup', x + 80, y + 220)
  split.canvas.pointer('pointerdown', x, y)
  for (let i = 1; i <= 22; i++) split.canvas.pointer('pointermove', x + 80 * i / 22, y + 10 * i)
  split.canvas.pointer('pointerup', x + 80, y + 220)
  expectSamePose(split.camera, whole.camera.position, whole.camera.quaternion)
  expect(split.camera.up.z).toBeLessThan(0)
})

it('normalizes both rotation directions to the shorter canvas side and ignores camera zoom', () => {
  const wide = orbitFixture(40, 1), tall = orbitFixture(4000, 12), zoomed = orbitFixture(40, 0.02)
  tall.canvas.box = { left: 420, top: 210, width: 600, height: 1000 }
  tall.controls.handleResize()
  drag(wide.canvas, 75, 50); drag(tall.canvas, 75, 50); drag(zoomed.canvas, 75, 50)
  expect(1 - Math.abs(tall.camera.quaternion.dot(wide.camera.quaternion))).toBeLessThan(1e-10)
  expect(1 - Math.abs(zoomed.camera.quaternion.dot(wide.camera.quaternion))).toBeLessThan(1e-10)
  expect(tall.camera.position.distanceTo(tall.controls.target)).toBeCloseTo(4000, 7)
  expect(zoomed.camera.zoom).toBe(0.02)
  const completeTurn = orbitFixture()
  const position = completeTurn.camera.position.clone(), quaternion = completeTurn.camera.quaternion.clone()
  drag(completeTurn.canvas, 600, 0)
  expectSamePose(completeTurn.camera, position, quaternion)
})

it('ignores hover moves and an unregistered pointer while another pointer is captured', () => {
  const { camera, canvas } = orbitFixture()
  const position = camera.position.clone(), quaternion = camera.quaternion.clone()
  canvas.pointer('pointermove', 600, 500)
  expectSamePose(camera, position, quaternion)
  canvas.pointer('pointerdown', 420, 330)
  canvas.pointer('pointermove', 600, 500, 0, 'mouse', 99)
  expectSamePose(camera, position, quaternion)
  canvas.pointer('pointermove', 440, 330)
  expect(camera.position.distanceTo(position)).toBeGreaterThan(0.1)
  canvas.pointer('pointerup', 440, 330)
})

it('supports one-finger rotation and ends two-finger input without replaying the old rotation anchor', () => {
  const { camera, canvas } = orbitFixture()
  const position = camera.position.clone()
  canvas.pointer('pointerdown', 420, 330, 0, 'touch', 1)
  canvas.pointer('pointermove', 440, 350, 0, 'touch', 1)
  expect(camera.position.distanceTo(position)).toBeGreaterThan(0.1)
  canvas.pointer('pointerdown', 520, 350, 0, 'touch', 2)
  canvas.pointer('pointermove', 460, 370, 0, 'touch', 1)
  const pinchOrientation = camera.quaternion.clone()
  canvas.pointer('pointerup', 520, 350, 0, 'touch', 2)
  canvas.pointer('pointermove', 460, 370, 0, 'touch', 1)
  expect(1 - Math.abs(camera.quaternion.dot(pinchOrientation))).toBeLessThan(1e-10)
  canvas.pointer('pointermove', 470, 375, 0, 'touch', 1)
  const angle = 2 * Math.acos(Math.min(1, Math.abs(camera.quaternion.dot(pinchOrientation))))
  expect(angle).toBeGreaterThan(0.001)
  expect(angle).toBeLessThan(0.2)
  canvas.pointer('pointerup', 470, 375, 0, 'touch', 1)
})

it('discards rotation input and captures after pointer cancellation', () => {
  const { camera, canvas } = orbitFixture()
  canvas.pointer('pointerdown', 420, 330)
  canvas.pointer('pointermove', 440, 350)
  canvas.pointer('pointercancel', 440, 350)
  const position = camera.position.clone(), quaternion = camera.quaternion.clone()
  expect(canvas.captures.size).toBe(0)
  canvas.pointer('pointermove', 700, 600)
  expectSamePose(camera, position, quaternion)
  drag(canvas, 20, 0)
  expect(camera.position.distanceTo(position)).toBeGreaterThan(0.1)
})

it.each(['lostpointercapture', 'blur'] as const)('ends the old gesture after %s and accepts a fresh drag', reason => {
  const { camera, canvas } = orbitFixture()
  canvas.pointer('pointerdown', 420, 330)
  canvas.pointer('pointermove', 440, 350)
  const position = camera.position.clone(), quaternion = camera.quaternion.clone()
  if (reason === 'lostpointercapture') {
    canvas.releasePointerCapture(1)
    canvas.dispatch('lostpointercapture', { pointerId: 1 })
  } else fakeWindow.invoke(new Event('blur'), false)
  expect(canvas.captures.size).toBe(0)
  canvas.pointer('pointermove', 650, 550)
  canvas.pointer('pointerup', 650, 550)
  expectSamePose(camera, position, quaternion)
  drag(canvas, 20, 0)
  expect(camera.position.distanceTo(position)).toBeGreaterThan(0.1)
})

it('consumes the final release position without waiting for a last move event', () => {
  const release = orbitFixture(), moved = orbitFixture()
  release.canvas.pointer('pointerdown', 420, 330)
  release.canvas.pointer('pointermove', 440, 340)
  release.canvas.pointer('pointerup', 460, 350)
  drag(moved.canvas, 40, 20)
  expectSamePose(release.camera, moved.camera.position, moved.camera.quaternion)
})
