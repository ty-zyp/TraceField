import assert from 'node:assert/strict'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

const fixtures = process.env.LDS_FIXTURE_ROOT
assert(fixtures, 'Set LDS_FIXTURE_ROOT to the LDS docs/fixtures directory.')
const dir = await mkdtemp(join(tmpdir(), 'lds-viewer-smoke-'))
const port = await new Promise((resolve, reject) => {
  const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

function glbFixture() {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')
  const bin = Buffer.alloc(Math.ceil((60 + png.length) / 4) * 4)
  new Float32Array(bin.buffer, bin.byteOffset, 15).set([0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1])
  png.copy(bin, 60)
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0' }, scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteLength: 36 }, { buffer: 0, byteOffset: 36, byteLength: 24 }, { buffer: 0, byteOffset: 60, byteLength: png.length }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5126, count: 3, type: 'VEC2' },
    ],
    images: [{ bufferView: 2, mimeType: 'image/png' }], textures: [{ source: 0 }],
    materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
    meshes: [{ primitives: [
      { attributes: { POSITION: 0, TEXCOORD_0: 1 }, material: 0 },
      { attributes: { POSITION: 0 }, mode: 0 },
    ] }],
  }))
  const padded = Buffer.concat([json, Buffer.alloc((4 - json.length % 4) % 4, 32)])
  const header = Buffer.alloc(20)
  header.write('glTF')
  header.writeUInt32LE(2, 4)
  header.writeUInt32LE(28 + padded.length + bin.length, 8)
  header.writeUInt32LE(padded.length, 12)
  header.write('JSON', 16)
  const chunk = Buffer.alloc(8)
  chunk.writeUInt32LE(bin.length)
  chunk.write('BIN\0', 4)
  return Buffer.concat([header, padded, chunk, bin])
}

function cloudFixture() {
  const count = 1_000_000
  const header = Buffer.from('VERSION 0.7\nFIELDS x y z\nSIZE 4 4 4\nTYPE F F F\nCOUNT 1 1 1\nWIDTH 1000000\nHEIGHT 1\nPOINTS 1000000\nDATA binary\n')
  const bytes = Buffer.alloc(count * 12)
  const positions = new Float32Array(bytes.buffer, bytes.byteOffset, count * 3)
  for (let i = 0; i < count; i++) {
    positions[i * 3] = i % 1000 / 10
    positions[i * 3 + 1] = Math.floor(i / 1000) / 10
    positions[i * 3 + 2] = Math.sin(i % 1000 / 80) * Math.cos(Math.floor(i / 1000) / 100) * 6
  }
  return Buffer.concat([header, bytes])
}

const files = {
  'mixed.glb': glbFixture(),
  'mixed.obj': 'o mesh\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\no cloud\np 1 2 3\n',
  'mesh.ply': 'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nelement face 1\nproperty list uchar int vertex_indices\nend_header\n0 0 0\n1 0 0\n0 1 0\n3 0 1 2\n',
  'points.ply': 'ply\nformat ascii 1.0\nelement vertex 2\nproperty float x\nproperty float y\nproperty float z\nend_header\n0 0 0\n1 0 0\n',
  'sparse.ply': 'ply\nformat ascii 1.0\nelement vertex 3\nproperty float x\nproperty float y\nproperty float z\nend_header\n-10 0 0\n0 0 5\n10 0 10\n',
  'points.gcode': 'G90\nG21\nG25X-10Y0Z0S500\nG25X0Y0Z5\nG25X10Y0Z10\nM2',
  'million.pcd': cloudFixture(),
  'frequency.gcode': 'G90\nG21\nM4 S800\nG0 F3000 Q40 S800\nG0X24.03Y12.9\nG1X40.8Y12.9F3000S800Q40\nG1X40.8Y26.97\nG1X24.03Y26.97\nG1X24.03Y12.9\nM5\nM2',
  'search.gcode': 'G90\nM4S800\nG1X10 ; tag TAG\n; <script> tag\nG1X20 ; TAG\nG101 ; tag\nM2\n; ' + 'padding '.repeat(80) + 'far target',
  'source-pages.gcode': Array.from({ length: 4015 }, (_, row) => row ? `G1X${row} ; source-${row + 1}` : 'G90').join('\n'),
}
await Promise.all(Object.entries(files).map(([name, data]) => writeFile(join(dir, name), data)))

