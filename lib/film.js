import { spawn } from 'node:child_process'
import path from 'node:path'
import { readdir, writeFile } from 'node:fs/promises'
import { dayStamp, ensureDir } from './util.js'

const FONT_SIZES = { small: 28, medium: 36, large: 46 }
/**
 * 字幕字体必须按平台挑：`Microsoft YaHei` 只存在于 Windows，macOS 上 ffmpeg 的
 * libass 找不到它就只能赌 fontconfig 的回退，中文字幕会变成方框。
 */
const FONT_NAME =
  process.platform === 'darwin' ? 'PingFang SC' : process.platform === 'win32' ? 'Microsoft YaHei' : 'Noto Sans CJK SC'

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
    try {
      child = spawn(command, args, { cwd, windowsHide: true })
    } catch (error) {
      reject(error)
      return
    }
    let stderr = ''
    let stdout = ''
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      const text = String(chunk)
      stderr += text
      onStderr?.(text)
      if (stderr.length > 200000) stderr = stderr.slice(-100000)
    })
    const onAbort = () => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      reject(new FilmError('已取消', { status: 409 }))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    child.on('error', (error) => {
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    child.on('close', (code) => {
      signal?.removeEventListener('abort', onAbort)
      if (code === 0) resolve({ stdout, stderr })
      else reject(new FilmError(`ffmpeg 退出码 ${code}：${stderr.split('\n').filter(Boolean).slice(-4).join(' ')}`, { status: 500 }))
    })
  })
}

/**
 * Where ffmpeg can hide. Kept in one place so detection and the panel agree:
 * PATH first (that is what a shell would run), then the spots the installers
 * actually write to — Windows zip builds, Homebrew on both architectures, and
 * /usr/bin on every unix.
 */
const FFMPEG_GUESSES = [
  'C:\\ffmpeg\\bin\\ffmpeg.exe',
  'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
  '/usr/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/opt/homebrew/bin/ffmpeg',
  '/opt/local/bin/ffmpeg',
]

/** Everything worth probing, in order, deduped by resolved path. */
export function ffmpegCandidates(explicitPath = '') {
  const list = []
  const seen = new Set()
  const add = (candidate, source) => {
    if (!candidate) return
    const resolved = path.resolve(candidate)
    if (seen.has(resolved)) return
    seen.add(resolved)
    list.push({ path: resolved, source })
  }
  add(explicitPath, 'config')
  const names = process.platform === 'win32' ? ['ffmpeg.exe'] : ['ffmpeg']
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue
    for (const name of names) add(path.join(dir, name), 'path')
  }
  for (const guess of FFMPEG_GUESSES) add(guess, 'guess')
  return list
}

/**
 * Windows 上 winget 装的 ffmpeg 不在常见位置，而它装的目录名又是可预测的：
 * `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Gyan.FFmpeg_*\<ffmpeg-版本>\bin\ffmpeg.exe`。
 *
 * 为什么要单独扫：winget 会把新版本解在新目录里，PATH 由安装器写进「用户环境变量」——
 * 而正在跑的这个宿主进程用的是**启动那一刻**的 PATH。不扫这里的话，「winget 装了新版、
 * 点重新检测」永远看不到它，只能重开窗口。旧版本解出来的目录 winget 会留着，所以这里
 * 可能返回多个候选，交给调用方按版本挑（这也正是它和 PATH 分支的区别）。
 */
export async function wingetFfmpegCandidates() {
  if (process.platform !== 'win32') return []
  const local = process.env.LOCALAPPDATA
  if (!local) return []
  const packages = path.join(local, 'Microsoft', 'WinGet', 'Packages')
  const found = []
  try {
    for (const entry of await readdir(packages, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^Gyan\.FFmpeg/i.test(entry.name)) continue
      const packageDir = path.join(packages, entry.name)
      for (const inner of await readdir(packageDir, { withFileTypes: true })) {
        if (inner.isDirectory()) found.push(path.join(packageDir, inner.name, 'bin', 'ffmpeg.exe'))
      }
    }
  } catch {
    // 没装 winget / 没有这个包目录，就当没有这些候选。
  }
  return found
}

