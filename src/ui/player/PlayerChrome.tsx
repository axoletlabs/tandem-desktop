import {
  ArrowLeft, AudioLines, Layers, Maximize, Minimize, Pause, PictureInPicture2, Play,
  RotateCcw, RotateCw, Subtitles, Users, Volume2, VolumeX,
} from 'lucide-react'
import { useRef, useState } from 'react'
import { displayTime } from '../../core/playback/timeline'
import type { VideoState } from '../../core/playback/video'
import { openingTimeline } from './startupStatus'
import './player.css'

export interface PlayerChromeProps {
  title: string
  state: VideoState
  guest: boolean
  hostPlaying?: boolean
  visible: boolean
  canPictureInPicture: boolean
  canFullscreen?: boolean
  showAudioTrack?: boolean
  fullscreen: boolean
  pictureInPicture: boolean
  showSources: boolean
  showTransport: boolean
  onBack: () => void
  onPlayToggle: () => void
  onSeek: (seconds: number) => void
  onMute: () => void
  onVolume: (volume: number) => void
  onFullscreen: () => void
  onPictureInPicture: () => void
  onTracks: (kind: 'audio' | 'subtitle') => void
  onTogether: () => void
  onSources: () => void
}

const seekKeys = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'])

export function PlayerChrome({
  title, state, guest, hostPlaying, visible, canPictureInPicture, canFullscreen = true, showAudioTrack = true,
  fullscreen, pictureInPicture, showSources, showTransport,
  onBack, onPlayToggle, onSeek, onMute, onVolume, onFullscreen, onPictureInPicture, onTracks, onTogether, onSources,
}: PlayerChromeProps) {
  const [scrub, setScrub] = useState<number | null>(null)
  const [hoverTime, setHoverTime] = useState<number | null>(null)
  const seekMeter = useRef<HTMLDivElement>(null)
  const duration = Math.max(0, state.duration)
  const timeline = openingTimeline(state.ready, duration)
  const starting = timeline.disabled
  const position = duration > 0
    ? Math.min(Math.max(0, state.position), duration)
    : Math.max(0, state.position)
  const shown = duration > 0 ? Math.min(scrub ?? position, duration) : scrub ?? position
  const played = duration > 0 ? shown / duration : 0
  const canSeek = !guest && !starting && duration > 0
  const preview = canSeek ? scrub ?? hoverTime : null
  const previewPercent = preview === null ? 0 : Math.min(preview / duration, 1) * 100
  const endTime = timeline.end
  const silent = state.muted || state.volume === 0
  const subtitlesOn = state.tracks.some((track) => track.kind === 'subtitle' && track.selected)
  const playLabel = guest
    ? hostPlaying ? 'Ask the host to pause' : 'Ask the host to play'
    : state.playing ? 'Pause' : 'Play'

  const commitSeek = (seconds: number) => {
    setScrub(null)
    onSeek(seconds)
  }

  return (
    <div className={`player-chrome${visible ? ' is-visible' : ''}`} role="group" aria-label="Player controls">
      <header className="player-bar player-top">
        <button type="button" className="player-icon player-back" aria-label="Back" onClick={onBack}>
          <ArrowLeft size={22} aria-hidden="true" />
        </button>
        <div className="player-heading">
          <h1 className="player-title" title={title}>{title}</h1>
          {guest && <span className="player-guest">Guest</span>}
        </div>
        <div className="player-top-actions">
          <button type="button" className="player-together" aria-label="Watch together" onClick={onTogether}>
            <Users size={18} aria-hidden="true" />
            <span>Together</span>
          </button>
          {showSources && !guest && (
            <button type="button" className="player-icon" aria-label="Sources" onClick={onSources}>
              <Layers size={20} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {showTransport && (
        <div className="player-bar player-transport">
          {!guest && <button
            type="button"
            className="player-icon player-skip" disabled={duration <= 0}
            aria-label="Back 10 seconds"
            onClick={() => onSeek(Math.max(0, position - 10))}
          >
            <RotateCcw size={30} aria-hidden="true" />
            <span aria-hidden="true">10</span>
          </button>}
          <button
            type="button"
            className="player-play"
            aria-label={playLabel}
            onClick={onPlayToggle}
          >
            {state.buffering
              ? <span className="player-spinner" aria-hidden="true" />
              : (guest ? hostPlaying : state.playing)
                ? <Pause fill="currentColor" size={30} aria-hidden="true" />
                : <Play size={30} aria-hidden="true" fill="currentColor" />}
          </button>
          {!guest && <button
            type="button"
            className="player-icon player-skip" disabled={duration <= 0}
            aria-label="Forward 10 seconds"
            onClick={() => onSeek(Math.min(duration, position + 10))}
          >
            <RotateCw size={30} aria-hidden="true" />
            <span aria-hidden="true">10</span>
          </button>}
        </div>
      )}

      <div className="player-bar player-bottom">
        <div className={`player-progress${starting ? ' is-starting' : ''}`} aria-disabled={starting || undefined}>
          <span className="player-time">{displayTime(shown)}</span>
          <div className={scrub === null ? 'player-rail' : 'player-rail is-scrubbing'}>
            <div className="player-rail-meter" ref={seekMeter} aria-hidden="true">
              {duration > 0 && state.buffered.map(({ start, end }) => (
                <span className="player-rail-buffer" key={start}
                  style={{ left: `${start / duration * 100}%`, width: `${(end - start) / duration * 100}%` }} />
              ))}
              {preview !== null && Math.abs(previewPercent - played * 100) > .2 && (
                <span className="player-rail-preview" aria-hidden="true"
                  style={{
                    left: `${Math.min(played * 100, previewPercent)}%`,
                    width: `${Math.abs(previewPercent - played * 100)}%`,
                  }} />
              )}
              <span className="player-rail-played" style={{ width: `${played * 100}%` }} />
              {preview !== null && (
                <>
                  {scrub === null && <span className="player-rail-hover" style={{ left: `${previewPercent}%` }} />}
                  <span className={scrub === null ? 'player-seek-bubble is-hover-preview' : 'player-seek-bubble'}
                    style={{ left: `clamp(36px, ${previewPercent}%, 100% - 36px)` }}>
                    {displayTime(Math.min(preview, duration))}
                  </span>
                </>
              )}
            </div>
            <input
              type="range"
              min={0}
              max={duration}
              step={1}
              value={shown}
              disabled={!canSeek}
              aria-label="Seek"
              aria-valuetext={canSeek ? `${displayTime(shown)} of ${endTime}` : undefined}
              onChange={(event) => setScrub(Number(event.currentTarget.value))}
              onPointerMove={(event) => {
                if (!canSeek || event.pointerType !== 'mouse' || event.buttons !== 0) return
                const meter = seekMeter.current?.getBoundingClientRect()
                if (!meter?.width) return
                const fraction = Math.max(0, Math.min(1, (event.clientX - meter.left) / meter.width))
                setHoverTime(Math.round(fraction * duration))
              }}
              onPointerDown={() => setHoverTime(null)}
              onPointerLeave={() => setHoverTime(null)}
              onPointerCancel={() => setScrub(null)}
              onPointerUp={() => { if (scrub !== null) commitSeek(scrub) }}
              onKeyDown={() => setHoverTime(null)}
              onKeyUp={(event) => { if (seekKeys.has(event.key) && scrub !== null) commitSeek(scrub) }}
              onBlur={() => { if (scrub !== null) commitSeek(scrub) }}
            />
          </div>
          <span className="player-time player-time--end">{endTime}</span>
        </div>

        <div className="player-controls">
          <div className="player-volume">
            <button
              type="button"
              className="player-icon"
              aria-label={silent ? 'Unmute' : 'Mute'}
              onClick={() => {
                if (state.volume === 0) onVolume(.5)
                if (state.volume > 0 || state.muted) onMute()
              }}
            >
              {silent ? <VolumeX size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
            </button>
            <input
              className="player-volume-slider"
              type="range"
              min={0}
              max={1}
              step={.05}
              value={silent ? 0 : state.volume}
              aria-label="Volume"
              aria-valuetext={`${Math.round((silent ? 0 : state.volume) * 100)}%`}
              onChange={(event) => {
                const volume = Number(event.currentTarget.value)
                if (state.muted && volume > 0) onMute()
                onVolume(volume)
              }}
            />
          </div>

          <div className="player-controls-end">
            <button type="button" className="player-tab" aria-label="Subtitles" aria-haspopup="dialog"
              data-active={subtitlesOn} onClick={() => onTracks('subtitle')}>
              <Subtitles size={18} aria-hidden="true" />
              <span>Subtitles</span>
            </button>
            {showAudioTrack && (
              <button type="button" className="player-tab" aria-label="Audio" aria-haspopup="dialog" onClick={() => onTracks('audio')}>
                <AudioLines size={18} aria-hidden="true" />
                <span>Audio</span>
              </button>
            )}
            {(canPictureInPicture || canFullscreen) && <span className="player-divider" aria-hidden="true" />}
            {canPictureInPicture && (
              <button
                type="button"
                className="player-icon"
                aria-label={pictureInPicture ? 'Exit picture in picture' : 'Picture in picture'}
                aria-pressed={pictureInPicture}
                onClick={onPictureInPicture}
              >
                <PictureInPicture2 size={20} aria-hidden="true" />
              </button>
            )}
            {canFullscreen && (
              <button
                type="button"
                className="player-icon"
                aria-label={fullscreen ? 'Exit fullscreen' : 'Fullscreen'}
                aria-pressed={fullscreen}
                onClick={onFullscreen}
              >
                {fullscreen ? <Minimize size={20} aria-hidden="true" /> : <Maximize size={20} aria-hidden="true" />}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
