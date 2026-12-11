import { defaultTimeParameters, validTimeParameters, type TimeParameters } from './timeEstimate'

export interface TimeProfile { id: string; name: string; parameters: TimeParameters; updatedAt: number }
export const maxTimeProfiles = 20

export function copyTimeParameters(value: TimeParameters): TimeParameters {
  return { feedMode: value.feedMode, feedUnit: value.feedUnit, workSpeed: value.workSpeed,
    rapidSpeed: value.rapidSpeed, zSpeed: value.zSpeed, acceleration: value.acceleration,
    pointMs: value.pointMs, instructionMs: value.instructionMs, extraSeconds: value.extraSeconds,
    copies: value.copies, calibrationFactor: value.calibrationFactor ?? 1 }
}

export function cleanTimeProfiles(value: unknown): TimeProfile[] {
  if (!Array.isArray(value)) return []
  const ids = new Set<string>()
  const result: TimeProfile[] = []
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id || raw.id.length > 100
      || ids.has(raw.id) || typeof raw.name !== 'string' || !raw.name.trim()
      || !raw.parameters || typeof raw.parameters !== 'object' || !validTimeParameters(raw.parameters)) continue
    ids.add(raw.id)
    result.push({ id: raw.id, name: raw.name.trim().slice(0, 60), parameters: copyTimeParameters(raw.parameters),
      updatedAt: Number.isFinite(raw.updatedAt) && raw.updatedAt >= 0 ? raw.updatedAt : 0 })
    if (result.length === maxTimeProfiles) break
  }
  return result
}

export function createTimeProfile(name: string, parameters: TimeParameters = defaultTimeParameters,
  id: string = crypto.randomUUID(), updatedAt = Date.now()): TimeProfile {
  if (!name.trim() || !validTimeParameters(parameters)) throw new Error('请填写配置名称和有效的估算参数。')
  return { id, name: name.trim().slice(0, 60), parameters: copyTimeParameters(parameters), updatedAt }
}

export function saveTimeProfile(profiles: TimeProfile[], profile: TimeProfile): TimeProfile[] {
  const existing = cleanTimeProfiles(profiles), replacement = cleanTimeProfiles([profile])[0]
  if (!replacement) throw new Error('配置无效。')
  const index = existing.findIndex(item => item.id === replacement.id)
  if (index === -1) {
    if (existing.length >= maxTimeProfiles) throw new Error('最多保存 20 组配置，请先删除不再使用的配置。')
    return [...existing, replacement]
  }
  return existing.map((item, i) => i === index ? replacement : item)
}
