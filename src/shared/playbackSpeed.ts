export const minPlaybackSpeed = 0.0001
export const maxPlaybackSpeed = 40
export const playbackSpeedPresets: readonly number[] = [0.0001, 0.001, 0.01, 0.05, 0.1, 0.25, 0.5, 1, 2, 4, 8, 16, 40]

const sliderMaximum = 1000
const logarithmicSpan = Math.log(maxPlaybackSpeed / minPlaybackSpeed)
const defaultSliderPosition = Math.log(1 / minPlaybackSpeed) / logarithmicSpan * sliderMaximum

export function isPlaybackSpeed(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= minPlaybackSpeed && value <= maxPlaybackSpeed
}

/** A logarithmic range keeps low speeds reachable across more than five orders of magnitude. */
export function speedFromSlider(position: number): number {
  if (typeof position !== 'number' || !Number.isFinite(position)) return 1
  if (position <= 0) return minPlaybackSpeed
  if (position >= sliderMaximum) return maxPlaybackSpeed
  const speed = minPlaybackSpeed * Math.exp(position / sliderMaximum * logarithmicSpan)
  return Math.max(minPlaybackSpeed, Math.min(maxPlaybackSpeed, Number(speed.toFixed(4))))
}

export function sliderFromSpeed(speed: number): number {
  if (!isPlaybackSpeed(speed)) return defaultSliderPosition
  if (speed === minPlaybackSpeed) return 0
  if (speed === maxPlaybackSpeed) return sliderMaximum
  return Math.log(speed / minPlaybackSpeed) / logarithmicSpan * sliderMaximum
}

export function formatPlaybackSpeed(speed: number): string {
  return Number((isPlaybackSpeed(speed) ? speed : 1).toFixed(4)).toString() + '×'
}
