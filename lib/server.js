import http from 'node:http'
import path from 'node:path'
import { createReadStream } from 'node:fs'
import { readFile, rm, stat, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ConfigStore, DEFAULT_CONFIG, OPENAI_BASE, envThenFileKeyAdapter, normalizeConfig, pickConfig } from './config.js'
import { Gateway } from './gateway.js'
import { isNewerFfmpegVersion } from './film.js'
import { Queue } from './queue.js'
import { WorksStore } from './store.js'
import { MODEL_CAPS, asOpenAICaps, capsOf, labelOf, modelsOf, normalizeParams, tableFor } from './caps.js'
import { readAttachment, resolveImportRoot, scanAttachments, sniffImage } from './importer.js'
import { dayStamp, defaultStateDir, ensureDir, mimeOf, newId, nowIso, readJsonFile, shortToken, writeJsonAtomic } from './util.js'
import { pluginVersion } from './version.js'

const version = () => pluginVersion()
const MAX_BODY = 4 * 1024 * 1024
const FFMPEG_LATEST_TTL_MS = 6 * 60 * 60 * 1000
const FFMPEG_LATEST_RETRY_MS = 5 * 60 * 1000
const LIB_DIR = path.dirname(fileURLToPath(import.meta.url))
const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message)
    Object.assign(this, { status, code, extra })
  }
}

const imageIdsOfOpenAI = () => Object.entries(MODEL_CAPS).filter(([, caps]) => caps.kind === 'image')
  .sort(([, a], [, b]) => Number(b.protocol === 'openai') - Number(a.protocol === 'openai'))
  .map(([id, caps]) => ({ id, ...asOpenAICaps(caps) }))

async function ensureToken(stateDir) {
  const file = path.join(stateDir, 'token')
  const saved = (await readFile(file, 'utf8').catch(() => '')).trim()
  if (TOKEN_RE.test(saved)) return saved
  const fresh = shortToken()
  await writeFile(file, `${fresh}\n`, { mode: 0o600 }).catch(() => {})
  return fresh
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload), 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
  })
  res.end(payload)
}

async function readJson(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new HttpError(413, 'invalid_params', '请求体过大')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new HttpError(400, 'invalid_params', '请求体不是合法 JSON') }
}

function isLocalHost(hostHeader) {
  const raw = String(hostHeader ?? '').trim().toLowerCase()
  if (!raw) return false
  try { return LOOPBACK_HOSTS.has(new URL(`http://${raw}`).hostname) } catch { return false }
}

/** Rewrite service-relative file URLs to the plugin proxy prefix in JSON. */
export function rewriteFileUrls(text, prefix) {
  return String(text).replaceAll('"/api/file?', `"${prefix}/file?`).replaceAll('"/api/import/thumb?', `"${prefix}/import/thumb?`)
}

function rangeHeaders(req, size) {
  const match = /bytes=(\d*)-(\d*)/.exec(String(req.headers.range ?? ''))
  if (!match) return null
  const start = match[1] ? Number(match[1]) : 0
  const end = match[2] ? Number(match[2]) : size - 1
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  if (start >= size) return { start: 0, end: 0, invalid: true }
  return { start, end: Math.min(end, size - 1) }
}

async function streamFile(req, res, file, { download = false } = {}) {
  const info = await stat(file).catch(() => null)
  if (!info) throw new HttpError(404, 'not_found', '文件不存在或已被删除')
  const base = {
    'content-type': mimeOf(file), 'cache-control': 'no-store', 'accept-ranges': 'bytes',
    'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
  }
  const range = rangeHeaders(req, info.size)
  if (range?.invalid) {
    res.writeHead(416, { 'content-range': `bytes */${info.size}` })
    res.end()
    return
  }
  if (range) {
    res.writeHead(206, { ...base, 'content-range': `bytes ${range.start}-${range.end}/${info.size}`, 'content-length': range.end - range.start + 1 })
    createReadStream(file, { start: range.start, end: range.end }).pipe(res)
    return
  }
  res.writeHead(200, { ...base, 'content-length': info.size })
  createReadStream(file).pipe(res)
}