/** One candidate → `{ path, version }`, or null when it does not run. */
async function probeFfmpeg(candidate) {
  try {
    // `ffmpeg -version` prints to stdout; the probe lines below print to stderr.
    const { stdout, stderr } = await run(candidate, ['-version'], {})
    const raw = /ffmpeg version (\S+)/.exec(`${stdout}\n${stderr}`)?.[1] ?? ''
    const version = /^\d+\.\d+(?:\.\d+)?/.exec(raw)?.[0] ?? raw
    return { path: candidate, version }
  } catch {
    return null
  }
}

/** `9.0.2 > 8.4.1 > 8.4`; ffmpeg reports plain dotted numbers. */
export function isNewerFfmpegVersion(candidate, current) {
  const parse = (version) =>
    String(version)
      .split(/[^0-9]+/)
      .filter(Boolean)
      .map(Number)
  const a = parse(candidate)
  const b = parse(current)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const left = a[index] ?? 0
    const right = b[index] ?? 0
    if (left !== right) return left > right
  }
  return false
}

/**
 * Locate ffmpeg.
 *
 * 手填的路径是**承诺**，不是线索：它能跑就用它，不再拿别的版本跟它比 —— 否则
 * 用户钉住的构建会被一台机器上的另一个 ffmpeg 顶掉。
 *
 * 自动检测则相反：PATH 里先出现的那一个未必是新的（典型场景正好是「刚装完新版，
 * 点重新检测」）。所以这里**全部探测一遍、取版本最高的那个**，并把探测到的其它
 * 候选连同版本一起返回，设置页与 API 都能说明白「为什么选了这一个」。
 *
 * 候选来源：手填路径 → PATH → 常见安装位置 → winget 的包目录（Windows）。最后这一条
 * 是给「运行中的宿主不会刷新 PATH」准备的：winget 装完新版，PATH 是用户环境变量，
 * 当前进程看不到，但包目录扫得到。
 *
 * @returns {Promise<{ found: boolean, path: string, version: string, source: string, candidates: Array<{ path: string, version: string, source: string }> }>}
 */
export async function detectFfmpeg(explicitPath = '') {
  const candidates = ffmpegCandidates(explicitPath)
  // winget 的包目录只能异步扫；补进来的路径标成 guess（它不是用户钉的，也不是 PATH）。
  const known = new Set(candidates.map((candidate) => candidate.path))
  for (const candidate of await wingetFfmpegCandidates()) {
    const resolved = path.resolve(candidate)
    if (known.has(resolved)) continue
    known.add(resolved)
    candidates.push({ path: resolved, source: 'guess' })
  }
  const pinned = candidates.find((candidate) => candidate.source === 'config')
  if (pinned) {
    const probed = await probeFfmpeg(pinned.path)
    if (probed) {
      return {
        found: true,
        path: probed.path,
        version: probed.version,
        source: 'config',
        candidates: [{ ...probed, source: 'config' }],
      }
    }
  }
  const found = []
  for (const candidate of candidates) {
    if (pinned && candidate.path === pinned.path) continue
    const probed = await probeFfmpeg(candidate.path)
    if (probed) found.push({ ...probed, source: candidate.source })
  }
  if (!found.length) return { found: false, path: '', version: '', source: '', candidates: [] }
  let best = found[0]
  for (const item of found) {
    if (isNewerFfmpegVersion(item.version, best.version)) best = item
  }
  // 选中的那个排在最前面：`candidates[0]` 就是 `path`，调用方不用再比一遍。
  found.splice(found.indexOf(best), 1)
  found.unshift(best)
  return { found: true, path: best.path, version: best.version, source: best.source, candidates: found }
}

/** First frame → `poster.jpg`, so video cards have a thumbnail (DEV-SPEC M6). */
export async function extractPoster(ffmpegPath, input, output) {
  if (!ffmpegPath) return false
  try {
    await run(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '0', '-i', input, '-frames:v', '1', '-vf', 'scale=640:-2', output], {})
    return true
  } catch {
    return false
  }
}

/** `Duration: 00:00:05.04` → seconds. Also used for clips whose record has none. */
export function parseDuration(text) {
  const match = /Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/.exec(text ?? '')
  if (!match) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
}

function parseTime(text) {
  const matches = [...text.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)]
  if (!matches.length) return null
  const [, h, m, s] = matches[matches.length - 1]
  return Number(h) * 3600 + Number(m) * 60 + Number(s)
}

function hasAudio(text) {
  return /Stream #\d+:\d+.*: Audio:/.test(text ?? '')
}

