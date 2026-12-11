import { lanRoomPort } from './roomModels'
import type { JoinTarget } from './roomModels'

const webBase = 'https://tandem.axolet.com'
const webLink = /^https?:\/\/(?:www\.)?tandem\.axolet\.com\/j\/([a-z0-9]{6})\/?(?:\?([^#\s]*))?$/i
const localUri = /^tandem:\/\/([^\s/:]+):(\d{1,5})\/([a-z0-9]{6})\/?$/i
const relayUri = /^tandem:\/\/join\/([a-z0-9]{6})\/?$/i
const plainAddress = /^([^\s/:]+):(\d{1,5})[\s,;/|·-]*([a-z0-9]{6})$/i
const bareCode = /^[a-z0-9]{6}$/i
const hostPattern = /^[a-z0-9.-]+$/i
const hostPort = /^([^:\s]+):(\d{1,5})$/

function relayTarget(code: string): JoinTarget {
  return { code: code.toUpperCase(), port: lanRoomPort }
}

function validPort(port: number): boolean {
  return Number.isInteger(port) && port > 0 && port <= 65535
}

function lanTarget(host: string, portText: string, code: string): JoinTarget | null {
  const port = Number(portText)
  return hostPattern.test(host) && validPort(port) ? { code: code.toUpperCase(), host, port } : null
}

function parseWebTarget(code: string, query: string): JoinTarget {
  const target = relayTarget(code)
  const rawHint = query.split('&').find((param) => param.split('=', 1)[0].toLowerCase() === 'h')
  if (!rawHint?.includes('=')) return target
  const hint = decodeHint(rawHint.slice(rawHint.indexOf('=') + 1))
  const address = hostPort.exec(hint)
  if (address) return lanTarget(address[1], address[2], code) ?? target

  const separator = hint.indexOf(':')
  const host = separator < 0 ? hint : hint.slice(0, separator)
  const portText = separator < 0 ? '' : hint.slice(separator + 1)
  const port = /^[+-]?\d+$/.test(portText) ? Number(portText) : lanRoomPort
  return hostPattern.test(host) ? { ...target, host, port: validPort(port) ? port : lanRoomPort } : target
}

function decodeHint(raw: string): string {
  try {
    return decodeURIComponent(raw.replaceAll('+', ' '))
  } catch {
    return raw
  }
}

export function parseJoinLink(raw: string | null | undefined): JoinTarget | null {
  const value = raw?.trim() ?? ''
  const web = webLink.exec(value)
  if (web) return parseWebTarget(web[1], web[2] ?? '')
  const direct = localUri.exec(value) ?? plainAddress.exec(value)
  if (direct) return lanTarget(direct[1], direct[2], direct[3])
  const relay = relayUri.exec(value)
  if (relay) return relayTarget(relay[1])
  return bareCode.test(value) ? relayTarget(value) : null
}

export function shareJoinLink(target: JoinTarget): string {
  const address = target.host?.trim()
  const url = `${webBase}/j/${target.code.trim().toUpperCase()}`
  return address ? `${url}?h=${address}:${target.port}` : url
}

export function describeJoinTarget(target: JoinTarget): string {
  const code = target.code.toUpperCase()
  const address = target.host?.trim()
  return address ? `${address}:${target.port}  ·  ${code}` : code
}
