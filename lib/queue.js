import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { clamp, dayStamp, ensureDir, newId, nowIso, removeFile } from './util.js'
import { GatewayError } from './gateway.js'

const FINAL = new Set(['done', 'failed', 'cancelled', 'interrupted'])
const IMAGE_ESTIMATE_MS = 24000
const VIDEO_ESTIMATE_MS = { 5: 45000, 10: 95000 }

function estimateFor(kind, params) {
  if (kind !== 'video') return IMAGE_ESTIMATE_MS
  return VIDEO_ESTIMATE_MS[Number(params?.duration)] ?? 60000
}

/**
 * One queue for images, videos and films (DEV-SPEC M5). Everything the UI shows
 * about progress, cancellation and retry comes from this object: no other part
 * of the package is allowed to poll the gateway.
 */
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

  outputRoot() {
    return this.store.root
  }

  /** Public, JSON-safe task shape (docs/API.md §4). */
  view(task) {
    return {
      id: task.id,
      workId: task.workId,
      kind: task.kind,
      phase: task.phase,
      progress: Math.round(task.progress * 1000) / 1000,
      etaMs: task.etaMs ?? null,
      message: task.message ?? null,
      model: task.model ?? null,
      prompt: task.prompt ?? '',
      params: task.params ?? {},
      gatewayTaskId: task.gatewayTaskId ?? null,
      error: task.error ?? null,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      startedAt: task.startedAt ?? null,
      endedAt: task.endedAt ?? null,
      result: task.result ?? null,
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

  activeCount() {
    return [...this.tasks.values()].filter((task) => !FINAL.has(task.phase)).length
  }

  submit(job) {
    const now = nowIso()
    const task = {
      id: newId('t'),
      workId: job.workId ?? newId('w'),
      kind: job.kind,
      phase: 'queued',
      progress: 0,
      etaMs: estimateFor(job.kind, job.params),
      message: null,
      model: job.model ?? null,
      prompt: job.prompt ?? '',
      params: job.params ?? {},
      job,
      gatewayTaskId: null,
      error: null,
      createdAt: now,
      updatedAt: now,
      startedAt: null,
      endedAt: null,
      result: null,
      cancelled: false,
      controller: new AbortController(),
      works: [],
    }
    this.tasks.set(task.id, task)
    this.pending.push(task)
    this.prune()
    this.pump()
    return task
  }

  prune() {
    if (this.tasks.size <= 240) return
    const finished = [...this.tasks.values()]
      .filter((task) => FINAL.has(task.phase))
      .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
    while (this.tasks.size > 200 && finished.length) {
      const task = finished.shift()
      this.tasks.delete(task.id)
    }
  }

  touch(task, patch = {}) {
    Object.assign(task, patch, { updatedAt: nowIso() })
    this.onEvent?.(this.view(task))
  }

  /** Monotonic progress: a task never moves backwards and never returns past .99. */
  progress(task, value) {
    const next = clamp(value, task.progress, 0.99)
    if (next > task.progress) this.touch(task, { progress: next })
  }

  pump() {
    if (this.closed) return
    const limit = clamp(Number(this.config().maxConcurrent) || 4, 1, 8)
    while (this.running < limit && this.pending.length) {
      const task = this.pending.shift()
      if (task.cancelled) continue
      this.running += 1
      this.touch(task, { phase: 'running', startedAt: nowIso(), progress: 0.02 })
      this.run(task)
        .catch((error) => this.fail(task, error))
        .finally(() => {
          this.running -= 1
          this.touch(task, { endedAt: nowIso() })
          this.pump()
        })
    }
  }

  fail(task, error) {
    if (task.phase === 'cancelled') return
    const message = error instanceof GatewayError
      ? error.message
      : String(error?.message ?? error)
    task.phase = 'failed'
    task.error = message
    task.progress = 1
    this.touch(task, { phase: 'failed', error: message, progress: 1 })
    for (const work of task.works) {
      this.store.update(work.id, { status: 'failed', error: message }).catch(() => {})
    }
  }

  async run(task) {
    if (task.kind === 'image') return this.runImage(task)
    if (task.kind === 'video') return this.runVideo(task)
    if (task.kind === 'film') return this.runFilm(task)
    throw new Error(`unknown kind: ${task.kind}`)
  }

  ensureAlive(task) {
    if (task.cancelled) {
      const error = new Error('已取消')
      error.name = 'Cancelled'
      throw error
    }
  }

  workDir() {
    return path.join(this.store.root, dayStamp())
  }

  /** ffmpeg is probed once per queue; `false` when the machine has none. */
  async ffmpegPath() {
    if (this.detectedFfmpeg === undefined) {
      const { detectFfmpeg } = await import('./film.js')
      const result = await detectFfmpeg(this.config().ffmpegPath)
      this.detectedFfmpeg = result.found ? result.path : false
    }
    return this.detectedFfmpeg || null
  }

  /**
   * 忘掉那次探测：装完新 ffmpeg、或者用户改了路径之后调一次，下一张卡就会重新
   * 找一遍——不重置的话「装好了但封面还是不出来」要等到重开窗口才消失。
   */
  resetFfmpeg() {
    this.detectedFfmpeg = undefined
  }

  // ---------------------------------------------------------------- image

  async runImage(task) {
    const job = task.job
    const workDir = path.join(this.workDir(), task.workId)
    await ensureDir(workDir)
    const startedAt = Date.now()
    const timer = setInterval(() => {
      this.progress(task, clamp((Date.now() - startedAt) / IMAGE_ESTIMATE_MS, 0, 0.9))
      task.etaMs = Math.max(0, IMAGE_ESTIMATE_MS - (Date.now() - startedAt))
    }, 700)

    let items
    try {
      items = await this.gateway.generateImages({
        model: job.model,
        prompt: job.prompt,
        width: job.params.width,
        height: job.params.height,
        format: job.params.format,
        count: job.params.count,
        seed: job.params.seed,
        watermark: job.params.watermark,
        refs: job.refs ?? [],
      })
    } finally {
      clearInterval(timer)
    }
    this.ensureAlive(task)

    // Formats differ per protocol: png / jpeg / webp. Map once, and keep the
    // mime in step with the extension so the panel can serve the file.
    const format = String(job.params.format ?? 'png')
    const ext = format === 'jpeg' || format === 'jpg' ? 'jpg' : format === 'webp' ? 'webp' : 'png'
    const mime = ext === 'jpg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : 'image/png'
    const files = []
    const failures = []
    for (const [index, item] of items.entries()) {
      this.ensureAlive(task)
      const rel = `${dayStamp()}/${task.workId}/img-${index + 1}.${ext}`
      const dest = this.store.abs(rel)
      try {
        if (item.url) {
          const bytes = await this.gateway.download(item.url, dest)
          files.push({ rel, bytes, mime, role: 'main' })
        } else if (item.b64) {
          await ensureDir(path.dirname(dest))
          const buf = Buffer.from(item.b64, 'base64')
          await writeFile(dest, buf)
          files.push({ rel, bytes: buf.length, mime, role: 'main' })
        } else {
          failures.push('网关没有返回图片地址')
        }
      } catch (error) {
        failures.push(String(error?.message ?? error))
      }
      this.progress(task, 0.55 + (0.4 * (index + 1)) / items.length)
    }

    const status = files.length === 0 ? 'failed' : failures.length ? 'partial' : 'succeeded'
    const work = {
      id: task.workId,
      kind: 'image',
      status,
      source: job.source ?? 'bench',
      prompt: job.prompt,
      model: job.model,
      params: job.params,
      files,
      remoteUrl: items.find((item) => item.url)?.url ?? null,
      durationSec: null,
      error: failures.length ? failures.slice(0, 3).join('；') : null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    await this.store.add(work)
    task.works.push(work)

    if (status === 'failed') {
      throw new GatewayError(failures[0] ?? '生成失败')
    }

    this.touch(task, {
      phase: 'done',
      progress: 1,
      etaMs: 0,
      result: {
        workId: work.id,
        workIds: [work.id],
        urls: files.map((file) => file.rel),
      },
    })
  }

  // ---------------------------------------------------------------- video

  async runVideo(task) {
    const job = task.job
    const count = job.params.count ?? 1
    const estimate = estimateFor('video', job.params)
    const startedAt = Date.now()
    const workIds = []
    const gatewayIds = []
    const errors = []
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
          model: job.model,
          prompt: job.prompt,
          width: job.params.width,
          height: job.params.height,
          resolution: job.params.resolution,
          ratio: job.params.ratio,
          duration: job.params.duration,
          seed: job.params.seed,
          watermark: job.params.watermark,
          firstFrame: job.firstFrame ?? null,
          lastFrame: job.lastFrame ?? null,
        })
        gatewayIds.push(created.id)
        this.touch(task, { gatewayTaskId: created.id, phase: 'running' })
        await this.collectVideo(task, job, created.id, workId, workIds, errors)
        this.progress(task, 0.2 + (0.75 * (index + 1)) / count)
      }
    } finally {
      clearInterval(timer)
    }

    if (workIds.length === 0 || errors.length === workIds.length) {
      throw new GatewayError(errors[0] ?? '生成失败')
    }

    this.touch(task, {
      phase: 'done',
      progress: 1,
      etaMs: 0,
      result: {
        workId: workIds[0],
        workIds,
        gatewayTaskIds: gatewayIds,
        urls: task.works.flatMap((work) => work.files.map((file) => file.rel)),
      },
    })
  }

  async collectVideo(task, job, gatewayTaskId, workId, workIds, errors) {
    const deadline = Date.now() + 600000
    let view = null
    while (Date.now() < deadline) {
      this.ensureAlive(task)
      view = await this.gateway.getTask(gatewayTaskId)
      if (view.videoUrl) break
      if (['failed', 'cancelled', 'expired'].includes(view.status)) break
      await new Promise((resolve) => setTimeout(resolve, 5000))
    }
    this.ensureAlive(task)

    if (!view?.videoUrl) {
      const message = view?.error ? String(view.error) : `网关任务 ${view?.status ?? '超时'}`
      errors.push(message)
      const failed = {
        id: workId,
        kind: 'video',
        status: view?.status === 'cancelled' ? 'cancelled' : 'failed',
        source: job.source ?? 'bench',
        prompt: job.prompt,
        model: job.model,
        params: job.params,
        files: [],
        remoteUrl: null,
        durationSec: job.params.duration,
        error: message,
        createdAt: nowIso(),
        updatedAt: nowIso(),
      }
      await this.store.add(failed)
      task.works.push(failed)
      return
    }

    this.touch(task, { phase: 'downloading' })
    const rel = `${dayStamp()}/${workId}/video-1.mp4`
    const bytes = await this.gateway.download(view.videoUrl, this.store.abs(rel))
    const files = [{ rel, bytes, mime: 'video/mp4', role: 'main' }]
    // A first-frame poster is what makes the works grid scannable; without
    // ffmpeg the card falls back to a placeholder instead.
    const ffmpegPath = await this.ffmpegPath()
    if (ffmpegPath) {
      const { extractPoster } = await import('./film.js')
      const posterRel = `${dayStamp()}/${workId}/poster.jpg`
      if (await extractPoster(ffmpegPath, this.store.abs(rel), this.store.abs(posterRel))) {
        files.push({ rel: posterRel, bytes: 0, mime: 'image/jpeg', role: 'poster' })
      }
    }
    const work = {
      id: workId,
      kind: 'video',
      status: 'succeeded',
      source: job.source ?? 'bench',
      prompt: job.prompt,
      model: job.model,
      params: job.params,
      files,
      remoteUrl: view.videoUrl,
      durationSec: view.durationSec ?? job.params.duration ?? null,
      error: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    await this.store.add(work)
    task.works.push(work)
  }

  // ---------------------------------------------------------------- film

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
        store: this.store,
        config: this.config(),
        clips: job.clips,
        transition: job.transition,
        transitionSec: job.transitionSec,
        subtitle: job.subtitle,
        audio: job.audio,
        size: job.size,
        workId: task.workId,
        signal: task.controller.signal,
        onProgress: (value) => {
          task.filmProgress = value
        },
      })
    } finally {
      clearInterval(timer)
    }
    this.ensureAlive(task)

    const work = {
      id: task.workId,
      kind: 'film',
      status: 'succeeded',
      source: 'film',
      prompt: job.title ?? '',
      model: null,
      params: {
        width: result.width,
        height: result.height,
        count: 1,
        ...(result.durationSec ? { duration: Math.round(result.durationSec) } : {}),
      },
      files: result.files,
      remoteUrl: null,
      durationSec: result.durationSec,
      clips: job.clips.map((clip) => clip.workId),
      error: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    }
    await this.store.add(work)
    task.works.push(work)
    this.touch(task, {
      phase: 'done',
      progress: 1,
      etaMs: 0,
      result: { workId: work.id, workIds: [work.id], urls: result.files.map((file) => file.rel) },
    })
  }

  // ---------------------------------------------------------------- cancel

  async cancel(id) {
    const task = this.tasks.get(id)
    if (!task) return null
    if (FINAL.has(task.phase)) return this.view(task)
    task.cancelled = true
    const queuedIndex = this.pending.indexOf(task)
    if (queuedIndex !== -1) this.pending.splice(queuedIndex, 1)

    const gatewayTaskId = task.gatewayTaskId
    if (gatewayTaskId) {
      try {
        await this.gateway.cancelTask(gatewayTaskId)
      } catch {
        /* the task may already be finished upstream; cancel locally anyway */
      }
    }
    if (task.kind === 'film') {
      try {
        task.controller.abort()
      } catch {
        /* ignore */
      }
    }
    for (const work of task.works) {
      if (work.status === 'succeeded') continue
      await removeFile(this.store.abs(work.files?.[0]?.rel ?? ''))
    }
    this.touch(task, { phase: 'cancelled', progress: task.progress, endedAt: nowIso() })
    return this.view(task)
  }

  close() {
    this.closed = true
    for (const task of this.tasks.values()) {
      if (!FINAL.has(task.phase)) {
        task.cancelled = true
        try {
          task.controller.abort()
        } catch {
          /* ignore */
        }
        task.phase = 'interrupted'
        task.error = '服务关闭时中断'
      }
    }
    this.pending.length = 0
  }
}
