/**
 * Film pipeline test: real ffmpeg, two clips of different orientation, one with
 * audio and one without, both transitions, subtitles on. Run `node test/film.mjs`.
 */
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Service } from '../lib/server.js'
import { fileKeyAdapter } from '../lib/config.js'
import { detectFfmpeg, parseDuration } from '../lib/film.js'
import { dayStamp } from '../lib/util.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')

function ffmpegRun(bin, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { windowsHide: true })
    let out = ''
    child.stderr.on('data', (chunk) => {
      out += String(chunk)
    })
    child.on('close', (code) => (code === 0 ? resolve(out) : reject(new Error(out.split('\n').slice(-3).join(' ')))))
  })
}

const ffmpeg = await detectFfmpeg('')
if (!ffmpeg.found) {
  console.log('ffmpeg not found - skipping the film test')
  process.exit(0)
}
console.log(`ffmpeg ${ffmpeg.version} at ${ffmpeg.path}`)

const stateDir = await mkdtemp(path.join(os.tmpdir(), 'kamente-film-'))
const outputDir = path.join(stateDir, 'out')
const service = new Service({
  stateDir,
  config: { outputDir, ffmpegPath: ffmpeg.path, port: 0 },
  keys: fileKeyAdapter(path.join(stateDir, 'api-key')),
})
await service.start({ port: 0 })
await service.configStore.setKey('test')

const clipsDir = path.join(outputDir, dayStamp(), 'seeds')
await mkdir(clipsDir, { recursive: true })

async function makeClip(name, size, { audio }) {
  const file = path.join(clipsDir, name)
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=30:duration=5`]
  if (audio) args.push('-f', 'lavfi', '-i', 'sine=frequency=440:duration=5')
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast')
  if (audio) args.push('-c:a', 'aac', '-shortest')
  args.push(file)
  await ffmpegRun(ffmpeg.path, args)
  return file
}

await makeClip('wide.mp4', '1280x720', { audio: true })
await makeClip('tall.mp4', '720x1280', { audio: false })

const workA = {
  id: 'w_seed_wide',
  kind: 'video',
  status: 'succeeded',
  source: 'bench',
  prompt: '宽屏片段',
  model: 'doubao-seedance-2.5',
  params: { width: 1280, height: 720, count: 1, duration: 5 },
  files: [{ rel: `${dayStamp()}/seeds/wide.mp4`, bytes: 1, mime: 'video/mp4', role: 'main' }],
  durationSec: 5,
}
const workB = {
  ...workA,
  id: 'w_seed_tall',
  prompt: '竖屏片段',
  params: { width: 720, height: 1280, count: 1, duration: 5 },
  files: [{ rel: `${dayStamp()}/seeds/tall.mp4`, bytes: 1, mime: 'video/mp4', role: 'main' }],
}
await service.store.add(workA)
await service.store.add(workB)

const base = `http://127.0.0.1:${service.port}`
const token = service.token
const api = async (pathname, init = {}) => {
  const res = await fetch(`${base}${pathname}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-kamente-token': token, ...(init.headers ?? {}) },
  })
  const body = await res.json().catch(() => ({}))
  return { status: res.status, body }
}

function probeDuration(file) {
  return ffmpegRun(ffmpeg.path, ['-hide_banner', '-i', file, '-f', 'null', '-']).then((text) => parseDuration(text))
}

let failures = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

async function waitTask(id, timeoutMs = 180000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const task = service.queue.get(id)
    if (task && ['done', 'failed', 'cancelled', 'interrupted'].includes(task.phase)) return task
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('timed out')
}

await check('fade + subtitles + mixed orientation compose into one film', async () => {
  const res = await api('/api/films', {
    method: 'POST',
    body: JSON.stringify({
      clips: [{ workId: 'w_seed_wide' }, { workId: 'w_seed_tall' }],
      transition: 'fade',
      transitionSec: 0.5,
      subtitle: { enabled: true, fontSize: 'medium', texts: ['第一段字幕', ''] },
      audio: { keepOriginal: true },
      size: '1920x1080',
    }),
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const task = await waitTask(res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const work = await service.store.get(task.result.workId)
  assert.equal(work.kind, 'film')
  assert.equal(work.params.width, 1920)
  assert.equal(work.params.height, 1080)
  const film = service.store.abs(work.files[0].rel)
  const info = await stat(film)
  assert.ok(info.size > 10000, `film is ${info.size} bytes`)
  const duration = await probeDuration(film)
  assert.ok(duration >= 9 && duration <= 10.2, `duration ${duration}`)
  assert.ok(
    work.files.some((file) => file.role === 'subtitle'),
    'film.srt should be recorded',
  )
  console.log(`       film: ${info.size} bytes, ${duration?.toFixed(2)} s, files ${work.files.length}`)
})

await check('cut transition without original audio keeps working', async () => {
  const res = await api('/api/films', {
    method: 'POST',
    body: JSON.stringify({
      clips: [{ workId: 'w_seed_wide' }, { workId: 'w_seed_tall' }],
      transition: 'cut',
      subtitle: { enabled: false },
      audio: { keepOriginal: false },
      size: 'source',
    }),
  })
  const task = await waitTask(res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const work = await service.store.get(task.result.workId)
  assert.equal(work.params.width, 1280)
  const duration = await probeDuration(service.store.abs(work.files[0].rel))
  assert.ok(duration >= 9.6 && duration <= 10.4, `duration ${duration}`)
})

// 一段也能合成：这时它就是「剪这条视频」——裁 1.0–2.5 s，成片应该只有 1.5 s 左右。
await check('a single clip is composed as an edit of that clip', async () => {
  const res = await api('/api/films', {
    method: 'POST',
    body: JSON.stringify({
      clips: [{ workId: 'w_seed_wide', in: 1, out: 2.5 }],
      transition: 'cut',
      subtitle: { enabled: false },
      audio: { keepOriginal: false },
      size: 'source',
    }),
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const task = await waitTask(res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const work = await service.store.get(task.result.workId)
  const duration = await probeDuration(service.store.abs(work.files[0].rel))
  assert.ok(duration >= 1.3 && duration <= 2.2, `single-clip duration ${duration}`)
  console.log(`       single clip: ${duration?.toFixed(2)} s (expected ~1.5 s)`)
})

await check('an empty clip list is still refused', async () => {
  const res = await api('/api/films', { method: 'POST', body: JSON.stringify({ clips: [] }) })
  assert.equal(res.status, 400)
  assert.match(res.body.message, /至少/)
})

// M8 trim: 1.0–2.5 s + 3.0–5.0 s = 3.5 s of real footage, so the output must be
// about that long instead of the untrimmed 10 s.
await check('per-clip in/out trim shortens the film', async () => {
  const res = await api('/api/films', {
    method: 'POST',
    body: JSON.stringify({
      clips: [{ workId: 'w_seed_wide', in: 1, out: 2.5 }, { workId: 'w_seed_tall', in: 3, out: 5 }],
      transition: 'cut',
      subtitle: { enabled: false },
      audio: { keepOriginal: false },
      size: 'source',
    }),
  })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const task = await waitTask(res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const work = await service.store.get(task.result.workId)
  const duration = await probeDuration(service.store.abs(work.files[0].rel))
  assert.ok(duration >= 3.0 && duration <= 4.1, `trimmed duration ${duration}`)
  console.log(`       trimmed film: ${duration?.toFixed(2)} s (expected ~3.5 s)`)
})

await service.stop()
console.log(`\n${failures ? `${failures} failed` : 'all film checks passed'}`)
process.exit(failures ? 1 : 0)