export class Service {
  constructor({ stateDir, config, persist, keys, importRoot }) {
    this.stateDir = stateDir ?? defaultStateDir()
    this.importRoot = importRoot || resolveImportRoot()
    this.configStore = new ConfigStore({
      stateDir: this.stateDir, persist, keys: keys ?? envThenFileKeyAdapter('KAMENTE_API_KEY', path.join(this.stateDir, 'api-key')),
      config: normalizeConfig(config),
    })
    this.startedAt = nowIso()
    Object.assign(this, { token: '', server: null, port: 0, store: null, queue: null, gateway: null, ideas: [] })
    this.capsCache = { models: MODEL_CAPS, available: { image: [], video: [] }, source: 'baseline', fetchedAt: null }
    this.ffmpegInstall = { phase: 'idle', received: 0, total: 0, message: null }
    this.ffmpegLatest = { version: '', fetchedAt: null, error: null, pending: false, nextTry: 0 }
  }

  async init() {
    await ensureDir(this.stateDir); this.token = await ensureToken(this.stateDir); await this.configStore.load()
    this.store = new WorksStore({ root: this.configStore.outputDir(), token: this.token })
    await this.store.init()
    this.gateway = new Gateway({ config: () => this.configStore.get(), key: () => this.configStore.readKey() })
    this.queue = new Queue({ store: this.store, gateway: this.gateway, config: () => this.configStore.get() })
    this.ideas = (await readJsonFile(path.join(LIB_DIR, 'ideas.json'), [])) ?? []
    const protocol = this.configStore.get().protocol
    this.capsCache = { models: tableFor(protocol), available: this.availability(protocol), source: 'baseline', fetchedAt: null }
    return this
  }

  availability(protocol) {
    return { image: modelsOf('image', protocol).map((model) => model.id), video: modelsOf('video', protocol).map((model) => model.id) }
  }

  resetCaps() {
    const protocol = this.configStore.get().protocol
    this.capsCache = { models: tableFor(protocol), available: this.availability(protocol), source: 'baseline', fetchedAt: null }
  }