function srtTime(seconds) {
  const total = Math.max(0, seconds)
  const h = String(Math.floor(total / 3600)).padStart(2, '0')
  const m = String(Math.floor((total % 3600) / 60)).padStart(2, '0')
  const s = String(Math.floor(total % 60)).padStart(2, '0')
  const ms = String(Math.round((total - Math.floor(total)) * 1000)).padStart(3, '0')
  return `${h}:${m}:${s},${ms}`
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
  if (!size || size === 'source') return { width: first.width, height: first.height }
  const match = /^(\d+)x(\d+)$/.exec(String(size))
  if (!match) return { width: first.width, height: first.height }
  return { width: Number(match[1]), height: Number(match[2]) }
}

/**
 * Compose 1+ clips into one film (DEV-SPEC M8):统一尺寸/帧率, 过渡, 逐段字幕,
 * 配乐与原声, ffmpeg stderr 上的进度.
 *
 * 只给一段时不是「拼接」而是「剪一条视频」：裁头尾、换尺寸、配乐、字幕都照走，
 * 走的是 concat n=1 的同一条滤镜链，所以不需要单独的一条编辑分支。
 */
export async function composeFilm({
  store,
  config,
  clips,
  transition = 'cut',
  transitionSec = 0.5,
  subtitle = { enabled: false, fontSize: 'medium', texts: [] },
  audio = { music: null, keepOriginal: true },
  size = 'source',
  workId,
  signal,
  onProgress,
}) {
  if (!Array.isArray(clips) || clips.length < 1) {
    throw new FilmError('至少要选一段才能合成', { code: 'invalid_params' })
  }
  const detected = await detectFfmpeg(config.ffmpegPath)
  if (!detected.found) {
    throw new FilmError('找不到 ffmpeg：在设置 → 输出里填写 ffmpeg 路径', { code: 'ffmpeg_missing', status: 501 })
  }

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
    const start = Number(clip.in) || 0
    const end = Number(clip.out) || probed
    resolved.push({
      abs,
      start,
      end,
      duration: Math.max(0.2, Math.min(end, probed) - start),
      hasAudio: hasAudio(probe.stderr),
      width: work.params?.width ?? 1280,
      height: work.params?.height ?? 720,
    })
  }

  const { width, height } = parseSize(size, resolved[0])
  const fade = transition === 'fade'
  const transitionDuration = Math.min(
    Number(transitionSec) || 0.5,
    ...resolved.slice(0, -1).map((clip, i) => Math.min(clip.duration, resolved[i + 1].duration) / 2),
  )
  const total = resolved.reduce((sum, clip) => sum + clip.duration, 0) - (fade ? transitionDuration * (resolved.length - 1) : 0)

  const workDir = path.join(store.root, dayStamp(), workId)
  await ensureDir(workDir)

  const inputs = []
  for (const clip of resolved) inputs.push('-i', clip.abs)
  let musicIndex = null
  if (audio?.music) {
    const musicPath = path.isAbsolute(audio.music) ? audio.music : store.abs(audio.music)
    inputs.push('-i', musicPath)
    musicIndex = resolved.length
  }

  const filters = []
  resolved.forEach((clip, i) => {
    filters.push(
      `[${i}:v]trim=start=${clip.start}:end=${clip.start + clip.duration},setpts=PTS-STARTPTS,` +
        `scale=${width}:${height}:force_original_aspect_ratio=decrease,` +
        `pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,setsar=1,fps=30[v${i}]`,
    )
  })

  let videoLabel
  if (fade && resolved.length > 1) {
    let previous = 'v0'
    let offset = 0
    for (let i = 1; i < resolved.length; i += 1) {
      offset += resolved[i - 1].duration - transitionDuration
      const out = i === resolved.length - 1 ? 'vout' : `x${i}`
      filters.push(
        `[${previous}][v${i}]xfade=transition=fade:duration=${transitionDuration.toFixed(3)}:offset=${offset.toFixed(3)}[${out}]`,
      )
      previous = out
    }
    videoLabel = 'vout'
  } else {
    filters.push(`${resolved.map((_, i) => `[v${i}]`).join('')}concat=n=${resolved.length}:v=1:a=0[vout]`)
    videoLabel = 'vout'
  }

  // Only build the original-audio chain when it is actually mapped: an unused
  // filter output makes ffmpeg refuse the whole graph.
  const keepOriginal = audio?.keepOriginal !== false
  const anyAudio = resolved.some((clip) => clip.hasAudio)
  const wantsOriginal = keepOriginal && (anyAudio || !audio?.music)
  let audioLabel = null
  if (wantsOriginal) {
    resolved.forEach((clip, i) => {
      if (clip.hasAudio) {
        filters.push(
          `[${i}:a]aresample=48000,aformat=channel_layouts=stereo,atrim=0:${clip.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${i}]`,
        )
      } else {
        filters.push(`anullsrc=r=48000:cl=stereo:d=${clip.duration.toFixed(3)}[a${i}]`)
      }
    })
    let originalLabel
    if (fade && resolved.length > 1) {
      let previous = 'a0'
      for (let i = 1; i < resolved.length; i += 1) {
        const out = i === resolved.length - 1 ? 'aout' : `ax${i}`
        filters.push(`[${previous}][a${i}]acrossfade=d=${transitionDuration.toFixed(3)}[${out}]`)
        previous = out
      }
      originalLabel = 'aout'
    } else {
      filters.push(`${resolved.map((_, i) => `[a${i}]`).join('')}concat=n=${resolved.length}:v=0:a=1[aout]`)
      originalLabel = 'aout'
    }
    audioLabel = originalLabel
  }

  if (audio?.music) {
    filters.push(
      `[${musicIndex}:a]aresample=48000,aformat=channel_layouts=stereo,volume=0.3,atrim=0:${total.toFixed(3)},asetpts=PTS-STARTPTS[mus]`,
    )
    if (audioLabel) {
      filters.push(`[${audioLabel}][mus]amix=inputs=2:duration=first:dropout_transition=0[amixed]`)
      audioLabel = 'amixed'
    } else {
      audioLabel = 'mus'
    }
  }

  if (!audioLabel) {
    filters.push(`anullsrc=r=48000:cl=stereo:d=${total.toFixed(3)}[asilence]`)
    audioLabel = 'asilence'
  }

  const subtitleEnabled = Boolean(subtitle?.enabled)
  if (subtitleEnabled) {
    const srt = buildSrt(subtitle.texts, resolved)
    if (srt.trim()) {
      await writeFile(path.join(workDir, 'film.srt'), `${srt}\n`, 'utf8')
      const fontSize = FONT_SIZES[subtitle.fontSize] ?? FONT_SIZES.medium
      // cwd is workDir, so the filter never has to escape a Windows drive path.
      filters.push(
        `[${videoLabel}]subtitles=film.srt:force_style='FontName=${FONT_NAME},FontSize=${fontSize},Outline=1,Shadow=0'[vsub]`,
      )
      videoLabel = 'vsub'
    }
  }

  const output = 'film.mp4'
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'info',
    ...inputs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    `[${videoLabel}]`,
    '-map',
    `[${audioLabel}]`,
    '-c:v',
    'libx264',
    '-preset',
    'medium',
    '-crf',
    '20',
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    '128k',
    '-ar',
    '48000',
    '-movflags',
    '+faststart',
    '-t',
    total.toFixed(3),
    output,
  ]

  await run(detected.path, args, {
    cwd: workDir,
    signal,
    onStderr: (text) => {
      const seconds = parseTime(text)
      if (seconds !== null && total > 0) onProgress?.(Math.min(0.98, Math.max(0.02, seconds / total)))
    },
  })

  const files = [{ rel: `${dayStamp()}/${workId}/film.mp4`, bytes: 0, mime: 'video/mp4', role: 'main' }]
  const { stat } = await import('node:fs/promises')
  const posterPath = path.join(workDir, 'poster.jpg')
  if (await extractPoster(detected.path, path.join(workDir, output), posterPath)) {
    try {
      const info = await stat(posterPath)
      files.push({ rel: `${dayStamp()}/${workId}/poster.jpg`, bytes: info.size, mime: 'image/jpeg', role: 'poster' })
    } catch {
      /* no poster; the card falls back to a placeholder */
    }
  }
  if (subtitleEnabled) {
    const srtPath = path.join(workDir, 'film.srt')
    try {
      const info = await stat(srtPath)
      files.push({ rel: `${dayStamp()}/${workId}/film.srt`, bytes: info.size, mime: 'text/plain; charset=utf-8', role: 'subtitle' })
    } catch {
      /* subtitles were disabled because no text was given */
    }
  }
  try {
    const info = await stat(path.join(workDir, output))
    files[0].bytes = info.size
  } catch {
    /* ignore */
  }

  return { files, width, height, durationSec: Math.round(total * 10) / 10 }
}
