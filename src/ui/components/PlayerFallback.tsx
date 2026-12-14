import { useEffect, useRef } from 'react'

/** Full-screen placeholder while the lazy Player chunk downloads; takes focus because the shell is inert. */
export function PlayerFallback() {
  const surface = useRef<HTMLElement>(null)
  useEffect(() => { surface.current?.focus({ preventScroll: true }) }, [])
  return (
    <section className="player-surface" role="dialog" aria-modal="true" aria-label="Player" aria-busy="true" tabIndex={-1} ref={surface} />
  )
}