  async start({ port } = {}) {
    await this.init()
    const desired = port ?? this.configStore.get().port ?? 47321
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        const isParams = error?.name === 'ParamsError' || error?.code === 'invalid_params'
        const status = error instanceof HttpError ? error.status : isParams ? 400 : error?.status ?? 500
        const code = error instanceof HttpError ? error.code : isParams ? 'invalid_params' : error?.code ?? 'internal'
        const extra = { ...(error?.field ? { field: error.field } : {}), ...(error?.allowed != null ? { allowed: error.allowed } : {}), ...(error?.extra ?? {}) }
        if (!res.headersSent) sendJson(res, status, { ok: false, code, message: String(error?.message ?? error), ...extra }); else res.end()
      })
    })
    this.server.headersTimeout = 60000
    await new Promise((resolve, reject) => { this.server.once('error', reject); this.server.listen(desired, '127.0.0.1', resolve) })
    this.port = this.server.address().port; this.store.setToken(this.token)
    await writeJsonAtomic(path.join(this.stateDir, 'instance.json'), { port: this.port, pid: process.pid, token: this.token, version: version(), startedAt: this.startedAt }, { mode: 0o600 })
    return this
  }

  async stop() {
    this.queue?.close()
    await new Promise((resolve) => { if (!this.server) return resolve(); this.server.close(() => resolve()); setTimeout(resolve, 1500) })
  }

  get origin() { return `http://127.0.0.1:${this.port}` }

  async handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://kamente.internal')
    if (!isLocalHost(req.headers.host)) throw new HttpError(403, 'forbidden', '只接受本机请求')
    const pathname = url.pathname
    const method = req.method ?? 'GET'

    if (pathname === '/health') {
      sendJson(res, 200, { ok: true, version: version(), pid: process.pid, port: this.port, startedAt: this.startedAt, outputDir: this.configStore.outputDir() }); return
    }
    if (!pathname.startsWith('/api/')) {
      if (pathname !== '/') throw new HttpError(404, 'not_found', '没有这个接口')
      if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'forbidden', '方法不允许')
      sendJson(res, 200, { ok: true, name: 'Kmedia 本地服务', version: version(), outputDir: this.configStore.outputDir(), hint: '这个端口只提供 API；界面在 DeepSeek Harness 的「Kmedia」里。' })
      return
    }
    if (method !== 'GET' && method !== 'HEAD' && String(req.headers['x-kamente-token'] ?? '') !== this.token) throw new HttpError(401, 'unauthorized', '缺少或错误的 X-Kamente-Token')
    const [head, ...rest] = pathname.slice('/api/'.length).split('/').filter(Boolean)

    if (head === 'file' && method === 'GET') {
      if (String(url.searchParams.get('t') ?? '') !== this.token) throw new HttpError(403, 'forbidden', '缺少文件访问令牌')
      const rel = String(url.searchParams.get('path') ?? ''), root = path.resolve(this.store.root), target = path.resolve(root, rel)
      if (!target.startsWith(root) || rel.includes('..')) throw new HttpError(403, 'forbidden', '只允许读取输出目录内的文件')
      await streamFile(req, res, target, { download: url.searchParams.get('download') === '1' })
      return
    }

    if (head === 'output' && method === 'POST' && rest[0] === 'delete') return this.postDeleteOutput(res)
    const decode = (value) => decodeURIComponent(value ?? '')
    const route = pathname.slice('/api/'.length).split('/').filter(Boolean).join('/')
    const routes = [
      ['GET', /^config\/key(?:\/.*)?$/, (q, s) => this.getConfigKey(q, s)],
      ['GET', /^config(?:\/.*)?$/, (q, s) => this.getConfig(q, s)],
      ['POST', /^config(?:\/.*)?$/, (q, s) => this.postConfig(q, s)],
      ['POST', /^test(?:\/.*)?$/, (q, s) => this.postTest(q, s)],
      ['GET', /^caps(?:\/.*)?$/, () => this.getCaps(res)],
      ['POST', /^caps\/refresh(?:\/.*)?$/, () => this.refreshCaps(res)],
      ['POST', /^generate(?:\/.*)?$/, (q, s) => this.postGenerate(q, s)],
      ['POST', /^films(?:\/.*)?$/, (q, s) => this.postFilm(q, s)],
      ['GET', /^tasks$/, (q, s, u) => this.getTasks(s, u)],
      ['GET', /^tasks\/([^/]+)(?:\/.*)?$/, (q, s, u, id) => this.getTask(s, decode(id))],
      ['DELETE', /^tasks\/([^/]+)(?:\/.*)?$/, (q, s, u, id) => this.deleteTask(s, decode(id))],
      ['GET', /^works$/, (q, s, u) => this.getWorks(s, u)],
      ['GET', /^works\/([^/]+)(?:\/.*)?$/, (q, s, u, id) => this.getWork(s, decode(id))],
      ['DELETE', /^works\/([^/]+)(?:\/.*)?$/, (q, s, u, id) => this.deleteWork(s, u, decode(id))],
      ['POST', /^works\/delete(?:\/.*)?$/, (q, s) => this.deleteWorks(q, s)],
      ['POST', /^works\/([^/]+)\/favorite(?:\/.*)?$/, (q, s, u, id) => this.postFavorite(q, s, decode(id))],
      ['GET', /^favorites(?:\/.*)?$/, (q, s, u) => this.getFavorites(s, u)],
      ['POST', /^favorites\/folders(?:\/.*)?$/, (q, s) => this.postFolder(q, s)],
      ['DELETE', /^favorites\/folders\/(.+)$/, (q, s, u, name) => this.deleteFolder(s, decode(name))],
      ['GET', /^ideas(?:\/.*)?$/, () => this.getIdeas(res)],
      ['GET', /^ffmpeg(?:\/.*)?$/, async () => {
        const { detectFfmpeg } = await import('./film.js')
        const detected = await detectFfmpeg(this.configStore.get().ffmpegPath)
        sendJson(res, 200, { ...detected, platform: process.platform, install: this.ffmpegInstall, update: this.ffmpegUpdateView(detected) })
      }],
      ['POST', /^ffmpeg\/install(?:\/.*)?$/, (q, s) => this.postFfmpegInstall(q, s)],
      ['POST', /^output\/reveal(?:\/.*)?$/, () => this.postReveal(res)],
      ['GET', /^import\/candidates(?:\/.*)?$/, (q, s, u) => this.getImportCandidates(s, u)],
      ['GET', /^import\/thumb(?:\/.*)?$/, (q, s, u) => this.getImportThumb(q, s, u)],
      ['POST', /^import$/, (q, s) => this.postImport(q, s)],
    ]
    for (const [verb, pattern, run] of routes) {
      if (method !== verb) continue
      const match = pattern.exec(route)
      if (match) return run(req, res, url, ...match.slice(1).map(decode))
    }
    throw new HttpError(404, 'not_found', `没有这个接口：${method} ${pathname}`)
  }

  decorateWork(work) { return this.store.decorate(work) }

  async getConfig(req, res) {
    const key = await this.configStore.keyState(), authed = String(req.headers['x-kamente-token'] ?? '') === this.token
    sendJson(res, 200, { config: this.configStore.get(), key: authed ? key : { ...key, hint: '' }, caps: this.capsCache, outputDir: this.configStore.outputDir(), version: version() })
  }

  async getConfigKey(req, res) {
    if (String(req.headers['x-kamente-token'] ?? '') !== this.token) throw new HttpError(401, 'unauthorized', '缺少或错误的 X-Kamente-Token')
    sendJson(res, 200, { key: await this.configStore.readKey() })
  }

  ffmpegUpdateView(detected) {
    const cache = this.ffmpegLatest, now = Date.now()
    const stale = !cache.fetchedAt || now - Date.parse(cache.fetchedAt) > FFMPEG_LATEST_TTL_MS
    if (stale && !cache.pending && now >= (cache.nextTry ?? 0)) {
      this.ffmpegLatest = { ...cache, pending: true }
      import('./ffmpeg-latest.js').then(({ fetchFfmpegLatest }) => fetchFfmpegLatest()).then((next) => {
        this.ffmpegLatest = { ...next, error: null, pending: false, nextTry: 0 }
      }).catch((error) => {
        this.ffmpegLatest = { version: cache.version, fetchedAt: cache.fetchedAt, error: String(error?.message ?? error), pending: false, nextTry: Date.now() + FFMPEG_LATEST_RETRY_MS }
      })
    }
    const latest = this.ffmpegLatest.version, newer = Boolean(detected?.found && latest && detected.version) && isNewerFfmpegVersion(latest, detected.version)
    return { latest, newer, pending: this.ffmpegLatest.pending, error: this.ffmpegLatest.error, checkedAt: this.ffmpegLatest.fetchedAt }
  }

  async postFfmpegInstall(req, res) {
    if (['downloading', 'extracting', 'installing'].includes(this.ffmpegInstall?.phase)) return sendJson(res, 200, { install: this.ffmpegInstall })
    const body = await readJson(req).catch(() => ({}))
    const { installFfmpeg } = await import('./ffmpeg-install.js')
    const progress = (patch) => { this.ffmpegInstall = { ...this.ffmpegInstall, ...patch } }
    this.ffmpegInstall = { phase: process.platform === 'darwin' ? 'installing' : 'downloading', received: 0, total: 0, message: null }
    installFfmpeg({ stateDir: this.configStore.stateDir, onProgress: progress, upgrade: body?.upgrade === true })
      .then(async (result) => {
        await this.configStore.patch({ ffmpegPath: result.path })
        this.queue?.resetFfmpeg()
        progress({ phase: 'done', received: result.bytes, message: null, path: result.path })
      })
      .catch((error) => { progress({ phase: 'error', message: String(error?.message ?? error) }) })
    sendJson(res, 200, { install: this.ffmpegInstall })
  }

  async postConfig(req, res) {
    const body = await readJson(req), patch = pickConfig(body)
    if (body.apiKey !== undefined || body.clearApiKey === true) {
      if (body.clearApiKey === true) await this.configStore.clearKey()
      else await this.configStore.setKey(body.apiKey)
    }
    if (Object.keys(patch).length) await this.configStore.patch(patch)
    if (patch.protocol !== undefined || patch.baseURL !== undefined) this.resetCaps()
    if (patch.ffmpegPath !== undefined) this.queue?.resetFfmpeg()
    const root = this.configStore.outputDir()
    if (path.resolve(root) !== path.resolve(this.store.root)) {
      this.store.root = root; this.store.file = path.join(root, 'works.json')
      await this.store.init()
    }
    sendJson(res, 200, { ok: true, config: this.configStore.get(), key: await this.configStore.keyState(), outputDir: this.configStore.outputDir(), patch: this.configStore.persistState })
  }

  async postTest(req, res) {
    const body = await readJson(req)
    const baseURL = String(body.baseURL ?? '').trim()
    let parsed
    try { parsed = new URL(baseURL) } catch { throw new HttpError(400, 'invalid_params', '接口地址不是合法的 URL', { field: 'baseURL' }) }
    const loopback = LOOPBACK_HOSTS.has(parsed.hostname)
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) throw new HttpError(400, 'invalid_params', '接口地址必须是 https（本机地址除外）', { field: 'baseURL' })
    const key = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
    if (!key && body.useSaved !== true) throw new HttpError(400, 'invalid_params', '测试已保存的 Key 要显式传 useSaved: true', { field: 'apiKey' })
    sendJson(res, 200, await this.gateway.probe({ baseURL, key: key || undefined }))
  }

  async getCaps(res) {
    const protocol = this.configStore.get().protocol, config = this.configStore.get()
    sendJson(res, 200, {
      protocol, models: tableFor(protocol), available: this.capsCache.available,
      protocols: {
        kamente: { image: modelsOf('image', 'kamente'), video: modelsOf('video', 'kamente'), baseURL: DEFAULT_CONFIG.baseURL },
        openai: { image: imageIdsOfOpenAI(), video: [], baseURL: OPENAI_BASE },
      },
      fetchedAt: this.capsCache.fetchedAt, source: this.capsCache.source,
      defaults: { imageModel: config.imageModel, videoModel: config.videoModel, defaultImageCount: config.defaultImageCount, defaultVideoCount: config.defaultVideoCount, watermark: config.watermark },
    })
  }

  async refreshCaps(res) {
    const protocol = this.configStore.get().protocol
    const ids = await this.gateway.listModels()
    if (ids) {
      const image = ids.filter((id) => capsOf(id)?.kind === 'image'), video = protocol === 'openai' ? [] : ids.filter((id) => capsOf(id)?.kind === 'video')
      if (image.length || video.length || protocol === 'openai') {
        const fallback = this.availability(protocol)
        this.capsCache = { models: tableFor(protocol), available: { image: image.length ? image : fallback.image, video: protocol === 'openai' ? [] : video.length ? video : fallback.video }, source: 'gateway', fetchedAt: nowIso() }
      }
    }
    await this.getCaps(res)
  }

  async resolveImage(ref) {
    const value = String(ref ?? '').trim()
    if (!value) return null
    if (/^data:/i.test(value) || /^https?:/i.test(value)) return value
    const work = await this.store.get(value)
    if (work) {
      const main = (work.files ?? []).find((file) => file.role === 'main')
      if (!main) throw new HttpError(400, 'invalid_params', `作品 ${value} 没有可用的图片文件`)
      if (work.kind !== 'image') throw new HttpError(400, 'invalid_params', `${labelOf(work.model)} 生成的不是图片`)
      const abs = this.store.abs(main.rel)
      return `data:${mimeOf(abs)};base64,${(await readFile(abs)).toString('base64')}`
    }
    const abs = path.isAbsolute(value) ? value : path.resolve(this.store.root, value)
    const stateRoot = path.resolve(this.stateDir)
    if (abs === stateRoot || abs.startsWith(stateRoot + path.sep)) throw new HttpError(400, 'invalid_params', `参考图不能取本地状态目录里的文件：${value}`)
    const data = await readFile(abs).catch(() => null)
    if (!data) throw new HttpError(400, 'invalid_params', `找不到参考图：${value}`)
    const sniffed = sniffImage(data)
    if (!sniffed) throw new HttpError(400, 'invalid_params', `不是支持的图片格式：${value}`)
    if (data.length > 32 * 1024 * 1024) throw new HttpError(400, 'invalid_params', `参考图太大（>32MB）：${value}`)
    return `data:${sniffed.mime};base64,${data.toString('base64')}`
  }

  async postGenerate(req, res) {
    const body = await readJson(req)
    const kind = body.kind === 'video' ? 'video' : 'image'
    const config = this.configStore.get()
    if (kind === 'video' && config.protocol === 'openai') throw new HttpError(400, 'invalid_params', 'OpenAI 协议只做图片；要出视频请把设置里的接口协议切回 原厂（豆包）', { field: 'kind' })
    const model = body.model ?? (kind === 'image' ? config.imageModel : config.videoModel)
    const prompt = String(body.prompt ?? '').trim()
    if (!prompt) throw new HttpError(400, 'invalid_params', '提示词不能为空', { field: 'prompt' })
    const refs = kind === 'image' ? (Array.isArray(body.refs) ? body.refs.filter(Boolean) : []) : []
    const normalized = normalizeParams(kind, model, {
      ...body, ...(kind === 'image' ? { format: body.format ?? 'png' } : {}), refs, ...(kind === 'video' ? { firstFrame: body.firstFrame, lastFrame: body.lastFrame } : {}),
    }, { protocol: config.protocol })
    const params = {
      width: normalized.width, height: normalized.height,
      ...(normalized.resolution ? { resolution: normalized.resolution } : {}),
      ...(normalized.ratio ? { ratio: normalized.ratio } : {}),
      count: normalized.count, watermark: normalized.watermark,
      ...(kind === 'image' ? { format: normalized.format } : { duration: normalized.duration }),
      ...(normalized.seed !== undefined && normalized.seed !== null && normalized.seed !== '' ? { seed: Number(normalized.seed) } : {}),
    }
    const job = {
      kind, workId: newId('w'), model, prompt, params, source: body.source === 'chat' ? 'chat' : 'bench',
      ...(kind === 'image' ? { refs: (await Promise.all(refs.map((ref) => this.resolveImage(ref)))).filter(Boolean) }
        : { firstFrame: body.firstFrame ? await this.resolveImage(body.firstFrame) : null, lastFrame: body.lastFrame ? await this.resolveImage(body.lastFrame) : null }),
    }
    sendJson(res, 200, { ok: true, task: this.queue.view(this.queue.submit(job)) })
  }

  async postFilm(req, res) {
    const body = await readJson(req)
    const music = body.audio?.music ? String(body.audio.music).trim() : ''
    if (music && /^(?:https?|ftp|ftps|file|concat|subfile|pipe|tcp|udp|data|crypto|tls|sftp):/i.test(music)) throw new HttpError(400, 'invalid_params', '背景音乐只能是本地文件路径', { field: 'audio.music' })
    const clips = Array.isArray(body.clips) ? body.clips.filter((clip) => clip?.workId) : []
    if (clips.length < 1) throw new HttpError(400, 'invalid_params', '至少要选一段才能合成', { field: 'clips' })
    if (clips.length > 10) throw new HttpError(400, 'invalid_params', '最多 10 段', { field: 'clips' })
    for (const clip of clips) {
      const work = await this.store.get(clip.workId)
      if (!work) throw new HttpError(400, 'invalid_params', `片段不存在：${clip.workId}`, { field: 'clips' })
      if (work.kind !== 'video' && work.kind !== 'film') throw new HttpError(400, 'invalid_params', '只有视频能进编排', { field: 'clips' })
      const start = clip.in === undefined || clip.in === null ? null : Number(clip.in)
      const end = clip.out === undefined || clip.out === null ? null : Number(clip.out)
      if ((start !== null && !Number.isFinite(start)) || (end !== null && !Number.isFinite(end))) throw new HttpError(400, 'invalid_params', '裁剪时间必须是秒数', { field: 'clips' })
      if (start !== null && start < 0) throw new HttpError(400, 'invalid_params', '裁剪起点不能是负数', { field: 'clips' })
      if (start !== null && end !== null && end <= start) throw new HttpError(400, 'invalid_params', '裁剪终点必须大于起点', { field: 'clips' })
    }
    const job = {
      kind: 'film', workId: newId('w'), title: String(body.title ?? '').trim(),
      clips: clips.map((clip) => ({ workId: clip.workId, in: clip.in, out: clip.out })),
      transition: body.transition === 'fade' ? 'fade' : 'cut',
      transitionSec: [0.3, 0.5, 1].includes(Number(body.transitionSec)) ? Number(body.transitionSec) : 0.5,
      subtitle: {
        enabled: body.subtitle?.enabled === true, fontSize: ['small', 'medium', 'large'].includes(body.subtitle?.fontSize) ? body.subtitle.fontSize : 'medium',
        texts: Array.isArray(body.subtitle?.texts) ? body.subtitle.texts : [],
      },
      audio: { music: music || null, keepOriginal: body.audio?.keepOriginal !== false },
      size: /^(\d+)x(\d+)$/.test(String(body.size ?? '')) ? body.size : 'source',
    }
    sendJson(res, 200, { ok: true, task: this.queue.view(this.queue.submit(job)) })
  }

  getTasks(res, url) { sendJson(res, 200, { items: this.queue.list({ since: url.searchParams.get('since') }) }) }
  getTask(res, id) {
    const task = this.queue.get(id); if (!task) throw new HttpError(404, 'not_found', '任务不存在'); sendJson(res, 200, { task })
  }
  async deleteTask(res, id) {
    const task = await this.queue.cancel(id); if (!task) throw new HttpError(404, 'not_found', '任务不存在'); sendJson(res, 200, { ok: true, task })
  }
  async getWorks(res, url) {
    const result = await this.store.list({ kind: url.searchParams.get('kind'), q: url.searchParams.get('q'), cursor: url.searchParams.get('cursor'), limit: url.searchParams.get('limit') })
    sendJson(res, 200, { items: result.items.map((work) => this.decorateWork(work)), nextCursor: result.nextCursor, total: result.total, folders: this.store.folders() })
  }
  async getWork(res, id) {
    const work = await this.store.get(id); if (!work) throw new HttpError(404, 'not_found', '作品不存在'); sendJson(res, 200, { work: this.decorateWork(work) })
  }
  async deleteWork(res, url, id) {
    const requested = url.searchParams.get('mode'), mode = ['record', 'files', 'both'].includes(requested) ? requested : 'record'
    const work = await this.store.get(id); if (!work) throw new HttpError(404, 'not_found', '作品不存在'); const removed = await this.store.remove(id, mode)
    sendJson(res, 200, { ok: true, mode, work: removed ? this.decorateWork(removed) : null })
  }
  async deleteWorks(req, res) {
    const body = await readJson(req)
    const mode = ['record', 'files', 'both'].includes(body.mode) ? body.mode : 'both'
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string' && id) : []
    if (!ids.length) throw new HttpError(400, 'invalid_params', 'ids 不能为空')
    if (ids.length > 200) throw new HttpError(400, 'invalid_params', '一次最多彻底删除 200 个作品')
    sendJson(res, 200, { ok: true, mode, ...(await this.store.removeMany(ids, mode)) })
  }
  async postFavorite(req, res, id) {
    const body = await readJson(req)
    const work = await this.store.favorite(id, { favorite: body.favorite, folder: body.folder })
    if (!work) throw new HttpError(404, 'not_found', '作品不存在'); sendJson(res, 200, { ok: true, work: this.decorateWork(work) })
  }
  async getFavorites(res, url) {
    const items = await this.store.favorites({ kind: url.searchParams.get('kind'), folder: url.searchParams.get('folder') })
    sendJson(res, 200, { items: items.map((work) => this.decorateWork(work)), folders: this.store.folders() })
  }
  async postFolder(req, res) {
    const body = await readJson(req)
    sendJson(res, 200, { ok: true, folders: await this.store.addFolder(body.name) })
  }
  async deleteFolder(res, name) { sendJson(res, 200, { ok: true, folders: await this.store.removeFolder(name) }) }
  getIdeas(res) { sendJson(res, 200, { items: this.ideas }) }

  async postReveal(res) {
    const dir = this.configStore.outputDir(); await ensureDir(dir)
    const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    try {
      spawn(command, [dir], { detached: true, stdio: 'ignore', windowsHide: false }).unref(); sendJson(res, 200, { ok: true, outputDir: dir })
    } catch (error) { throw new HttpError(500, 'internal', `打不开输出目录：${String(error?.message ?? error)}`) }
  }

  /** Delete the works directory after explicit panel confirmation. */
  async postDeleteOutput(res) {
    const dir = path.resolve(this.configStore.outputDir())
    if (!dir || dir === path.parse(dir).root) throw new HttpError(400, 'bad_path', `拒绝删除这个路径：${dir || '(空)'}`)
    await rm(dir, { recursive: true, force: true }); await this.store.init().catch(() => {})
    sendJson(res, 200, { ok: true, outputDir: dir })
  }

  async getImportCandidates(res, url) {
    const scan = await scanAttachments({
      root: this.importRoot, hours: Number(url.searchParams.get('hours')) || 6, limit: Number(url.searchParams.get('limit')) || 60,
    })
    const known = new Set(this.store.data.items.map((item) => item.importRef).filter((value) => typeof value === 'string'))
    const items = scan.items.map((item) => ({ ...item, imported: known.has(item.sha), url: `/api/import/thumb?sha=${item.sha}&t=${encodeURIComponent(this.token)}` }))
    sendJson(res, 200, { root: scan.root, since: scan.since, hours: scan.hours, items })
  }

  async postImport(req, res) {
    const body = await readJson(req)
    const wanted = Array.isArray(body.shas) ? body.shas : []
    const shas = [...new Set(wanted.map((value) => String(value).toLowerCase()))].filter((value) => /^[a-f0-9]{64}$/.test(value)).slice(0, 50)
    if (!shas.length) throw new HttpError(400, 'invalid_params', '没有选中要导入的图片')
    const imported = [], skipped = []
    for (const sha of shas) {
      if (this.store.data.items.find((item) => item.importRef === sha)) { skipped.push({ sha, reason: 'already' }); continue }
      const stored = await readAttachment(this.importRoot, sha)
      if (!stored) { skipped.push({ sha, reason: 'missing' }); continue }
      const sniff = sniffImage(stored.buf)
      if (!sniff) { skipped.push({ sha, reason: 'not-image' }); continue }
      const id = newId('w', stored.mtime), rel = `${dayStamp(stored.mtime)}/${id}/img-1.${sniff.ext}`, abs = this.store.abs(rel)
      await ensureDir(path.dirname(abs)); await writeFile(abs, stored.buf)
      const work = await this.store.add({
        id, kind: 'image', status: 'succeeded', source: 'import', prompt: '', model: null,
        params: { width: sniff.width, height: sniff.height, count: 1, format: sniff.ext }, files: [{ rel, bytes: stored.buf.length, mime: sniff.mime, role: 'main' }],
        createdAt: stored.mtime.toISOString(), importRef: sha,
      })
      imported.push(this.decorateWork(work))
    }
    sendJson(res, 200, { ok: true, imported, skipped, total: this.store.data.items.length })
  }

  async getImportThumb(req, res, url) {
    const given = String(url.searchParams.get('t') ?? req.headers['x-kamente-token'] ?? '')
    if (given !== this.token) throw new HttpError(403, 'forbidden', '缺少文件访问令牌')
    const stored = await readAttachment(this.importRoot, url.searchParams.get('sha'))
    if (!stored) throw new HttpError(404, 'not_found', '附件不存在或已被清理')
    res.writeHead(200, { 'content-type': sniffImage(stored.buf)?.mime ?? 'application/octet-stream', 'cache-control': 'private, max-age=600', 'content-length': stored.buf.length })
    res.end(stored.buf)
  }
}

export { HttpError, sendJson, readJson, version }
