import cinemeta from './manifests/cinemeta.json' with { type: 'json' }
import torrentio from './manifests/torrentio.json' with { type: 'json' }

export const addonOrigins = {
  cinemeta: 'https://v3-cinemeta.strem.io',
  torrentio: 'https://torrentio.strem.fun',
} as const

export const defaultAddons = [
  { baseUrl: addonOrigins.cinemeta, manifest: cinemeta },
  { baseUrl: addonOrigins.torrentio, manifest: torrentio },
] as const
