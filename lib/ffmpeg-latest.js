import { isNewerFfmpegVersion } from './film.js'

export const FFMPEG_LATEST_URL = 'https://ffmpeg.org/download.html'
const FETCH_TIMEOUT_MS = 8000

/** The download page lists several release branches; keep the highest version. */
export function parseFfmpegLatest(html) {
  const versions = [...String(html ?? '').matchAll(/ffmpeg-(\d+\.\d+(?:\.\d+)?)\.tar\.(?:xz|bz2|gz)/g)].map((match) => match[1])
  return versions.reduce((best, version) => (!best || isNewerFfmpegVersion(version, best) ? version : best), '')
}

export async function fetchFfmpegLatest({ fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  let response
  try {
    response = await fetchImpl(FFMPEG_LATEST_URL, {
      redirect: 'follow', headers: { accept: 'text/html' }, signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new Error(`连不上 ffmpeg.org：${String(error?.message ?? error)}`)
  }
  if (!response.ok) throw new Error(`ffmpeg.org 返回 HTTP ${response.status}`)
  const version = parseFfmpegLatest(await response.text())
  if (!version) throw new Error('没从下载页里认出最新版本号')
  return { version, source: FFMPEG_LATEST_URL, fetchedAt: new Date().toISOString() }
}
