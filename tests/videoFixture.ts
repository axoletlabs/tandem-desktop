import { readFileSync } from 'node:fs'
import { expect, type Route } from '@playwright/test'

// Original 33-second landscape with a moving sun and birds, H.264 and silent
// AAC. Keep Chrome decoding, seeking and enforcing autoplay during room tests.
// Only the media bytes are local. Relay messages still travel over WebSockets.
export const movieUrl = 'https://media.example.test/dusk.mp4'
const movie = readFileSync(new URL('./fixtures/dusk.mp4', import.meta.url))

export async function serveMovie(route: Route) {
  const headers = { 'Accept-Ranges': 'bytes', 'Access-Control-Allow-Origin': '*' }
  const range = route.request().headers().range
  if (!range) return route.fulfill({ contentType: 'video/mp4', headers, body: movie })

  const match = /^bytes=(\d+)-(\d*)$/.exec(range)
  expect(match, 'The browser requests one byte range').toBeTruthy()
  const start = Number(match?.[1])
  const end = match?.[2] ? Math.min(Number(match[2]), movie.length - 1) : movie.length - 1
  if (start > end) {
    return route.fulfill({ status: 416, headers: { ...headers, 'Content-Range': `bytes */${movie.length}` } })
  }
  await route.fulfill({
    status: 206,
    contentType: 'video/mp4',
    headers: { ...headers, 'Content-Range': `bytes ${start}-${end}/${movie.length}` },
    body: movie.subarray(start, end + 1),
  })
}
