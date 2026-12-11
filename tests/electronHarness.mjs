import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'

async function port() {
  return new Promise((resolve, reject) => {
    const server = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const value = server.address().port
      server.close(() => resolve(value))
    })
  })
}
async function connect(url) {
  const socket = new WebSocket(url)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  let next = 0
  const pending = new Map()
  socket.onmessage = event => {
    const message = JSON.parse(event.data)
    if (!pending.has(message.id)) return
    const { resolve, reject, timer } = pending.get(message.id)
    pending.delete(message.id); clearTimeout(timer)
    if (message.error) reject(new Error(message.error.message))
    else resolve(message.result)
  }
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++next
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('CDP timeout: ' + method)) }, 120_000)
    pending.set(id, { resolve, reject, timer })
    socket.send(JSON.stringify({ id, method, params }))
  })
  const evaluate = async expression => {
    const result = await call('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true,
      replMode: expression.startsWith('(await ') || expression.startsWith('await ') })
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text)
    return result.result.value
  }
  return { call, evaluate, close() { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('Session closed')) }; pending.clear(); socket.close() } }
}
export async function launch(profile, exe = 'node_modules/electron/dist/electron.exe', app = '.') {
  const rendererPort = await port(), mainPort = await port()
  const child = spawn(resolve(exe), [...(app ? [resolve(app)] : []), '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion',
    '--remote-debugging-address=127.0.0.1', `--remote-debugging-port=${rendererPort}`, `--inspect=127.0.0.1:${mainPort}`,
    `--user-data-dir=${profile}`], { windowsHide: true, stdio: 'ignore' })
  let error
  child.once('error', value => { error = value })
  async function until(check, label, timeout = 60_000) {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      if (error) throw error
      if (child.exitCode !== null) throw new Error('App exited: ' + child.exitCode)
      const value = await check()
      if (value) return value
      await sleep(50)
    }
    throw new Error('Timeout: ' + label)
  }
  async function target(port, page) {
    return until(async () => {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
        return list.find(item => !page || item.type === 'page' && item.url.includes('index.html'))
      } catch { return null }
    }, 'debug endpoint')
  }
  let main, renderer
  try {
    main = await connect((await target(mainPort, false)).webSocketDebuggerUrl)
    renderer = await connect((await target(rendererPort, true)).webSocketDebuggerUrl)
    await until(() => renderer.evaluate('!!document.querySelector("canvas")'), 'viewport')
    await main.evaluate("globalThis.electron = process.getBuiltinModule('module').createRequire(process.cwd() + '/package.json')('electron'); true")
    return {
      main, renderer, until, pid: child.pid,
      async open(path, timeout = 120_000) {
        const { root } = await renderer.call('DOM.getDocument')
        const { nodeId } = await renderer.call('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' })
        const start = performance.now()
        await renderer.call('DOM.setFileInputFiles', { nodeId, files: [path] })
        try { await until(async () => {
          const status = await renderer.evaluate(`({ ready: !!document.querySelector('.source-heading, .model-footer') && !document.querySelector('.placeholder[role=status], .file-progress'), error: document.querySelector('.alert[role=alert]')?.textContent })`)
          if (status.error) throw new Error(status.error)
          return status.ready
        }, 'open ' + path, timeout) } catch (error) {
          console.error('Open failure UI:', await renderer.evaluate('document.body.innerText'))
          throw error
        }
        return Math.round(performance.now() - start)
      },
      async close() {
        await main.evaluate("setTimeout(() => electron.app.quit(), 50); true").catch(() => {})
        main.close(); renderer.close()
        if (child.exitCode === null) await Promise.race([new Promise(resolve => child.once('exit', resolve)), sleep(5000)])
        if (child.exitCode === null) child.kill()
      },
    }
  } catch (failure) { main?.close(); renderer?.close(); child.kill(); throw failure }
}