const exe = resolve(process.argv[2] ?? 'release/win-unpacked/TraceField.exe')
const appArgs = process.argv[3] ? [resolve(process.argv[3])] : []
// Keep animation-frame assertions running when another window covers the test app.
const child = spawn(exe, [...appArgs, '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
  '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
  `--remote-debugging-port=${port}`, `--user-data-dir=${join(dir, 'profile')}`], { windowsHide: true, stdio: 'ignore' })
let socket
let launchError
child.once('error', error => { launchError = error })

async function until(check, label, timeout = 35_000) {
  const end = performance.now() + timeout
  while (performance.now() < end) {
    if (launchError) throw launchError
    if (child.exitCode !== null) throw new Error(`Electron exited: ${child.exitCode}`)
    const result = await check()
    if (result) return result
    await sleep(35)
  }
  throw new Error(`Timeout: ${label}`)
}

try {
  const targets = await until(async () => {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
      return list.find(target => target.type === 'page' && target.url.includes('index.html'))
    } catch {
      return null
    }
  }, 'Electron DevTools')
  socket = new WebSocket(targets.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true })
    socket.addEventListener('error', reject, { once: true })
  })
  let nextId = 0
  const pending = new Map()
  const errors = []
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text)
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error') errors.push(message.params.entry.text)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      errors.push(message.params.args.map(arg => arg.value ?? arg.description).join(' '))
    }
    const callback = pending.get(message.id)
    if (callback) {
      pending.delete(message.id)
      callback(message)
    }
  })

  function cdp(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++nextId
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`CDP timed out: ${method}`))
      }, 40_000)
      pending.set(id, message => {
        clearTimeout(timer)
        if (message.error) reject(new Error(message.error.message))
        else resolve(message.result)
      })
      socket.send(JSON.stringify({ id, method, params }))
    })
  }

  async function evaluate(expression) {
    const response = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }).catch(error => {
      throw new Error(`${error.message}: ${expression.slice(0, 180)}`, { cause: error })
    })
    if (response.exceptionDetails) throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text)
    return response.result.value
  }

  await cdp('Runtime.enable')
  await cdp('Log.enable')
  await until(() => evaluate('document.querySelector("canvas")?.width'), 'WebGL viewport')
  assert.equal(await evaluate('typeof window.viewer.openFile'), 'function')

  async function openFile(path, selector) {
    const { root } = await cdp('DOM.getDocument')
    const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
    const started = performance.now()
    await cdp('DOM.setFileInputFiles', { nodeId, files: [path] })
    await until(async () => {
      const state = await evaluate(`({ match: !!document.querySelector(${JSON.stringify(selector)}), error: document.querySelector('[role=alert]')?.textContent?.trim() })`)
      if (state.error && selector !== '[role=alert]') throw new Error(state.error)
      return state.match
    }, path)
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    return Math.round(performance.now() - started)
  }

  await openFile(join(dir, 'source-pages.gcode'), '.playback input[type=range]:enabled')
  await evaluate(`(() => {
    window.originalSourceFetch = window.fetch;
    window.fetch = (...args) => String(args[0]).startsWith('viewer-file:')
      ? Promise.reject(new Error('Temporary source read failure')) : window.originalSourceFetch(...args);
  })()`)
  await evaluate(`(() => { const pane = document.querySelector('.source-scroll'); pane.scrollTop = 2200 * 23; pane.dispatchEvent(new Event('scroll')); })()`)
  await until(() => evaluate('document.querySelector(".source-error")?.textContent.includes("Temporary source read failure")'), 'source failure explains cause')
  assert(await evaluate('Array.from(document.querySelectorAll(".source-unavailable")).some(row => row.textContent.includes("暂未读取"))'))
  assert.equal(await evaluate('document.querySelector(".play-button").disabled'), false)
  await evaluate('window.fetch = window.originalSourceFetch; delete window.originalSourceFetch; document.querySelector(".source-error button").click()')
  await until(() => evaluate('document.querySelector(".source-window")?.textContent.includes("source-2201")'), 'read later source page')
  assert.equal(await evaluate('!!document.querySelector(".source-error")'), false)
  await writeFile(join(dir, 'source-pages.gcode'), 'G90\nG1X77Y88\nM2')
  // Read a new page straddling the cached blocks, after the on-disk source changes.
  await evaluate(`(() => { const pane = document.querySelector('.source-scroll'); pane.scrollTop = 2040 * 23; pane.dispatchEvent(new Event('scroll')); })()`)
  await until(() => evaluate('document.querySelector(".source-scroll")?.getAttribute("aria-busy") === "false" && !document.querySelector(".source-unavailable")'), 'snapshot remains readable across page boundary')
  assert.equal(await evaluate('!!document.querySelector("[role=alert]")'), false)
  assert(await evaluate('Array.from(document.querySelectorAll(".source-row")).every(row => row.querySelector("code").textContent.includes("source-" + row.querySelector("span").textContent))'))
  await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /4014\.000/)
  await evaluate('document.querySelector(".reload-button").click()')
  await until(() => evaluate('document.querySelector(".source-window")?.textContent.includes("G1X77Y88")'), 'explicit reload replaces source snapshot')

  await openFile(join(dir, 'frequency.gcode'), '.playback input[type=range]:enabled')
  assert.equal(await evaluate('!!document.querySelector("[aria-label=点大小]")'), false)
  await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /24\.030.*12\.900/)
  await writeFile(join(dir, 'frequency.gcode'), 'G90\nG1X77Y88\nM2')
  await evaluate('document.querySelector(".reload-button").click()')
  await until(() => evaluate('document.querySelector(".source-window")?.textContent.includes("G1X77Y88")'), 'reload overwritten file')
  await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /77\.000.*88\.000/)

  async function searchText(text) {
    await evaluate(`(() => { const input = document.querySelector('[aria-label="搜索源码"]'); input.value = ${JSON.stringify(text)}; input.dispatchEvent(new Event('input')); })()`)
    await evaluate('document.querySelector(".source-search-input button[type=submit]").click()')
    await until(() => evaluate('document.querySelector(".source-search-status")?.textContent.includes("条") || document.querySelector(".source-search-status")?.textContent.includes("未找到")'), 'source search completes')
  }
  async function searchLine(expected) {
    await until(() => evaluate(`document.querySelector('.source-row.active > span')?.textContent === '${expected}'`), 'search source line ' + expected)
  }
  await openFile(join(dir, 'search.gcode'), '.playback input[type=range]:enabled')
  await evaluate('document.querySelector(".play-button").click()')
  await searchText('tag')
  await searchLine(3)
  assert.match(await evaluate('document.querySelector(".source-search-status").textContent'), /第 1 \/ 4 条/)
  assert.equal(await evaluate('document.querySelector(".source-search-actions button").disabled'), true)
  assert.equal(await evaluate('document.querySelector(".play-button").textContent'), '播放')
  assert.equal(await evaluate('document.querySelector(".playback output").textContent'), '50%')
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /X\s*10\.000/)
  assert.equal(await evaluate('document.querySelectorAll(".source-row.active mark").length'), 2)
  await evaluate('document.querySelectorAll(".source-search-actions button")[1].click()')
  await searchLine(4)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /X\s*10\.000/)
  for (const next of [5, 6]) {
    await evaluate('document.querySelectorAll(".source-search-actions button")[1].click()')
    await searchLine(next)
  }
  assert.equal(await evaluate('document.querySelectorAll(".source-search-actions button")[1].disabled'), true)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /X\s*20\.000/)
  await evaluate('document.querySelector("[aria-label=搜索源码]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", shiftKey: true, bubbles: true, cancelable: true }))')
  await searchLine(5)
  await evaluate('document.querySelector("[aria-label=搜索源码]").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))')
  await searchLine(6)
  await searchText('<script>')
  await searchLine(4)
  assert.equal(await evaluate('document.querySelector(".source-row.active mark").textContent'), '<script>')
  assert.equal(await evaluate('document.querySelector(".source-window script")'), null)
  await searchText('far target')
  await searchLine(8)
  assert(await evaluate('document.querySelector(".source-scroll").scrollLeft > 0'))
  await searchText('missing text')
  assert.match(await evaluate('document.querySelector(".source-search-status").textContent'), /未找到匹配行/)
  assert(await evaluate('Array.from(document.querySelectorAll(".source-search-actions button")).slice(0, 2).every(button => button.disabled)'))
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true }))')
  assert.equal(await evaluate('!!document.querySelector(".source-search")'), false)
  await evaluate('window.dispatchEvent(new KeyboardEvent("keydown", { key: "f", ctrlKey: true, cancelable: true }))')
  await until(() => evaluate('document.activeElement?.getAttribute("aria-label") === "搜索源码"'), 'Ctrl+F focuses source search')
  await searchText('tag')
  await evaluate('document.querySelector(".reload-button").click()')
  await until(() => evaluate('document.querySelector("[aria-label=搜索源码]")?.value === "" && !document.querySelector(".placeholder[role=status]")'), 'reload clears search state')
  await searchText('G1X20')
  await searchLine(5)

  const line = join(fixtures, 'md2-handoff/_repeat-compare/v-mt-01-line-repeat-1.gcode')
  await openFile(line, '.playback input[type=range]:enabled')
  assert.equal(await evaluate('document.querySelector("[aria-label=搜索源码]").value'), '')
  await evaluate('document.querySelectorAll(".view-tools button")[1].click()')
  assert.equal(await evaluate('document.querySelectorAll(".view-tools button")[1].getAttribute("aria-pressed")'), 'true')
  await evaluate('document.querySelector(".play-button").click()')
  await until(() => evaluate('parseFloat(document.querySelector(".playback input[type=range]").value) > 0'), 'playback advance')
  await evaluate('document.querySelector(".play-button").click()')
  const paused = await evaluate('document.querySelector(".playback input[type=range]").value')
  await sleep(150)
  assert.equal(await evaluate('document.querySelector(".playback input[type=range]").value'), paused)
  await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = '0'; range.dispatchEvent(new Event('input')); })()`)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /X\s*0\.000/)
  await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
  assert.equal(await evaluate('document.querySelector(".play-button").textContent.trim()'), '重播')
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /133\.900/)
  await until(() => evaluate('document.querySelector(".source-row.active code")?.textContent.includes("G0X133.9")'), 'source line after seeking')
  await evaluate(`(() => {
    const files = new DataTransfer();
    files.items.add(new File(['G0X1\\n' + '; filler\\n'.repeat(2100) + 'G92X0\\nG1X4'], 'partial.gcode'));
    document.querySelector('.canvas').dispatchEvent(new DragEvent('drop', { bubbles: true, dataTransfer: files }));
  })()`)
  await until(() => evaluate('document.querySelector(".parse-report summary")?.textContent.includes("跳过 1 行")'), 'warning for skipped instruction')
  await evaluate('document.querySelector(".parse-report summary").click(); document.querySelector(".parse-report-group button").click()')
  await until(() => evaluate('document.querySelector(".parse-report-source code")?.textContent === "G92X0"'), 'original source in report')
  assert.equal(await evaluate('document.querySelector(".source-row.active span")?.textContent'), '2102')
  assert.equal(await evaluate('document.querySelector(".play-button").disabled'), false)

  const raster = join(fixtures, 'md2-handoff/lx2-algo-handoff-2026-06-11-full/_selftest-output/cpp-fixture.gcode')
  const rasterMs = await openFile(raster, '.playback input[type=range]:enabled')
  await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
  assert(await evaluate('Number(document.querySelector(".source-row.active span").textContent) > 1000000'))

  const largeFile = join(dir, 'large.gcode')
  await writeFile(largeFile, 'G91\n' + 'G1X1\n'.repeat(2_000_020))
  await openFile(largeFile, '.reference-panel input[type=number]')
  assert.equal(await evaluate('document.querySelector(".play-button").disabled'), true)
  await evaluate(`(() => {
    const [first, size] = document.querySelectorAll('.reference-panel input[type=number]');
    if (size.value !== '2000000') throw new Error('Wrong default detail size');
    first.value = '2000021';
    size.value = '1';
    for (const input of [first, size]) input.dispatchEvent(new Event('input'));
    document.querySelector('.reference-panel button').click();
  })()`)
  await until(() => evaluate('!document.querySelector(".play-button").disabled'), 'large-file detail')
  await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /2000020\.000/)
  await evaluate('Array.from(document.querySelectorAll(".reference-panel button")).find(button => button.textContent.includes("加载下一段")).click()')
  await until(() => evaluate('document.querySelector(".detail-progress progress")?.value > 0'), 'detail loading progress')
  await evaluate('document.querySelector(".detail-progress button").click()')
  await until(() => evaluate('!document.querySelector(".detail-progress")'), 'cancel detail loading')
  assert(await evaluate('document.querySelector(".reference-panel").textContent.includes("已加载第 2,000,021 至 2,000,021 行")'))
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /2000020\.000/)
  await evaluate('Array.from(document.querySelectorAll(".reference-panel button")).find(button => button.textContent.includes("加载下一段")).click()')
  await until(() => evaluate('document.querySelector(".reference-panel").textContent.includes("已加载第 2,000,022 至 2,000,022 行")'), 'next detail with no motion')
  assert(await evaluate('Array.from(document.querySelectorAll(".reference-panel button")).find(button => button.textContent.includes("加载下一段")).disabled'))
  await evaluate('Array.from(document.querySelectorAll(".reference-panel button")).find(button => button.textContent.includes("加载上一段")).click()')
  await until(() => evaluate('document.querySelector(".reference-panel").textContent.includes("已加载第 2,000,021 至 2,000,021 行")'), 'previous detail')
  await evaluate('Array.from(document.querySelectorAll(".reference-panel button")).find(button => button.textContent.includes("返回概览")).click()')
  assert.equal(await evaluate('document.querySelector(".play-button").disabled'), true)

  // A cancelled worker must never publish its late results into the next query.
  await evaluate(`(() => { const input = document.querySelector('[aria-label="搜索源码"]'); input.value = 'G1'; input.dispatchEvent(new Event('input')); })()`)
  await evaluate(`(() => {
    document.querySelector('.source-search-input button[type=submit]').click();
    queueMicrotask(() => Array.from(document.querySelectorAll('.source-search-actions button')).find(button => button.textContent === '取消').click());
  })()`)
  await until(() => evaluate('document.querySelector(".source-search-status").textContent.includes("已取消")'), 'cancel source search')
  await searchText('G91')
  await searchLine(1)
  assert.match(await evaluate('document.querySelector(".source-search-status").textContent'), /第 1 \/ 1 条/)
  assert(await evaluate('!!document.querySelector(".search-range-hint")'))
  assert.equal(await evaluate('document.querySelector(".play-button").disabled'), true)
  await evaluate('document.querySelector(".search-range-hint button").click()')
  await until(() => evaluate('document.querySelector(".reference-panel").textContent.includes("已加载第 1 至 1 行")'), 'load search result interval')
  await searchLine(1)
  assert.equal(await evaluate('!!document.querySelector(".search-range-hint")'), false)
  await searchText('G1X1')
  await searchLine(2)
  assert.match(await evaluate('document.querySelector(".source-search-status").textContent'), /第 1 \/ 2,000,020 条/)
  assert(await evaluate('!!document.querySelector(".search-range-hint")'))
  await evaluate('document.querySelector(".search-range-hint button").click()')
  await until(() => evaluate('!document.querySelector(".play-button").disabled'), 'search loads motion outside current interval')
  await searchLine(2)
  assert.match(await evaluate('document.querySelector(".coordinates").textContent'), /X\s*1\.000/)
  assert.equal(await evaluate('document.querySelector(".playback output").textContent'), '100%')

  async function resizePoints(size) {
    await evaluate(`(() => { const input = document.querySelector('[aria-label="点大小"]'); input.value = '${size}'; input.dispatchEvent(new Event('input')); })()`)
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
  }

  async function centerSnapshot() {
    await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))')
    const clip = await evaluate('(() => { const b = document.querySelector("canvas").getBoundingClientRect(); return { x: b.x + b.width / 2 - 20, y: b.y + b.height / 2 - 20, width: 40, height: 40, scale: 1 }; })()')
    return (await cdp('Page.captureScreenshot', { format: 'png', clip })).data
  }

  async function pointPixels(png) {
    return evaluate(`(async () => {
      const bytes = Uint8Array.from(atob(${JSON.stringify(png)}), c => c.charCodeAt(0));
      const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
      const context = canvas.getContext('2d');
      context.drawImage(bitmap, 0, 0);
      const sample = (x, y) => Array.from(context.getImageData(
        Math.floor((20 + x) * bitmap.width / 40), Math.floor((20 + y) * bitmap.height / 40), 1, 1
      ).data).slice(0, 3);
      const pixels = { center: sample(0, 0), edge: sample(4, 0), corners: [sample(-5, -5), sample(5, -5), sample(-5, 5), sample(5, 5)] };
      bitmap.close();
      return pixels;
    })()`)
  }

  for (const name of ['points.gcode', 'sparse.ply']) {
    await openFile(join(dir, name), '.point-size-controls')
    await evaluate('document.querySelectorAll(".view-tools button")[0].click()')
    // Put the playback cursor at the last point, away from the center pixel probe.
    if (name.endsWith('.gcode')) {
      await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
    }
    await resizePoints(1)
    const small = await centerSnapshot()
    await resizePoints(12)
    assert.notEqual(await centerSnapshot(), small, `${name}: changing size must update the rendered points`)
    for (const mode of ['white', 'solid', 'height', 'original']) {
      await evaluate(`(() => { const select = document.querySelector('.point-appearance select'); select.value = '${mode}'; select.dispatchEvent(new Event('change')); })()`)
      const pixels = await pointPixels(await centerSnapshot())
      assert(Math.max(...pixels.center) > 100 && Math.max(...pixels.edge) > 100, `${name}/${mode}: the circle center and edge must be visible`)
      assert(pixels.corners.every(pixel => Math.max(...pixel) < 100), `${name}/${mode}: the four square corners must be transparent`)
    }
    await evaluate('document.querySelector("[aria-label=恢复默认点大小]").click()')
    assert.equal(await evaluate('document.querySelector("[aria-label=点大小]").value'), '2')
    assert.equal(await evaluate('document.querySelector("[aria-label=恢复默认点大小]").disabled'), true)

    // A clipped point must stay invisible when its display size changes.
    await evaluate('Array.from(document.querySelectorAll(".point-appearance button")).find(b => b.textContent === "Z 切片").click()')
    await evaluate(`(() => { const input = document.querySelector('[aria-label="Z 下限"]'); input.value = '6'; input.dispatchEvent(new Event('change')); })()`)
    const clipped = await centerSnapshot()
    await resizePoints(12)
    assert.equal(await centerSnapshot(), clipped, `${name}: resizing must preserve the Z slice`)
    await evaluate('Array.from(document.querySelectorAll(".point-appearance button")).find(b => b.textContent === "Z 切片").click()')

    // Pick the edge of the enlarged center point and verify source coordinates.
    await evaluate('Array.from(document.querySelectorAll(".point-appearance button")).find(b => b.textContent === "查坐标").click()')
    const [x, y] = await evaluate('(() => { const b = document.querySelector("canvas").getBoundingClientRect(); return [b.x + b.width / 2 + 5, b.y + b.height / 2]; })()')
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y })
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x, y })
    assert.match(await evaluate('document.querySelector(".inspection-row code")?.textContent ?? ""'), /X 0\.000.*Y 0\.000.*Z 5\.000/)
    await evaluate('Array.from(document.querySelectorAll(".point-appearance button")).find(b => b.textContent === "清除").click()')
    // Outside the circle even after the existing 4 px click tolerance; the old square would hit.
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x: x + 4, y: y + 9 })
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x: x + 4, y: y + 9 })
    assert.equal(await evaluate('!!document.querySelector(".inspection-row code")'), false, `${name}: a clipped corner must not pick a point`)
    if (name.endsWith('.gcode')) {
      await evaluate('Array.from(document.querySelectorAll(".point-appearance button")).find(b => b.textContent === "查坐标").click()')
      await evaluate('Array.from(document.querySelectorAll(".view-tools button")).find(b => b.textContent === "功率灰度").click()')
      const grayscale = await pointPixels(await centerSnapshot())
      assert(Math.max(...grayscale.center) - Math.min(...grayscale.center) < 5, `round points retain power grayscale: ${grayscale.center}`)
      // Isolate the center layer so the cursor at Z=0/Z=10 cannot obscure the probe.
      await evaluate('Array.from(document.querySelectorAll(".point-appearance button")).find(b => b.textContent === "Z 切片").click()')
      await evaluate(`(() => { for (const label of ['Z 下限', 'Z 上限']) { const input = document.querySelector('[aria-label="' + label + '"]'); input.value = '5'; input.dispatchEvent(new Event('change')); } })()`)
      await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = 0; range.dispatchEvent(new Event('input')); })()`)
      const beforePlayback = await pointPixels(await centerSnapshot())
      assert(Math.max(...beforePlayback.center) < 100, `future points are hidden at playback start: ${beforePlayback.center}`)
      await evaluate(`(() => { const range = document.querySelector('.playback input[type=range]'); range.value = range.max; range.dispatchEvent(new Event('input')); })()`)
      const afterPlayback = await pointPixels(await centerSnapshot())
      assert(Math.max(...afterPlayback.center) > 100 && afterPlayback.corners.every(pixel => Math.max(...pixel) < 100), 'completed playback reveals round points')
    }
  }

  for (const [name, expected] of [
    ['mixed.glb', /1 个网格.*3 个点/], ['mixed.obj', /1 个网格.*3 个点/],
    ['mesh.ply', /1 个网格/], ['points.ply', /2 个点/],
  ]) {
    await openFile(join(dir, name), '.model-footer')
    assert.match(await evaluate('document.querySelector(".model-footer").textContent'), expected)
    if (name === 'mesh.ply') {
      assert.equal(await evaluate('!!document.querySelector("[aria-label=点大小]")'), false)
      await evaluate('Array.from(document.querySelectorAll(".point-appearance button")).find(b => b.textContent === "查看顶点").click()')
      await until(() => evaluate('document.querySelector("[aria-label=点大小]")?.value === "12"'), 'vertex view retains point size')
    } else {
      assert.equal(await evaluate('document.querySelector("[aria-label=点大小]").value'), '12')
    }
  }
  const pointsMs = await openFile(join(dir, 'million.pcd'), '.model-footer')
  assert.match(await evaluate('document.querySelector(".model-footer").textContent'), /1,000,000 个点/)
  await evaluate(`(() => { const range = document.querySelector('[aria-label="点大小"]'); range.value = '5'; range.dispatchEvent(new Event('input')); })()`)
  assert.match(await evaluate('document.querySelector(".point-size-controls").textContent'), /5 px/)

  const beforeRotation = (await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 35 })).data
  const [x, y] = await evaluate('(() => { const b = document.querySelector("canvas").getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()')
  await evaluate(`(() => { window.rotationFrames = 0; window.measureRotation = true; const tick = () => { if (window.measureRotation) { window.rotationFrames++; requestAnimationFrame(tick); } }; requestAnimationFrame(tick); })()`)
  const rotating = performance.now()
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y })
  for (let i = 0; i < 48; i++) {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: x + Math.sin(i / 7) * 130, y: y + Math.cos(i / 7) * 90 })
    await sleep(17)
  }
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x, y })
  const frames = await evaluate('window.measureRotation = false; window.rotationFrames')
  const elapsed = performance.now() - rotating
  assert.notEqual((await cdp('Page.captureScreenshot', { format: 'jpeg', quality: 35 })).data, beforeRotation)
  const peakMiB = Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-Process -Name '${appArgs.length ? 'electron' : 'TraceField'}' | Measure-Object PeakWorkingSet64 -Sum).Sum / 1MB`], { encoding: 'utf8', windowsHide: true }).trim())
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ rasterMs, pointsMs, rotationFramesPerSecond: Math.round(frames * 1000 / elapsed), sumOfProcessPeakWorkingSetsMiB: Math.round(peakMiB) }))
} finally {
  socket?.close()
  child.kill()
  await sleep(250)
  await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {})
}
