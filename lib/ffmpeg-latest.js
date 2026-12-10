/**
 * 「装着的 ffmpeg 是不是旧了？」
 *
 * 只回答这一个问题，喂给设置页那个「更新」按钮：有新版本才点亮，没有就是灰的。
 *
 * 数据源用 ffmpeg.org 的下载页而不是 releases/ 目录列表：后者是整站所有历史版本
 * （几十万字节），下载页只有 30KB，而且最上面那条就是当前发布版的源码包。页面里
 * 同时列着 8.0.4 / 7.1.6 这些老分支的 tar 包，所以**不能只取第一条**，要把所有
 * `ffmpeg-x.y.z.tar.*` 认出来取最大的那个 —— 页面顺序变了也不会看错。
 *
 * 失败不抛出到 UI：设置页照常显示 ffmpeg 状态，只是「更新」灰着并把原因放在 title 里。
 * 网络、代理、公司防火墙都不该让设置页打不开。
 */
import { isNewerFfmpegVersion } from './film.js'

/** 官方下载页（30KB HTML，链接就是最新源码包）。 */
export const FFMPEG_LATEST_URL = 'https://ffmpeg.org/download.html'
/** 一次检查的最长等待；超时就当没查到，下次再说。 */
const FETCH_TIMEOUT_MS = 8000

/**
 * 从下载页里认出最新版本号。
 *
 * @param {string} html
 * @returns {string} `9.1`，认不出就是空串
 */
export function parseFfmpegLatest(html) {
  const versions = [...String(html ?? '').matchAll(/ffmpeg-(\d+\.\d+(?:\.\d+)?)\.tar\.(?:xz|bz2|gz)/g)].map((match) => match[1])
  let best = ''
  for (const version of versions) {
    if (!best || isNewerFfmpegVersion(version, best)) best = version
  }
  return best
}

/**
 * 取官方最新版本。
 *
 * @param {object} [options]
 * @param {typeof fetch} [options.fetchImpl]     tests pass a stub
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{ version: string, source: string, fetchedAt: string }>}
 */
export async function fetchFfmpegLatest({ fetchImpl = fetch, timeoutMs = FETCH_TIMEOUT_MS } = {}) {
  let response
  try {
    response = await fetchImpl(FFMPEG_LATEST_URL, {
      redirect: 'follow',
      headers: { accept: 'text/html' },
      signal: AbortSignal.timeout(timeoutMs),
    })
  } catch (error) {
    throw new Error(`连不上 ffmpeg.org：${String(error?.message ?? error)}`)
  }
  if (!response.ok) throw new Error(`ffmpeg.org 返回 HTTP ${response.status}`)
  const html = await response.text()
  const version = parseFfmpegLatest(html)
  if (!version) throw new Error('没从下载页里认出最新版本号')
  return { version, source: FFMPEG_LATEST_URL, fetchedAt: new Date().toISOString() }
}
