import type { Participant, RoomSession } from '../../core/room/roomModels'

/**
 * The Android `RoomNamePool` from TogetherScreen.kt, minus names that read as UI words.
 * The dice in the lobby rolls one of these.
 */
export const roomNamePool = [
  'Nova', 'Pixel', 'Mango', 'Echo', 'Juno', 'Comet', 'Willow', 'Atlas',
  'Jasper', 'Luna', 'Milo', 'Onyx', 'Pepper', 'Rune', 'Sage', 'Tango',
  'Vesper', 'Wren', 'Zephyr', 'Biscuit', 'Cinder', 'Dune', 'Ember', 'Fig',
] as const

/**
 * `randomRoomName(excluding)` from TogetherScreen.kt: never rolls the name already in the
 * field, ignoring case, so the dice always visibly changes something.
 */
export function randomRoomName(excluding: string, random: () => number = Math.random): string {
  const excluded = excluding.trim().toLowerCase()
  const options = roomNamePool.filter((name) => name.toLowerCase() !== excluded)
  const index = Math.min(options.length - 1, Math.max(0, Math.floor(random() * options.length)))
  return options[index]
}

/** `rosterStatus` from TogetherScreen.kt, in its priority order. */
export function rosterStatus(participant: Participant, isHost: boolean): string {
  if (participant.self && isHost) return 'You (host)'
  if (participant.self) return 'You'
  if (!participant.connected) return 'Reconnecting…'
  if (participant.id === 'host') return 'Host'
  return 'Guest'
}

/** A failed join names what actually happened; "Connection interrupted" is the last resort. */
export function roomOutcomeTitle(room: RoomSession): string {
  const message = room.message?.toLowerCase() ?? ''
  const removed = message.includes('removed') || message.includes('kicked')
  if (room.phase === 'ended') return removed ? 'You were removed' : 'The room ended'
  if (room.reason === 'not-found' || messageIncludes(message, "isn't active", 'not open', 'not found')) {
    return "Room isn't active"
  }
  if (removed) return 'You were removed'
  if (room.reason === 'full' || message.includes('full')) return 'Room is full'
  if (room.reason === 'host-away' || message.includes('reconnecting')) return 'The host is reconnecting'
  if (messageIncludes(message, 'same wi-fi', 'could not stay connected')) return "Can't reach the host"
  if (messageIncludes(message, 'sync server', 'relay')) return "Can't reach the relay"
  return 'Connection interrupted'
}

/** Plain-language follow-up under the outcome title; raw protocol text only as a last resort. */
export function roomOutcomeDetail(room: RoomSession): string {
  const message = room.message?.toLowerCase() ?? ''
  const removed = message.includes('removed') || message.includes('kicked')
  const code = room.code.trim() || 'that room'
  if (room.phase === 'ended') {
    return removed
      ? "The host removed you, so you can't rejoin this room."
      : 'The host ended the screening.'
  }
  if (room.reason === 'not-found' || messageIncludes(message, "isn't active", 'not open', 'not found')) {
    return `Room ${code} isn't active right now. Ask the host for a new link.`
  }
  if (removed) return 'The host removed you from this room.'
  if (room.reason === 'full' || message.includes('full')) {
    return 'The room already has eight guests. Ask the host to make room.'
  }
  if (room.reason === 'host-away' || message.includes('reconnecting')) {
    return 'The host is reconnecting. Try again in a moment.'
  }
  if (messageIncludes(message, 'same wi-fi', 'could not stay connected')) {
    return "Make sure you're on the host's Wi-Fi and the room is still open."
  }
  if (messageIncludes(message, 'sync server', 'relay')) return 'Check your connection and try again.'
  if (!room.message?.trim()) return 'Check your connection and try again.'
  return room.message ?? 'Check your connection and try again.'
}

function messageIncludes(message: string, ...needles: readonly string[]): boolean {
  return needles.some((needle) => message.includes(needle))
}
