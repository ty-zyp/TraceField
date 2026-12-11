import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { launch } from './electronHarness.mjs'

// The test installers MUST use the isolated app ID/name and no shortcuts; never target a user's installation.
const root = resolve('release/installer-validation-isolated')
const previous = join(root, 'previous', 'TraceField Validation-0.1.2-Setup-x64.exe')
const latest = join(root, 'latest', 'TraceField Validation-0.1.3-Setup-x64.exe')
const destination = join(root, 'installed')
const profile = join(root, 'profile')
const executable = join(destination, 'TraceField Validation.exe')
const uninstall = join(destination, 'Uninstall TraceField Validation.exe')
await mkdir(root, { recursive: true })
assert(!(await stat(destination).catch(() => null)), 'Use a fresh isolated test directory.')
let session
let installed = false
async function run(path, args) {
  const child = spawn(path, args, { windowsHide: true, stdio: 'ignore' })
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject); child.once('exit', resolve)
    setTimeout(() => reject(new Error('Installer timed out; inspect the isolated installer.')), 120_000).unref()
  })
  assert.equal(exitCode, 0, path)
}
async function install(path) {
  await run(path, ['/S', '/D=' + destination])
  installed = true
  assert((await stat(executable)).isFile())
}
try {
  await install(previous)
  session = await launch(profile, executable, '')
  assert.equal(await session.main.evaluate('electron.app.getVersion()'), '0.1.2')
  await session.close(); session = undefined
  await install(latest)
  session = await launch(profile, executable, '')
  const api = () => session.renderer.evaluate('window.viewer.initialize()')
  assert.equal((await api()).info.version, '0.1.3')
  await session.renderer.evaluate(`(async () => { const state = await window.viewer.initialize(); await window.viewer.savePreferences({ ...state.preferences, pointSize: 9, defaultView: 'orbit' }); })()`)
  await session.close(); session = undefined
  const settings = JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8'))
  assert.equal(settings.preferences.pointSize, 9)
  await install(latest)
  session = await launch(profile, executable, '')
  assert.equal((await api()).preferences.pointSize, 9)
  assert.equal((await api()).preferences.defaultView, 'orbit')
  await session.close(); session = undefined
  await run(uninstall, ['/S'])
  for (let i = 0; i < 100 && await stat(executable).catch(() => null); i++) await sleep(100)
  assert(!(await stat(executable).catch(() => null)), 'Uninstaller removes the installed program')
  assert.equal(JSON.parse(await readFile(join(profile, 'settings.json'), 'utf8')).preferences.pointSize, 9)
  installed = false
  await writeFile(join(root, 'results.json'), JSON.stringify({ installed: '0.1.2', upgraded: '0.1.3', reinstallPreservesSettings: true,
    uninstalled: true, profilePreserved: true, isolation: 'different app ID/executable; no shortcuts; independent profile' }, null, 2))
  console.log('Installer passed: 0.1.2 install → 0.1.3 upgrade → reinstall → uninstall; settings retained.')
} finally {
  await session?.close()
  if (installed && await stat(uninstall).catch(() => null)) await run(uninstall, ['/S']).catch(error => console.error('Isolated uninstall needs attention:', error))
}
