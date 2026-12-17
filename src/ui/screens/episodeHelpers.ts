import type { Episode } from '../../core/models/stremio'
import { continueFraction, progressKey } from '../../core/library/stremioLibrary'
import type { ContinueItem } from '../../core/library/stremioLibrary'

/** `S1 E2`, the label the rail, the hero and the play button share. */
export function episodeLabel(episode: Episode): string {
  return `S${episode.season} E${episode.episode}`
}

/** The episodes of one season in episode order. */
export function seasonEpisodes(videos: readonly Episode[], season: number): Episode[] {
  return videos.filter((episode) => episode.season === season).sort((left, right) => left.episode - right.episode)
}

/** The same episode from two sources: an exact id, or the season and number when ids differ. */
function sameEpisode(left: Episode, right: Episode | null): boolean {
  if (right === null) return false
  return left.id === right.id || (left.season === right.season && left.episode === right.episode)
}

function unfinished(mediaId: string, progress: readonly ContinueItem[]): ContinueItem[] {
  return progress
    .filter((entry) => entry.item.id === mediaId && continueFraction(entry) < .95)
    .sort((left, right) => right.at - left.at)
}

/** The resume point for one title or episode, when it has real progress to go back to. */
export function resumeEntry(
  progress: readonly ContinueItem[], mediaId: string, episode: Episode | null,
): ContinueItem | undefined {
  const key = progressKey(mediaId, episode)
  return progress.find((entry) => progressKey(entry.item.id, entry.episode) === key && continueFraction(entry) < .95)
}

/**
 * The season a series opens on: the one holding the newest unfinished episode, else
 * its first regular season, so Specials never greet a returning viewer.
 */
export function openingSeason(
  seasons: readonly number[], mediaId: string, progress: readonly ContinueItem[],
): number | undefined {
  const latest = unfinished(mediaId, progress).find(({ episode }) => episode !== null && seasons.includes(episode.season))
  return latest?.episode?.season ?? seasons.find((season) => season > 0) ?? seasons[0]
}

/**
 * What Play starts on a series with no episode selected: the newest unfinished episode
 * of the season, else the first one not marked watched, else its first episode.
 */
export function defaultEpisode(
  episodes: readonly Episode[], mediaId: string, watched: ReadonlySet<string>, progress: readonly ContinueItem[],
): Episode | undefined {
  const first = episodes[0]
  if (first === undefined) return undefined
  for (const { episode } of unfinished(mediaId, progress)) {
    const match = episodes.find((candidate) => sameEpisode(candidate, episode))
    if (match) return match
  }
  return episodes.find((episode) => !watched.has(progressKey(mediaId, episode))) ?? first
}
