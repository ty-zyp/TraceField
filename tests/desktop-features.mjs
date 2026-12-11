import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { launch } from './electronHarness.mjs'

const dir = await mkdtemp(join(tmpdir(), 'tracefield-features-'))
const profile = join(dir, 'profile')
const source = join(dir, 'layers.gcode')
await writeFile(source, 'G90\nM4S500\nG1X10\nG3X0Y10I-10J0\nG0Z5\nG1Y20\nM2')
let session
const start = () => launch(profile, process.argv[2], process.argv[2] ? '' : '.')
try {
  session = await start()
  const { renderer: r, main: m, until } = session
  await session.open(source)
  for (let i = 0; i < 12; i++) {
    await session.open(source)
    await r.evaluate('new Promise(resolve => setTimeout(resolve, 40))')
    assert.equal(await r.evaluate('!!document.querySelector(".file-progress")'), false, 'late IPC progress must not reappear after loading')
  }
  const version = await r.evaluate('(await window.viewer.initialize()).info.version')
  assert.equal(version, JSON.parse(await readFile('package.json', 'utf8')).version)
  await r.evaluate('document.querySelector("[aria-label=下一条运动指令]").click()')
  assert.match(await r.evaluate('document.querySelector(".coordinates").textContent'), /X\s*10\.000/)
  await r.evaluate('document.querySelector("[aria-label=下一条运动指令]").click()')
  assert.match(await r.evaluate('document.querySelector(".coordinates").textContent'), /Y\s*10\.000/)
  assert.equal(await r.evaluate('document.querySelector(".source-row.active span").textContent'), '4')
  await r.evaluate('document.querySelector("[aria-label=上一条运动指令]").click()')
  assert.equal(await r.evaluate('document.querySelector(".source-row.active span").textContent'), '3')
  await r.evaluate(`(() => { const input = document.querySelector('[aria-label="跳转行号"]'); input.value = '6'; input.dispatchEvent(new Event('input')); document.querySelector('.source-navigation').dispatchEvent(new Event('submit', { cancelable: true })); })()`)
  assert.match(await r.evaluate('document.querySelector(".coordinates").textContent'), /Y\s*20\.000.*Z\s*5\.000/)
  await r.evaluate(`(() => { const select = document.querySelector('[aria-label="按 Z 层定位"]'); select.value = '3'; select.dispatchEvent(new Event('change')); })()`)
  assert.match(await r.evaluate('document.querySelector(".coordinates").textContent'), /X\s*10\.000.*Z\s*0\.000/)
  await writeFile(source, 'G1X77\nM2')
  await until(() => r.evaluate('document.querySelector(".file-changed")?.textContent.includes("原文件已更新")'), 'external file change')
  assert(await r.evaluate('document.querySelector(".source-window").textContent.includes("G3X0Y10")'))
  await r.evaluate('document.querySelector(".desktop-tools-button").click()')
  assert(await r.evaluate('document.querySelector(".desktop-dialog dl").textContent.includes("完整预览路径")'))
  const png = join(dir, 'view.png'), report = join(dir, 'report.txt'), diagnostics = join(dir, 'diagnostics.json')
  for (const [label, file] of [['导出视口截图', png], ['导出解析报告', report]]) {
    await m.evaluate(`electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(file)} }); true`)
    await r.evaluate(`Array.from(document.querySelectorAll('.desktop-dialog button')).find(b => b.textContent === ${JSON.stringify(label)}).click()`)
    await until(() => r.evaluate('document.querySelector(".export-status")?.textContent === "已保存。"'), label)
    assert((await readFile(file)).length > 100)
  }
  assert.equal((await readFile(png)).subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  await mkdir('release/verification', { recursive: true })
  await writeFile('release/verification/exported-viewport.png', await readFile(png))
  await writeFile('release/verification/file-info.png', Buffer.from((await r.call('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  assert.match(await readFile(report, 'utf8'), /G-code|预览路径长度/)
  await m.evaluate("electron.dialog.showSaveDialog = async () => ({ canceled: true }); true")
  await r.evaluate(`Array.from(document.querySelectorAll('.desktop-dialog button')).find(b => b.textContent === '导出视口截图').click()`)
  await until(() => r.evaluate('document.querySelector(".export-status")?.textContent === "已取消导出。"'), 'cancel export')
  await r.evaluate('document.querySelectorAll(".desktop-dialog nav button")[1].click()')
  await r.evaluate(`(() => { const select = document.querySelector('.preference-row select'); select.value = 'orbit'; select.dispatchEvent(new Event('change')); })()`)
  await until(() => r.evaluate('(await window.viewer.initialize()).preferences.defaultView === "orbit"'), 'preferences saved')
  await r.evaluate('document.querySelectorAll(".desktop-dialog nav button")[2].click()')
  assert.match(await r.evaluate('document.querySelector(".desktop-dialog h3").textContent'), new RegExp(version.replaceAll('.', '\\.')))
  await m.evaluate(`electron.dialog.showSaveDialog = async () => ({ canceled: false, filePath: ${JSON.stringify(diagnostics)} }); true`)
  await r.evaluate(`Array.from(document.querySelectorAll('.desktop-dialog button')).find(b => b.textContent === '导出诊断信息').click()`)
  await until(() => r.evaluate('document.querySelector(".export-status")?.textContent === "已保存。"'), 'diagnostic export')
  assert.equal(JSON.parse(await readFile(diagnostics, 'utf8')).version, version)
  await r.evaluate('document.querySelector(".desktop-dialog").close(); document.querySelector(".reload-button").click()')
  await until(() => r.evaluate('document.querySelector(".source-window")?.textContent.includes("G1X77")'), 'reload latest')
  assert.equal(await r.evaluate('!!document.querySelector(".file-changed")'), false)
  await m.evaluate("electron.BrowserWindow.getAllWindows()[0].setBounds({ x: 80, y: 90, width: 1040, height: 760 }); true")
  await session.close(); session = undefined
  const saved = JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'))
  assert.equal(saved.preferences.defaultView, 'orbit')
  assert.equal(saved.window.width, 1040)
  session = await start()
  const state = await session.renderer.evaluate('window.viewer.initialize()')
  assert.equal(state.preferences.defaultView, 'orbit')
  assert.equal(state.recent[0].name, 'layers.gcode')
  assert(Math.abs(await session.main.evaluate("electron.BrowserWindow.getAllWindows()[0].getBounds().width") - 1040) <= 5, 'restored bounds allow Windows DPI rounding')
  await session.renderer.evaluate('document.querySelector(".recent-list button").click()')
  await session.until(() => session.renderer.evaluate('document.querySelector(".source-window")?.textContent.includes("G1X77")'), 'recent file reopen')
  await rm(source)
  await session.until(() => session.renderer.evaluate('document.querySelector(".file-changed")?.textContent.includes("原文件已移走")'), 'missing original')
  await session.renderer.evaluate('window.viewer.clearRecent()')
  assert.equal((await session.renderer.evaluate('window.viewer.initialize()')).recent.length, 0)
  console.log(JSON.stringify({ passed: ['step', 'arc', 'line', 'layer', 'snapshot', 'change alert', 'reload', 'PNG', 'report', 'cancel export', 'diagnostics', 'preferences restart', 'window restart', 'recent reopen', 'missing file', 'clear recent'], version }))
} finally {
  await session?.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}

