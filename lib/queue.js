import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { clamp, dayStamp, ensureDir, newId, nowIso, removeFile } from './util.js'
import { GatewayError } from './gateway.js'

const FINAL = new Set(['done', 'failed', 'cancelled', 'interrupted'])
const IMAGE_ESTIMATE_MS = 24000
const videoEstimate = (seconds) => 45000 + Math.max(0, (Number(seconds) || 5) - 5) * 10000
const estimateFor = (kind, params) => (kind === 'video' ? videoEstimate(params?.duration) : IMAGE_ESTIMATE_MS)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** One queue for images, videos and films; progress and cancellation live here. */
export class Queue {
  constructor({ store, gateway, config, onEvent }) {
    this.store = store
    this.gateway = gateway
    this.config = config
    this.onEvent = onEvent ?? (() => {})
    this.tasks = new Map()
    this.pending = []
    this.running = 0
    this.closed = false
  }

  outputRoot() { return this.store.root }

  view(task) {
    return {
      id: task.id, workId: task.workId, kind: task.kind, phase: task.phase,
      progress: Math.round(task.progress * 1000) / 1000, etaMs: task.etaMs ?? null, message: task.message ?? null,
      model: task.model ?? null, prompt: task.prompt ?? '', params: task.params ?? {}, gatewayTaskId: task.gatewayTaskId ?? null,
      error: task.error ?? null, createdAt: task.createdAt, updatedAt: task.updatedAt,
      startedAt: task.startedAt ?? null, endedAt: task.endedAt ?? null, result: task.result ?? null,
    }
  }

  list({ since } = {}) {
    const threshold = Number(since) || 0
    return [...this.tasks.values()]
      .filter((task) => !threshold || Date.parse(task.updatedAt) >= threshold)
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map((task) => this.view(task))
  }

  get(id) {
    const task = this.tasks.get(id)
    return task ? this.view(task) : null
  }

  activeCount() { return [...this.tasks.values()].filter((task) => !FINAL.has(task.phase)).length }

  submit(job) {
    const now = nowIso()
    const task = {
      id: newId('t'), workId: job.workId ?? newId('w'), kind: job.kind, phase: 'queued', progress: 0,
      etaMs: estimateFor(job.kind, job.params), message: null, model: job.model ?? null, prompt: job.prompt ?? '',
      params: job.params ?? {}, job, gatewayTaskId: null, error: null, createdAt: now, updatedAt: now,
      startedAt: null, endedAt: null, result: null, cancelled: false, controller: new AbortController(), works: [],
    }
    this.tasks.set(task.id, task); this.pending.push(task); this.prune(); this.pump()
    return task
  }

  prune() {
    if (this.tasks.size <= 240) return
    const finished = [...this.tasks.values()].filter((task) => FINAL.has(task.phase)).sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    while (this.tasks.size > 200 && finished.length) this.tasks.delete(finished.shift().id)
  }

  touch(task, patch = {}) {
    Object.assign(task, patch, { updatedAt: nowIso() }); this.onEvent?.(this.view(task))
  }
  progress(task, value) {
    const next = clamp(value, task.progress, 0.99); if (next > task.progress) this.touch(task, { progress: next })
  }

  pump() {
    if (this.closed) return
    const limit = clamp(Number(this.config().maxConcurrent) || 4, 1, 8)
    while (this.running < limit && this.pending.length) {
      const task = this.pending.shift()
      if (task.cancelled) continue
      this.running += 1
      this.touch(task, { phase: 'running', startedAt: nowIso(), progress: 0.02 })
      this.run(task).catch((error) => this.fail(task, error)).finally(() => {
        this.running -= 1
        this.touch(task, { endedAt: nowIso() })
        this.pump()
      })
    }
  }

  fail(task, error) {
    if (task.phase === 'cancelled') return
    const message = error instanceof GatewayError ? error.message : String(error?.message ?? error)
    this.touch(task, { phase: 'failed', error: message, progress: 1 })
    for (const work of task.works) this.store.update(work.id, { status: 'failed', error: message }).catch(() => {})
  }

  run(task) {
    const name = { image: 'runImage', video: 'runVideo', film: 'runFilm' }[task.kind]
    if (!name) throw new Error(`unknown kind: ${task.kind}`)
    return this[name](task)
  }

  ensureAlive(task) {
    if (!task.cancelled) return
    throw Object.assign(new Error('已取消'), { name: 'Cancelled' })
  }

  workDir() { return path.join(this.store.root, dayStamp()) }

