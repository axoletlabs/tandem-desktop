/**
 * The coarse machine facts the desktop reports with every batch: operating system, chip family,
 * screen in logical pixels, density, language and optionally the GPU. Nothing here identifies the
 * machine or its owner: no hostname, no username, no serial, no machine ID. Every string is
 * stripped to plain characters and capped, so an odd vendor value can never smuggle anything else
 * in. The server keeps only the latest set per install, so an OS update shows without a new user.
 */
export interface Device {
  /** Operating system and release, for example "Windows 11", "macOS 15" or "Linux 6.8". */
  os: string
  /** Processor family, for example x86_64 or aarch64. */
  abi: string
  /** Window or screen width in logical pixels. */
  w: number
  /** Window or screen height in logical pixels. */
  h: number
  /** Device pixel ratio as a whole number, the desktop counterpart of densityDpi. */
  dpi: number
  /** Two-letter language, lowercased on the way out. */
  l: string
  /** GPU name when it is available; the adapter string is capped and stripped like the rest. */
  gpu?: string
}

const osMax = 24
const abiMax = 16
const languageMax = 8
const gpuMax = 48
const widthMax = 16_384
const heightMax = 16_384
const dpiMax = 1_000

/** Strips anything that is not a plain word character, collapses whitespace and caps the length. */
export function deviceText(value: unknown, max: number): string {
  if (typeof value !== 'string') return ''
  return value
    .replace(/[^\p{L}\p{N} ._+\-()]/gu, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, max)
}

function deviceNumber(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0
  return Math.min(Math.max(Math.round(value), 0), max)
}

/** The compact device object as it goes over the wire; missing GPU is left out, not sent empty. */
export function sanitizeDevice(raw: Device | null | undefined): Device {
  const gpu = deviceText(raw?.gpu, gpuMax)
  const device: Device = {
    os: deviceText(raw?.os, osMax),
    abi: deviceText(raw?.abi, abiMax),
    w: deviceNumber(raw?.w, widthMax),
    h: deviceNumber(raw?.h, heightMax),
    dpi: deviceNumber(raw?.dpi, dpiMax),
    l: deviceText(raw?.l, languageMax).toLowerCase(),
  }
  if (gpu.length > 0) device.gpu = gpu
  return device
}
