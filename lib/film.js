import { spawn } from 'node:child_process'
import path from 'node:path'
import { readdir, stat, writeFile } from 'node:fs/promises'
import { dayStamp, ensureDir } from './util.js'

const FONT_SIZES = { small: 28, medium: 36, large: 46 }
const FONT_NAME = process.platform === 'darwin' ? 'PingFang SC' : process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC'

export class FilmError extends Error {
  constructor(message, { code = 'internal', status = 400 } = {}) {
    super(message)
    this.name = 'FilmError'
    this.code = code
    this.status = status
  }
}

function run(command, args, { cwd, onStderr, signal } = {}) {
  return new Promise((resolve, reject) => {
    let child
    try { child = spawn(command, args, { cwd, windowsHide: true }) } catch (error) { reject(error); return }
    let stderr = '', stdout = ''
    child.stdout?.on('data', (chunk) => { stdout += String(chunk) })
    child.stderr?.on('data', (chunk) => {
      const text = String(chunk); stderr += text; onStderr?.(text)
      if (stderr.length > 200000) stderr = stderr.slice(-100000)
    })
    const onAbort = () => {
      try { child.kill() } catch { /* ignore */ }
      reject(new FilmError('已取消', { status: 409 }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error) => { signal?.removeEventListener('abort', onAbort); reject(error) })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new FilmError(`ffmpeg 退出码 ${code}：${stderr.split('\n').filter(Boolean).slice(-4).join(' ')}`, { status: 500 }))
    })
  })
}

const FFMPEG_GUESSES = ['C:\\ffmpeg\\bin\\ffmpeg.exe', 'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe', '/usr/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/opt/homebrew/bin/ffmpeg', '/opt/local/bin/ffmpeg']

export function ffmpegCandidates(explicitPath = '') {
  const list = []
  const seen = new Set()
  const add = (candidate, source) => {
    if (!candidate) return
    const resolved = path.resolve(candidate)
    if (seen.has(resolved)) return; seen.add(resolved)
    list.push({ path: resolved, source })
  }
  add(explicitPath, 'config')
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir) add(path.join(dir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'), 'path')
  }
  for (const guess of FFMPEG_GUESSES) add(guess, 'guess')
  return list
}

/** Windows winget builds live under predictable package directories. */
export async function wingetFfmpegCandidates() {
  if (process.platform !== 'win32' || !process.env.LOCALAPPDATA) return []
  const packages = path.join(process.env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages')
  const found = []
  try {
    for (const entry of await readdir(packages, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^Gyan\.FFmpeg/i.test(entry.name)) continue
      const packageDir = path.join(packages, entry.name)
      for (const inner of await readdir(packageDir, { withFileTypes: true }))
        if (inner.isDirectory()) found.push(path.join(packageDir, inner.name, 'bin', 'ffmpeg.exe'))
    }
  } catch { /* no winget package directory */ }
  return found
}

async function probeFfmpeg(candidate) {
  try {
    const { stdout, stderr } = await run(candidate, ['-version'], {})
    const raw = /ffmpeg version (\S+)/.exec(`${stdout}\n${stderr}`)?.[1] ?? ''
    return { path: candidate, version: /^\d+\.\d+(?:\.\d+)?/.exec(raw)?.[0] ?? raw }
  } catch { return null }
}

export function isNewerFfmpegVersion(candidate, current) {
  const parse = (version) => String(version).split(/[^0-9]+/).filter(Boolean).map(Number)
  const [a, b] = [parse(candidate), parse(current)]
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const [left, right] = [a[i] ?? 0, b[i] ?? 0]
    if (left !== right) return left > right
  }
  return false
}

export async function detectFfmpeg(explicitPath = '') {
  const candidates = ffmpegCandidates(explicitPath), known = new Set(candidates.map((candidate) => candidate.path))
  for (const candidate of await wingetFfmpegCandidates()) {
    const resolved = path.resolve(candidate)
    if (!known.has(resolved)) candidates.push({ path: resolved, source: 'guess' })
    known.add(resolved)
  }
  const pinned = candidates.find((candidate) => candidate.source === 'config')
  if (pinned) {
    const probed = await probeFfmpeg(pinned.path)
    if (probed) return { found: true, path: probed.path, version: probed.version, source: 'config', candidates: [{ ...probed, source: 'config' }] }
  }
  const found = []
  for (const candidate of candidates) {
    if (pinned && candidate.path === pinned.path) continue
    const probed = await probeFfmpeg(candidate.path)
    if (probed) found.push({ ...probed, source: candidate.source })
  }
  if (!found.length) return { found: false, path: '', version: '', source: '', candidates: [] }
  let best = found[0]
  for (const item of found) if (isNewerFfmpegVersion(item.version, best.version)) best = item
  found.splice(found.indexOf(best), 1); found.unshift(best)
  return { found: true, path: best.path, version: best.version, source: best.source, candidates: found }
}