  async ffmpegPath() {
    if (this.detectedFfmpeg === undefined) {
      const { detectFfmpeg } = await import('./film.js')
      const result = await detectFfmpeg(this.config().ffmpegPath)
      this.detectedFfmpeg = result.found ? result.path : false
    }
    return this.detectedFfmpeg || null
  }
  resetFfmpeg() { this.detectedFfmpeg = undefined }

  async runImage(task) {
    const job = task.job
    await ensureDir(path.join(this.workDir(), task.workId))
    const startedAt = Date.now()
    const timer = setInterval(() => {
      this.progress(task, clamp((Date.now() - startedAt) / IMAGE_ESTIMATE_MS, 0, 0.9))
      task.etaMs = Math.max(0, IMAGE_ESTIMATE_MS - (Date.now() - startedAt))
    }, 700)
    let items
    try {
      items = await this.gateway.generateImages({
        model: job.model, prompt: job.prompt, width: job.params.width, height: job.params.height,
        format: job.params.format, count: job.params.count, seed: job.params.seed, watermark: job.params.watermark, refs: job.refs ?? [],
      })
    } finally { clearInterval(timer) }
    this.ensureAlive(task)
    const format = String(job.params.format ?? 'png'), ext = format === 'jpeg' || format === 'jpg' ? 'jpg' : format === 'webp' ? 'webp' : 'png'
    const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png'
    const files = [], failures = []
    for (const [index, item] of items.entries()) {
      this.ensureAlive(task)
      const rel = `${dayStamp()}/${task.workId}/img-${index + 1}.${ext}`
      try {
        if (item.url) {
          files.push({ rel, bytes: await this.gateway.download(item.url, this.store.abs(rel)), mime, role: 'main' })
        } else if (item.b64) {
          await ensureDir(path.dirname(this.store.abs(rel))); const buf = Buffer.from(item.b64, 'base64')
          await writeFile(this.store.abs(rel), buf)
          files.push({ rel, bytes: buf.length, mime, role: 'main' })
        } else { failures.push('网关没有返回图片地址') }
      } catch (error) { failures.push(String(error?.message ?? error)) }
      this.progress(task, 0.55 + (0.4 * (index + 1)) / items.length)
    }

    const status = files.length === 0 ? 'failed' : failures.length ? 'partial' : 'succeeded'
    const work = {
      id: task.workId, kind: 'image', status, source: job.source ?? 'bench', prompt: job.prompt, model: job.model,
      params: job.params, files, remoteUrl: items.find((item) => item.url)?.url ?? null, durationSec: null,
      error: failures.length ? failures.slice(0, 3).join('；') : null, createdAt: nowIso(), updatedAt: nowIso(),
    }
    await this.store.add(work); task.works.push(work)
    if (status === 'failed') throw new GatewayError(failures[0] ?? '生成失败')
    this.touch(task, { phase: 'done', progress: 1, etaMs: 0, result: { workId: work.id, workIds: [work.id], urls: files.map((file) => file.rel) } })
  }

  async runVideo(task) {
    const job = task.job
    const count = job.params.count ?? 1
    const estimate = estimateFor('video', job.params)
    const startedAt = Date.now()
    const workIds = [], gatewayIds = [], errors = []
    const timer = setInterval(() => {
      this.progress(task, clamp((Date.now() - startedAt) / estimate, 0, 0.9))
      task.etaMs = Math.max(0, estimate - (Date.now() - startedAt))
    }, 1000)
    try {
      for (let index = 0; index < count; index += 1) {
        this.ensureAlive(task)
        const workId = index === 0 ? task.workId : newId('w')
        workIds.push(workId)
        const created = await this.gateway.createVideo({
          model: job.model, prompt: job.prompt, width: job.params.width, height: job.params.height, resolution: job.params.resolution, ratio: job.params.ratio, duration: job.params.duration,
          seed: job.params.seed, watermark: job.params.watermark, firstFrame: job.firstFrame ?? null, lastFrame: job.lastFrame ?? null,
        })
        gatewayIds.push(created.id); this.touch(task, { gatewayTaskId: created.id, phase: 'running' })
        await this.collectVideo(task, job, created.id, workId, errors)
        this.progress(task, 0.2 + (0.75 * (index + 1)) / count)
      }
    } finally { clearInterval(timer) }
    if (!workIds.length || errors.length === workIds.length) throw new GatewayError(errors[0] ?? '生成失败')
    this.touch(task, { phase: 'done', progress: 1, etaMs: 0, result: { workId: workIds[0], workIds, gatewayTaskIds: gatewayIds, urls: task.works.flatMap((work) => work.files.map((file) => file.rel)) } })
  }

