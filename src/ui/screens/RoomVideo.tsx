import { useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { PlaybackSnapshot, RoomSession } from '../../core/room/roomModels'
import type { WatchRoom } from '../../core/room/watchRoom'
import { Feedback } from '../components/Feedback'

export interface Screening {
  url: string
  title: string
  poster?: string
}

interface RoomVideoProps {
  room: WatchRoom
  session: RoomSession
  screening?: Screening
  playerRef: RefObject<HTMLVideoElement | null>
}

export function RoomVideo({ room, session, screening, playerRef }: RoomVideoProps) {
  const snapshot = session.role === 'guest' ? session.lastState : undefined
  const url = session.role === 'guest' ? guestMediaUrl(snapshot?.streamUrl, session) : screening?.url

  if (!url && snapshot?.infoHash && !snapshot.end) {
    return <Feedback title="Waiting for a playable source" message="This screening uses a torrent source." />
  }
  if (!url && snapshot?.streamUrl && !snapshot.end) {
    return <Feedback title="Stream unavailable" message="The host can open an HTTPS stream for this room." />
  }
  if (!url) return null

  return (
    <RoomMedia key={url} room={room} session={session} playerRef={playerRef} snapshot={snapshot}
      media={{ url, title: screening?.title ?? snapshot?.title ?? 'Room screening', poster: screening?.poster ?? snapshot?.poster }} />
  )
}

export function mediaUrl(raw?: string): string | undefined {
  if (!raw) return
  const url = URL.parse(raw.trim())
  if (url && (url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url.href
}

function guestMediaUrl(raw: string | undefined, session: RoomSession): string | undefined {
  const valid = mediaUrl(raw)
  if (!valid) return
  const url = new URL(valid)
  if (url.protocol === 'https:') return url.href
  if (!session.local) return
  if (session.hostAddress) url.hostname = session.hostAddress
  return url.href
}

function RoomMedia({ room, session, playerRef, snapshot, media }: Omit<RoomVideoProps, 'screening'> & {
  snapshot?: PlaybackSnapshot
  media: Screening
}) {
  const aligned = useRef(false)
  const sequence = useRef(room.getSession().lastState?.seq ?? 0)
  const latest = useRef(snapshot)
  const [blocked, setBlocked] = useState(false)
  const [failed, setFailed] = useState(false)
  const hosting = session.role === 'host'
  const live = session.phase === 'live'

  useEffect(() => {
    latest.current = snapshot
    const video = playerRef.current
    if (!video || hosting) return
    if (!live || !snapshot) {
      video.pause()
      return
    }
    alignGuest(video, snapshot, room, aligned, setBlocked)
  }, [hosting, live, playerRef, room, snapshot])

  useEffect(() => {
    const video = playerRef.current
    if (!video || !hosting) return
    return () => {
      const current = room.getSession().lastState
      if (current?.streamUrl === media.url && !video.paused) {
        video.pause()
        room.broadcast({ ...current, position: video.currentTime, playing: false, seq: current.seq + 1 })
      }
    }
  }, [hosting, media.url, playerRef, room])

  useEffect(() => {
    const video = playerRef.current
    if (!video || !hosting) return
    const send = () => {
      if (video.readyState === 0 || !Number.isFinite(video.currentTime)) return
      room.broadcast({
        infoHash: '', fileIdx: 0, title: media.title, poster: media.poster,
        playing: !video.paused && !video.ended,
        position: video.currentTime, at: Date.now(), end: false,
        streamUrl: media.url, trackers: [],
        buffering: !video.paused && !video.seeking && video.readyState < 3,
        seq: ++sequence.current,
      })
    }
    const events = ['loadedmetadata', 'play', 'pause', 'seeked', 'ended', 'waiting', 'playing', 'canplay']
    for (const event of events) video.addEventListener(event, send)
    const timer = window.setInterval(send, 2_000)
    if (live) send()
    return () => {
      for (const event of events) video.removeEventListener(event, send)
      window.clearInterval(timer)
    }
  }, [hosting, live, media.poster, media.title, media.url, playerRef, room])

  return (
    <section className="room-screening" aria-labelledby="room-screening-title">
      <div className="section-heading">
        <h2 id="room-screening-title">{media.title}</h2>
        {!hosting && live && snapshot && (
          <button type="button" className="control" disabled={Boolean(session.pendingRequest)}
            onClick={() => room.request(snapshot.playing ? 'pause' : 'play')}>
            {session.pendingRequest ? 'Waiting for host' : snapshot.playing ? 'Ask host to pause' : 'Ask host to play'}
          </button>
        )}
      </div>
      <div className="room-video">
        <video ref={playerRef} src={media.url} poster={media.poster} controls={hosting} playsInline preload="metadata"
          aria-label="Room video"
          onLoadedMetadata={(event) => {
            const player = event.currentTarget
            const prior = room.getSession().lastState
            if (hosting && prior?.streamUrl === media.url && prior.position > 0) player.currentTime = prior.position
            if (!hosting && live && latest.current) alignGuest(player, latest.current, room, aligned, setBlocked)
          }}
          onError={() => setFailed(true)} />
        {failed && (
          <div className="room-video-message">
            <Feedback kind="error" title="Video could not load" action={{ label: 'Retry video', run: () => {
              setFailed(false)
              playerRef.current?.load()
            } }} />
          </div>
        )}
        {!hosting && blocked && !failed && live && snapshot?.playing && (
          <div className="room-video-message">
            <button type="button" className="control control--primary" onClick={() => {
              const video = playerRef.current
              if (video && latest.current) alignGuest(video, latest.current, room, aligned, setBlocked)
            }}>Start viewing</button>
          </div>
        )}
      </div>
    </section>
  )
}

function alignGuest(
  video: HTMLVideoElement,
  snapshot: PlaybackSnapshot,
  room: WatchRoom,
  aligned: { current: boolean },
  setBlocked: (blocked: boolean) => void,
) {
  if (video.readyState < 1) return
  const following = snapshot.playing && !snapshot.buffering
  const requested = following ? room.targetPosition(snapshot) : snapshot.position
  const limit = Number.isFinite(video.duration) ? Math.max(0, video.duration - .5) : Infinity
  const target = Math.min(limit, Math.max(0, requested))
  const drift = target - video.currentTime
  const threshold = aligned.current ? following ? 5 : 2 : .25
  if (Math.abs(drift) > threshold) {
    video.currentTime = target
    video.playbackRate = 1
  } else {
    video.playbackRate = following && Math.abs(drift) >= .25 ? Math.min(1.03, Math.max(.97, 1 + drift / 4)) : 1
  }
  aligned.current = true
  if (!following) {
    video.pause()
    setBlocked(false)
    return
  }
  if (video.paused) void video.play().then(() => setBlocked(false), () => setBlocked(true))
}