export async function extractPoster(ffmpegPath, input, output) {
  if (!ffmpegPath) return false
  return run(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '0', '-i', input, '-frames:v', '1', '-vf', 'scale=640:-2', output], {})
    .then(() => true, () => false)
}

export function parseDuration(text) {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text ?? '')
  return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null
}

function parseTime(text) {
  const matches = [...text.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)]
  if (!matches.length) return null; const [, h, m, s] = matches[matches.length - 1]
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

const hasAudio = (text) => /Stream #\d+:\d+.*: Audio:/.test(text ?? '')

function srtTime(seconds) {
  const total = Math.max(0, seconds)
  const pad = (value, width = 2) => String(value).padStart(width, '0')
  return `${pad(Math.floor(total / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(Math.floor(total % 60))},${pad(Math.round((total - Math.floor(total)) * 1000), 3)}`
}

export function buildSrt(texts, clips) {
  const blocks = []
  let cursor = 0
  let index = 1
  for (const [i, clip] of clips.entries()) {
    const text = String(texts?.[i] ?? '').trim()
    if (text) {
      blocks.push(`${index}\n${srtTime(cursor)} --> ${srtTime(cursor + clip.duration - 0.06)}\n${text}\n`)
      index += 1
    }
    cursor += clip.duration
  }
  return blocks.join('\n')
}

function parseSize(size, first) {
  const match = /^(\d+)x(\d+)$/.exec(String(size))
  return !size || size === 'source' || !match ? { width: first.width, height: first.height } : { width: Number(match[1]), height: Number(match[2]) }
}