  async collectVideo(task, job, gatewayTaskId, workId, errors) {
    const deadline = Date.now() + 600000
    let view = null
    while (Date.now() < deadline) {
      this.ensureAlive(task)
      view = await this.gateway.getTask(gatewayTaskId)
      if (view.videoUrl || ['failed', 'cancelled', 'expired'].includes(view.status)) break
      await sleep(5000)
    }
    this.ensureAlive(task)
    const base = { id: workId, kind: 'video', source: job.source ?? 'bench', prompt: job.prompt, model: job.model, params: job.params, durationSec: job.params.duration, createdAt: nowIso(), updatedAt: nowIso() }
    if (!view?.videoUrl) {
      const message = view?.error ? String(view.error) : `网关任务 ${view?.status ?? '超时'}`
      errors.push(message)
      const failed = { ...base, status: view?.status === 'cancelled' ? 'cancelled' : 'failed', files: [], remoteUrl: null, error: message }
      await this.store.add(failed); task.works.push(failed)
      return
    }

    this.touch(task, { phase: 'downloading' })
    const rel = `${dayStamp()}/${workId}/video-1.mp4`
    const files = [{ rel, bytes: await this.gateway.download(view.videoUrl, this.store.abs(rel)), mime: 'video/mp4', role: 'main' }]
    const ffmpegPath = await this.ffmpegPath()
    if (ffmpegPath) {
      const { extractPoster } = await import('./film.js')
      const posterRel = `${dayStamp()}/${workId}/poster.jpg`
      if (await extractPoster(ffmpegPath, this.store.abs(rel), this.store.abs(posterRel))) files.push({ rel: posterRel, bytes: 0, mime: 'image/jpeg', role: 'poster' })
    }
    const work = { ...base, status: 'succeeded', files, remoteUrl: view.videoUrl, durationSec: view.durationSec ?? job.params.duration ?? null, error: null }
    await this.store.add(work); task.works.push(work)
  }

  async runFilm(task) {
    const job = task.job
    const startedAt = Date.now()
    const timer = setInterval(() => {
      const local = task.filmProgress ?? 0
      this.progress(task, clamp(local > 0 ? local : (Date.now() - startedAt) / 120000, 0, 0.95))
    }, 900)
    let result
    try {
      const { composeFilm } = await import('./film.js')
      result = await composeFilm({
        store: this.store, config: this.config(), clips: job.clips, transition: job.transition,
        transitionSec: job.transitionSec, subtitle: job.subtitle, audio: job.audio, size: job.size,
        workId: task.workId, signal: task.controller.signal, onProgress: (value) => { task.filmProgress = value },
      })
    } finally { clearInterval(timer) }
    this.ensureAlive(task)
    const work = {
      id: task.workId, kind: 'film', status: 'succeeded', source: 'film', prompt: job.title ?? '', model: null,
      params: { width: result.width, height: result.height, count: 1, ...(result.durationSec ? { duration: Math.round(result.durationSec) } : {}) },
      files: result.files, remoteUrl: null, durationSec: result.durationSec, clips: job.clips.map((clip) => clip.workId),
      error: null, createdAt: nowIso(), updatedAt: nowIso(),
    }
    await this.store.add(work); task.works.push(work)
    this.touch(task, { phase: 'done', progress: 1, etaMs: 0, result: { workId: work.id, workIds: [work.id], urls: result.files.map((file) => file.rel) } })
  }

  async cancel(id) {
    const task = this.tasks.get(id)
    if (!task) return null
    if (FINAL.has(task.phase)) return this.view(task)
    task.cancelled = true
    const queuedIndex = this.pending.indexOf(task)
    if (queuedIndex !== -1) this.pending.splice(queuedIndex, 1)
    if (task.gatewayTaskId) await this.gateway.cancelTask(task.gatewayTaskId).catch(() => {})
    if (task.kind === 'film') task.controller.abort()
    for (const work of task.works) {
      if (work.status !== 'succeeded') await removeFile(this.store.abs(work.files?.[0]?.rel ?? ''))
    }
    this.touch(task, { phase: 'cancelled', progress: task.progress, endedAt: nowIso() })
    return this.view(task)
  }

  close() {
    this.closed = true
    for (const task of this.tasks.values()) {
      if (FINAL.has(task.phase)) continue
      task.cancelled = true
      task.controller.abort()
      task.phase = 'interrupted'
      task.error = '服务关闭时中断'
    }
    this.pending.length = 0
  }
}
