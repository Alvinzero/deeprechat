import { z } from 'zod'

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message)
    this.status = status
    this.details = details
  }
}

export const uuid = z.uuid()
export const text = max => z.string().trim().max(max)
export const now = () => new Date().toISOString()
export const boundedInt = (value, fallback, max) => {
  const n = Number(value)
  return Number.isInteger(n) && n > 0 && n <= max ? n : fallback
}
export const shaDay = (date = new Date()) => new Date(date.getTime() + 8 * 3600_000).toISOString().slice(0, 10)
