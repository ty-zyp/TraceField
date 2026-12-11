import type { LinearParser, ParseOptions, PathData, XYZ } from './gcode'
import { buildRepeatDisplay, type PathRun, type RepeatBlock } from './gcodeTimeline'

type Mark = ReturnType<LinearParser['mark']>
type State = ReturnType<LinearParser['snapshot']>
const defaultBufferBytes = 64 * 1024 * 1024
const maxReplayLines = 20_000_000

function translatedPass(before: State, after: State): XYZ | null {
  const sameModal = before.modal === after.modal || after.motionIndependent && before.modalExceptMotion === after.modalExceptMotion
  if (!sameModal || before.errors !== after.errors) return null
  const delta = after.end.map((value, axis) => value - before.end[axis]) as XYZ
  // An axis reset by an absolute move must return to the same starting state.
  // All remaining axes only receive relative moves, so the whole pass translates uniformly.
  if (delta.some((value, axis) => value !== 0 && after.absoluteWrites[axis] !== before.absoluteWrites[axis])) return null
  return delta
}

function control(source: string) {
  const raw = source.trim()
  if (raw.startsWith('#') || raw.startsWith(':')) return ''
  return raw.replace(/\([^()]*\)/g, '').split(';', 1)[0].replace(/\s/g, '').toUpperCase().replace(/^N\d+/, '')
}

/** Stream the file once and retain only the active loop body. Reuse steady passes algebraically. */
export function* parseRepeatedLines(core: LinearParser, options: ParseOptions): Generator<void, PathData, string | null> {
  const runs: PathRun[] = []
  const loops: RepeatBlock[] = []
  let mark = core.mark()
  let total = 0
  let line = options.resume?.line ?? 0
  let replayedLines = options.resume?.replayedLines ?? 0
  let loopLimited = false
  let loop: { line: number; count: number; body: string[] | null; bytes: number; depth: number; before: State; mark: Mark } | undefined
  const flush = (from: Mark, count = 1, offset: XYZ = [0, 0, 0], block?: number, iteration = 1) => {
    const to = core.mark()
    if (!options.overview && to.index > from.index) {
      const end = total + (to.distance - from.distance) * count
      runs.push({ first: from.index, last: to.index, start: total, end, count, offset, loop: block, iteration })
      total = end
    }
    mark = to
  }
  const disableLoop = (reason: string) => {
    if (!loop) return
    core.recordIgnored(loop.line, reason)
    loop.body = null
  }
  const bufferLine = (source: string) => {
    if (!loop?.body) return
    loop.bytes += source.length * 2 + 16
    if (loop.bytes > (options.loopBufferBytes ?? defaultBufferBytes)) {
      disableLoop('循环体超过 64 MiB 缓存保护上限，已按源码顺序预览一遍；后续位置可能不同。')
    } else loop.body.push(source)
  }

  for (let source = yield; source !== null; source = yield) {
    // A checkpoint deliberately excludes an active loop body and its partial pass.
    // Restore before M98 instead when a requested range lies inside that block.
    if (!loop && line > 0 && line % (options.checkpointInterval ?? 65_536) === 0) {
      options.onCheckpoint?.({ line, state: core.checkpoint(), replayedLines })
    }
    line++
    // A range may end inside a loop. Read through its M99 so all requested occurrences retain their real state.
    if (line > (options.last ?? Infinity) && !loop) break
    const command = control(source)
    if (/^M0*98(?![\d.])/.test(command)) {
      if (loop) {
        if (!loop.depth) disableLoop('暂不支持嵌套重复加工块，已按源码顺序预览一遍。')
        loop.depth++
        continue
      }
      const match = command.match(/^M0*98L(\d+)$/)
      const count = Number(match?.[1])
      if (command.includes('P')) {
        core.recordIgnored(line, '暂不支持 M98 P 编号子程序调用，已跳过。')
        continue
      }
      flush(mark)
      loop = { line, count, body: [], bytes: 0, depth: 0, before: core.snapshot(), mark: core.mark() }
      core.beginPass()
      if (!match || !Number.isSafeInteger(count) || count < 1 || count > 1_000_000_000) {
        disableLoop('M98 重复次数须为 1～1000000000 的整数，已按源码顺序预览一遍。')
      }
      continue
    }
    if (/^M0*99(?![\d.])/.test(command)) {
      if (command !== 'M99' && !/^M0+99$/.test(command)) {
        core.recordIgnored(line, 'M99 不支持附加参数，已跳过。')
        // Keep the physical source offset when replaying the remaining body.
        bufferLine('')
        continue
      }
      if (!loop) { core.recordIgnored(line, 'M99 缺少配对的 M98，已跳过。'); continue }
      if (loop.depth) { loop.depth--; continue }
      if (loop.body) {
        const block = line >= (options.first ?? 1) ? loops.length : undefined
        if (block !== undefined) loops.push({ line: loop.line, endLine: line, count: loop.count })
        let before = loop.before
        let from = loop.mark
        for (let iteration = 1; iteration <= loop.count; iteration++) {
          const offset = translatedPass(before, core.snapshot())
          if (offset || iteration === loop.count) {
            const count = offset ? loop.count - iteration + 1 : 1
            flush(from, count, offset ?? [0, 0, 0], block, iteration)
            if (offset) core.translate(offset, count - 1)
            break
          }
          flush(from, 1, [0, 0, 0], block, iteration)
          if (replayedLines + loop.body.length > maxReplayLines) {
            core.recordIgnored(loop.line, '循环状态无法复用且超过执行保护上限，剩余次数已跳过。')
            if (block !== undefined) loops[block].count = iteration
            break
          }
          before = core.snapshot()
          from = core.mark()
          core.beginPass()
          let stopped = false
          for (let index = 0; index < loop.body.length; index++) {
            replayedLines++
            if (!core.push(loop.body[index], loop.line + index + 1, false)) { stopped = true; break }
          }
          if (stopped) {
            flush(from, 1, [0, 0, 0], block, iteration + 1)
            loopLimited = core.finish().limitReached
            loop = undefined
            break
          }
        }
        if (!loop) break
      } else flush(loop.mark)
      loop = undefined
      continue
    }
    bufferLine(source)
    if (!core.push(source, line)) {
      loopLimited = !!loop && core.finish().limitReached
      if (loop) { flush(loop.mark); loop = undefined }
      break
    }
  }
  if (loop) {
    core.recordIgnored(loop.line, '重复加工块缺少 M99，已按源码顺序预览一遍。')
    flush(loop.mark)
  }
  flush(mark)
  const path = core.finish()
  path.loopLimited = loopLimited
  if (loops.length) {
    path.loops = loops
    if (!options.overview) {
      path.runs = runs
      path.totalDistance = total
      buildRepeatDisplay(path)
    }
  }
  return path
}
