import assert from 'node:assert/strict'
import { mkdir, mkdtemp, open, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir, cpus, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { launch } from './electronHarness.mjs'

const realFile = process.env.TRACEFIELD_REAL_FILE
assert(realFile, 'Set TRACEFIELD_REAL_FILE to a real large G-code file.')
const output = resolve(process.env.TRACEFIELD_PERFORMANCE_DIR ?? 'release/performance-20261123')
await mkdir(output, { recursive: true })
const root = await mkdtemp(join(tmpdir(), 'tracefield-performance-'))
const synthetic = join(root, 'synthetic-1GiB.gcode')
let session
const report = { date: new Date().toISOString(), cpu: cpus()[0].model, logicalCpus: cpus().length,
  ramGiB: Math.round(totalmem() / 1024 ** 3), real: { name: realFile.split(/[\\/]/).at(-1), bytes: (await stat(realFile)).size },
  synthetic: {}, stability: [], notes: ['1 GiB 文件为合成样本，不能代替真实 1 GiB 加工文件。', '动画帧回调率用于交互参考，不等于显卡实际渲染帧率。'] }
const save = () => writeFile(join(output, 'results.json'), JSON.stringify(report, null, 2))
try {
  session = await launch(join(root, 'profile'))
  const { renderer: r, main: m, until } = session
  const metrics = () => m.evaluate('electron.app.getAppMetrics().map(p => ({ type: p.type, pid: p.pid, memory: p.memory }))')
  report.version = (await r.evaluate('window.viewer.initialize()')).info.version
  report.real.loadMs = await session.open(realFile, 240_000)
  report.real.sourceLines = await r.evaluate('document.querySelector(".source-heading small").textContent')
  report.real.memory = await metrics()
  report.real.overview = await r.evaluate('document.querySelector(".reference-panel")?.textContent.includes("抽样显示") === true')
  console.log('real file loaded', report.real.loadMs, 'ms')
  await save()
  // Generate 16,777,216 short motion lines without keeping a 1 GiB string or buffer in memory.
  const a = 'G1X0Y0Z0S500'.padEnd(63, ' ') + '\n'
  const b = 'G1X1Y1Z0S250'.padEnd(63, ' ') + '\n'
  const block = Buffer.from((a + b).repeat(8192))
  const handle = await open(synthetic, 'wx')
  try { for (let i = 0; i < 1024; i++) { if (i === 1023) block[block.length - 1] = 32; await handle.writeFile(block) } } finally { await handle.close() }
  report.synthetic.bytes = (await stat(synthetic)).size
  assert.equal(report.synthetic.bytes, 1024 ** 3)
  report.synthetic.loadMs = await session.open(synthetic, 300_000)
  report.synthetic.sourceLines = await r.evaluate('document.querySelector(".source-heading small").textContent')
  report.synthetic.memory = await metrics()
  await save()
  assert.match(report.synthetic.sourceLines, /16,777,216/)
  for (const line of [8192001, 12345678, 16777200]) {
    await r.evaluate(`(() => { const input = document.querySelector('[aria-label="跳转行号"]'); input.value = '${line}'; input.dispatchEvent(new Event('input')); document.querySelector('.source-navigation').dispatchEvent(new Event('submit', { cancelable: true })); })()`)
    await until(() => r.evaluate(`document.querySelector('.source-row.active > span')?.textContent === '${line}' && !document.querySelector('.source-row.active .source-unavailable')`), 'source line ' + line)
    const visible = await r.evaluate('(() => { const row = document.querySelector(".source-row.active").getBoundingClientRect(); const pane = document.querySelector(".source-scroll").getBoundingClientRect(); return { top: row.top - pane.top, bottom: row.bottom - pane.top, height: pane.height }; })()')
    assert(visible.top >= -1 && visible.bottom <= visible.height + 1, 'jumped source line is visible: ' + JSON.stringify({ line, ...visible }))
  }
  report.synthetic.arbitraryLineJumps = true
  await r.evaluate(`(() => { const input = document.querySelector('[aria-label="跳转行号"]'); input.value = '16777216'; input.dispatchEvent(new Event('input')); document.querySelector('.source-navigation').dispatchEvent(new Event('submit', { cancelable: true })); })()`)
  await until(() => r.evaluate('document.querySelector(".source-row.active code")?.textContent.trim() === "G1X1Y1Z0S250"'), 'last source line')
  report.synthetic.lastLineRead = true
  const rangeStart = performance.now()
  await r.evaluate('document.querySelector(".navigation-hint button").click()')
  await until(() => r.evaluate('!!document.querySelector(".playback input[type=range]:enabled")'), 'final detail of 1 GiB source', 300_000)
  report.synthetic.finalRangeMs = Math.round(performance.now() - rangeStart)
  await r.evaluate('document.querySelector("[aria-label=下一条运动指令]").click()')
  assert.match(await r.evaluate('document.querySelector(".coordinates").textContent'), /X\s*1\.000.*Y\s*1\.000/)
  await save()
  console.log('synthetic loaded and last detail verified', report.synthetic.loadMs, report.synthetic.finalRangeMs, 'ms')
  // Ten-minute soak: repeat real-file loads, source jumps, playback and view rotations.
  const duration = Number(process.env.TRACEFIELD_SOAK_MS ?? 600_000)
  const started = Date.now()
  for (let cycle = 0; duration >= 0 && (Date.now() - started < duration || cycle < 3); cycle++) {
    const loadMs = await session.open(realFile, 240_000)
    await r.call('HeapProfiler.collectGarbage')
    const loaded = await metrics()
    await r.evaluate(`(() => { const input = document.querySelector('[aria-label="跳转行号"]'); input.value = '1000'; input.dispatchEvent(new Event('input')); document.querySelector('.source-navigation').dispatchEvent(new Event('submit', { cancelable: true })); })()`)
    const needsDetail = await r.evaluate('!!document.querySelector(".navigation-hint")')
    if (needsDetail) {
      await r.evaluate(`(() => { const size = Array.from(document.querySelectorAll('.preview input[type=number]')).find(input => input.max === '2000000'); if (size) { size.value = '50000'; size.dispatchEvent(new Event('input')); } document.querySelector('.navigation-hint button').click(); })()`)
      await until(() => r.evaluate('!!document.querySelector(".playback input[type=range]:enabled")'), 'soak detail', 240_000)
    }
    await r.evaluate('document.querySelector(".play-button")?.click()')
    await sleep(5000)
    await r.evaluate('document.querySelector(".play-button")?.click()')
    await r.evaluate(`Array.from(document.querySelectorAll('.view-tools button')).find(b => b.textContent === '三维').click()`)
    const [x, y] = await r.evaluate('(() => { const b = document.querySelector("canvas").getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()')
    await r.call('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', buttons: 1, clickCount: 1, x, y })
    for (let i = 0; i < 24; i++) { await r.call('Input.dispatchMouseEvent', { type: 'mouseMoved', button: 'left', buttons: 1, x: x + Math.sin(i / 5) * 100, y: y + Math.cos(i / 5) * 70 }); await sleep(20) }
    await r.call('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', buttons: 0, x, y })
    await r.call('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaY: -120, deltaX: 0 })
    assert.equal(await r.evaluate('!!document.querySelector(".alert[role=alert], .source-error")'), false)
    report.stability.push({ cycle, elapsedMs: Date.now() - started, loadMs, loaded })
    await save()
    console.log('soak cycle', cycle, 'elapsed', Math.round((Date.now() - started) / 1000), 's')
    await sleep(3000)
  }
  report.stabilityDurationMs = Date.now() - started
  await writeFile(join(output, 'viewport.png'), Buffer.from((await r.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  report.completed = true
  await save()
} catch (error) {
  report.error = String(error)
  if (session) {
    report.failureUI = await session.renderer.evaluate('document.body.innerText').catch(() => '')
    await writeFile(join(output, 'failure.png'), Buffer.from((await session.renderer.call('Page.captureScreenshot', { format: 'png' })).data, 'base64')).catch(() => {})
  }
  await save(); throw error
}
finally { await session?.close(); await rm(root, { recursive: true, force: true, maxRetries: 5 }) }