/** Compose 1+ clips into one film: normalize size/fps, transitions, subtitles, audio. */
export async function composeFilm({
  store, config, clips, transition = 'cut', transitionSec = 0.5,
  subtitle = { enabled: false, fontSize: 'medium', texts: [] },
  audio = { music: null, keepOriginal: true }, size = 'source', workId, signal, onProgress,
}) {
  if (!Array.isArray(clips) || clips.length < 1) throw new FilmError('至少要选一段才能合成', { code: 'invalid_params' })
  const detected = await detectFfmpeg(config.ffmpegPath)
  if (!detected.found) throw new FilmError('找不到 ffmpeg：在设置 → 输出里填写 ffmpeg 路径', { code: 'ffmpeg_missing', status: 501 })

  const resolved = []
  for (const clip of clips) {
    const work = await store.get(clip.workId)
    if (!work) throw new FilmError(`片段不存在：${clip.workId}`, { code: 'not_found', status: 404 })
    const main = (work.files ?? []).find((file) => file.role === 'main')
    if (!main) throw new FilmError(`片段没有文件：${clip.workId}`, { code: 'not_found', status: 409 })
    const abs = store.abs(main.rel)
    const probe = await run(detected.path, ['-hide_banner', '-i', abs], {}).catch((error) => ({ stderr: String(error?.message ?? '') }))
    const probed = parseDuration(probe.stderr) ?? work.durationSec ?? null
    if (!probed) throw new FilmError(`读不出片段时长：${main.rel}`, { code: 'internal', status: 500 })
    const start = Number(clip.in) || 0, end = Number(clip.out) || probed
    resolved.push({ abs, start, end, duration: Math.max(0.2, Math.min(end, probed) - start), hasAudio: hasAudio(probe.stderr), width: work.params?.width ?? 1280, height: work.params?.height ?? 720 })
  }

  const { width, height } = parseSize(size, resolved[0]), fade = transition === 'fade'
  const transitionDuration = Math.min(Number(transitionSec) || 0.5, ...resolved.slice(0, -1).map((clip, i) => Math.min(clip.duration, resolved[i + 1].duration) / 2))
  const total = resolved.reduce((sum, clip) => sum + clip.duration, 0) - (fade ? transitionDuration * (resolved.length - 1) : 0)
  const workDir = path.join(store.root, dayStamp(), workId); await ensureDir(workDir)

  const inputs = []
  for (const clip of resolved) inputs.push('-i', clip.abs)
  let musicIndex = null
  if (audio?.music) {
    inputs.push('-i', path.isAbsolute(audio.music) ? audio.music : store.abs(audio.music)); musicIndex = resolved.length
  }

  const filters = []
  resolved.forEach((clip, i) => {
    filters.push(`[${i}:v]trim=start=${clip.start}:end=${clip.start + clip.duration},setpts=PTS-STARTPTS,` + `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v${i}]`)
  })
  let videoLabel = 'vout'
  if (fade && resolved.length > 1) {
    let previous = 'v0', offset = 0
    for (let i = 1; i < resolved.length; i += 1) {
      offset += resolved[i - 1].duration - transitionDuration
      const out = i === resolved.length - 1 ? 'vout' : `x${i}`
      filters.push(`[${previous}][v${i}]xfade=transition=fade:duration=${transitionDuration.toFixed(3)}:offset=${offset.toFixed(3)}[${out}]`)
      previous = out
    }
  } else {
    filters.push(`${resolved.map((_, i) => `[v${i}]`).join('')}concat=n=${resolved.length}:v=1:a=0[vout]`)
  }

  const keepOriginal = audio?.keepOriginal !== false, wantsOriginal = keepOriginal && (resolved.some((clip) => clip.hasAudio) || !audio?.music)
  let audioLabel = null
  if (wantsOriginal) {
    resolved.forEach((clip, i) => filters.push(clip.hasAudio
        ? `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${clip.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`
        : `anullsrc=r=48000:cl=stereo:d=${clip.duration.toFixed(3)}[a${i}]`))
    if (fade && resolved.length > 1) {
      let previous = 'a0'
      for (let i = 1; i < resolved.length; i += 1) {
        const out = i === resolved.length - 1 ? 'aout' : `ax${i}`
        filters.push(`[${previous}][a${i}]acrossfade=d=${transitionDuration.toFixed(3)}[${out}]`)
        previous = out
      }
    } else {
      filters.push(`${resolved.map((_, i) => `[a${i}]`).join('')}concat=n=${resolved.length}:v=0:a=1[aout]`)
    }
    audioLabel = 'aout'
  }
  if (audio?.music) {
    filters.push(`[${musicIndex}:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.3,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS[mus]`)
    if (audioLabel) { filters.push(`[${audioLabel}][mus]amix=inputs=2:duration=first:dropout_transition=0[amixed]`); audioLabel = 'amixed' }
    else audioLabel = 'mus'
  }
  if (!audioLabel) { filters.push(`anullsrc=r=48000:cl=stereo:d=${total.toFixed(3)}[asilence]`); audioLabel = 'asilence' }

  const subtitleEnabled = Boolean(subtitle?.enabled)
  if (subtitleEnabled) {
    const srt = buildSrt(subtitle.texts, resolved)
    if (srt.trim()) {
      await writeFile(path.join(workDir, 'film.srt'), `${srt}\n`, 'utf8')
      const fontSize = FONT_SIZES[subtitle.fontSize] ?? FONT_SIZES.medium
      filters.push(`[${videoLabel}]subtitles=film.srt:force_style='FontName=${FONT_NAME},FontSize=${fontSize},Outline=1,Shadow=0'[vsub]`)
      videoLabel = 'vsub'
    }
  }

  const output = 'film.mp4'
  const args = [
    '-y', '-hide_banner', '-loglevel', 'info', ...inputs, '-filter_complex', filters.join(';'),
    '-map', `[${videoLabel}]`, '-map', `[${audioLabel}]`, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20',
    '-pix_fmt', 'yuv420p', '-r', '30', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000',
    '-movflags', '+faststart', '-t', total.toFixed(3), output,
  ]
  await run(detected.path, args, {
    cwd: workDir, signal,
    onStderr: (text) => { const seconds = parseTime(text); if (seconds !== null && total > 0) onProgress?.(Math.min(0.98, Math.max(0.02, seconds / total))) },
  })

  const files = [{ rel: `${dayStamp()}/${workId}/film.mp4`, bytes: 0, mime: 'video/mp4', role: 'main' }]
  const posterPath = path.join(workDir, 'poster.jpg')
  if (await extractPoster(detected.path, path.join(workDir, output), posterPath)) {
    try { files.push({ rel: `${dayStamp()}/${workId}/poster.jpg`, bytes: (await stat(posterPath)).size, mime: 'image/jpeg', role: 'poster' }) } catch { /* no poster */ }
  }
  if (subtitleEnabled) {
    try { files.push({ rel: `${dayStamp()}/${workId}/film.srt`, bytes: (await stat(path.join(workDir, 'film.srt'))).size, mime: 'text/plain; charset=utf-8', role: 'subtitle' }) }
    catch { /* subtitles were disabled because no text was given */ }
  }
  try { files[0].bytes = (await stat(path.join(workDir, output))).size } catch { /* ignore */ }
  return { files, width, height, durationSec: Math.round(total * 10) / 10 }
}
