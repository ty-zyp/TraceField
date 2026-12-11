export interface InteractionSensitivity { rotationSensitivity: number; zoomSensitivity: number }

export const minInteractionSensitivity = 0.1
export const maxInteractionSensitivity = 3
export const defaultInteractionSensitivity: InteractionSensitivity = { rotationSensitivity: 1, zoomSensitivity: 1 }

export function isInteractionSensitivity(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
    && value >= minInteractionSensitivity && value <= maxInteractionSensitivity
}

export function cleanInteractionSensitivity(value: unknown): InteractionSensitivity {
  const input = value && typeof value === 'object' ? value as Partial<InteractionSensitivity> : {}
  return {
    rotationSensitivity: isInteractionSensitivity(input.rotationSensitivity) ? input.rotationSensitivity : 1,
    zoomSensitivity: isInteractionSensitivity(input.zoomSensitivity) ? input.zoomSensitivity : 1,
  }
}
