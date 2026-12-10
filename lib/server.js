import http from 'node:http'
import path from 'node:path'
import { createReadStream } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ConfigStore, DEFAULT_CONFIG, OPENAI_BASE, envThenFileKeyAdapter, normalizeConfig, pickConfig } from './config.js'
import { Gateway } from './gateway.js'
import { Queue } from './queue.js'
import { WorksStore } from './store.js'
import { MODEL_CAPS, asOpenAICaps, assertParams, capsOf, labelOf, modelsOf, tableFor, withDefaultSize } from './caps.js'
import { readAttachment, resolveImportRoot, scanAttachments, sniffImage } from './importer.js'
import { dayStamp, defaultStateDir, ensureDir, mimeOf, newId, nowIso, readJsonFile, shortToken, writeJsonAtomic } from './util.js'
import { pluginVersion } from './version.js'

// Read from package.json — a second hand-written copy would drift from the
// release the update check compares against.
// Read per response, not once per module: an in-place upgrade keeps this
// module's instance, so a cached string outlived the upgrade it describes.
const version = () => pluginVersion()
const MAX_BODY = 4 * 1024 * 1024
/** This plugin's `lib/` directory: the service reads its own bundled data from here. */
const LIB_DIR = path.dirname(fileURLToPath(import.meta.url))

class HttpError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message)
    this.status = status
    this.code = code
    this.extra = extra
  }
}

const TOKEN_RE = /^[A-Za-z0-9_-]{16,128}$/

/** Image models an OpenAI-shaped endpoint may serve, native OpenAI ones first.
 *  Each entry carries the full caps (openai view), so the panel can fit the
 *  default size/count to the model a protocol switch lands on. */
function imageIdsOfOpenAI() {
  return Object.entries(MODEL_CAPS)
    .filter(([, caps]) => caps.kind === 'image')
    .sort(([, a], [, b]) => Number(b.protocol === 'openai') - Number(a.protocol === 'openai'))
    .map(([id, caps]) => ({ id, ...asOpenAICaps(caps) }))
}

/**
 * The write token belongs to the state directory, not to the process.
 *
 * It used to be generated per instance, so every restart (a settings save
 * re-instantiates the plugin, the window reloads, the CLI starts a second copy)
 * invalidated the token a panel request was carrying — the panel then saw
 * `401 缺少或错误的 X-Kamente-Token` for no visible reason. Keeping it in
 * `$KAMENTE_HOME/token` makes a restart invisible to everyone holding the old
 * value, and costs nothing: the file is readable only by this user account.
 */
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
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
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
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'invalid_params', '请求体不是合法 JSON')
  }
}

function isLocalHost(hostHeader) {
  const host = String(hostHeader ?? '').toLowerCase()
  if (!host) return true
  return host.startsWith('127.0.0.1:') || host.startsWith('localhost:') || host === '127.0.0.1' || host === 'localhost' || host.endsWith('.localhost')
}

/**
 * The service signs file URLs as `/api/file?...`; inside DSH the panel talks to
 * the plugin's proxy prefix, so those URLs must point there instead. Only JSON
 * bodies from our own service pass through here; binary media never does.
 */
export function rewriteFileUrls(text, prefix) {
  return String(text)
    .replaceAll('"/api/file?', `"${prefix}/file?`)
    // Import previews are read from the DSH attachment store, not the output
    // directory, so they get their own route and the same rewrite.
    .replaceAll('"/api/import/thumb?', `"${prefix}/import/thumb?`)
}

function rangeHeaders(req, size) {
  const header = String(req.headers.range ?? '')
  const match = /bytes=(\d*)-(\d*)/.exec(header)
  if (!match) return null
  let start = match[1] ? Number(match[1]) : 0
  let end = match[2] ? Number(match[2]) : size - 1
  if (Number.isNaN(start) || Number.isNaN(end)) return null
  if (start >= size) return { start: 0, end: 0, invalid: true }
  end = Math.min(end, size - 1)
  return { start, end }
}

async function streamFile(req, res, file, { download = false } = {}) {
  let info
  try {
    info = await stat(file)
  } catch {
    throw new HttpError(404, 'not_found', '文件不存在或已被删除')
  }
  const mime = mimeOf(file)
  const base = {
    'content-type': mime,
    'cache-control': 'no-store',
    'accept-ranges': 'bytes',
    'content-disposition': `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`,
  }
  const range = rangeHeaders(req, info.size)
  if (range) {
    if (range.invalid) {
      res.writeHead(416, { 'content-range': `bytes */${info.size}` })
      res.end()
      return
    }
    res.writeHead(206, {
      ...base,
      'content-range': `bytes ${range.start}-${range.end}/${info.size}`,
      'content-length': range.end - range.start + 1,
    })
    createReadStream(file, { start: range.start, end: range.end }).pipe(res)
    return
  }
  res.writeHead(200, { ...base, 'content-length': info.size })
  createReadStream(file).pipe(res)
}

export class Service {
  /**
   * @param {object} options
   * @param {string} [options.stateDir]
   * @param {object} [options.config]        seed config (DSH patch layer)
   * @param {(next: object) => Promise<void>} [options.persist]
   * @param {object} [options.keys]          credential adapter
   * @param {string} [options.importRoot]    DSH attachment store for 从对话导入
   */
  constructor({ stateDir, config, persist, keys, importRoot }) {
    this.stateDir = stateDir ?? defaultStateDir()
    this.importRoot = importRoot || resolveImportRoot()
    this.configStore = new ConfigStore({
      stateDir: this.stateDir,
      persist,
      keys: keys ?? envThenFileKeyAdapter('KAMENTE_API_KEY', path.join(this.stateDir, 'api-key')),
      config: normalizeConfig(config),
    })
    this.startedAt = nowIso()
    // Assigned in init() from the state directory, so a restart keeps the token.
    this.token = ''
    this.server = null
    this.port = 0
    this.store = null
    this.queue = null
    this.gateway = null
    this.capsCache = { models: MODEL_CAPS, available: { image: [], video: [] }, source: 'baseline', fetchedAt: null }
    this.ideas = []
    // 一键安装的进度：面板轮询 `GET /api/ffmpeg` 读它（phase/received/total）。
    this.ffmpegInstall = { phase: 'idle', received: 0, total: 0, message: null }
  }

  async init() {
    await ensureDir(this.stateDir)
    // Stable across restarts: see ensureToken(). The constructor's random token
    // only covers a Service that is used before init().
    this.token = await ensureToken(this.stateDir)
    await this.configStore.load()
    this.store = new WorksStore({ root: this.configStore.outputDir(), token: this.token })
    await this.store.init()
    this.gateway = new Gateway({
      config: () => this.configStore.get(),
      key: () => this.configStore.readKey(),
    })
    this.queue = new Queue({
      store: this.store,
      gateway: this.gateway,
      config: () => this.configStore.get(),
    })
    this.ideas = (await readJsonFile(path.join(LIB_DIR, 'ideas.json'), [])) ?? []
    // Only the active protocol's models are offered — a doubao id under the
    // OpenAI dialect would look selectable and then fail on the first request.
    const protocol = this.configStore.get().protocol
    this.capsCache = { models: tableFor(protocol), available: this.availability(protocol), source: 'baseline', fetchedAt: null }
    return this
  }

  /** Image/video ids a protocol can generate — video is empty under OpenAI. */
  availability(protocol) {
    return {
      image: modelsOf('image', protocol).map((model) => model.id),
      video: modelsOf('video', protocol).map((model) => model.id),
    }
  }

  /** Re-derive the model surface after a settings change touches `protocol`. */
  resetCaps() {
    const protocol = this.configStore.get().protocol
    this.capsCache = { models: tableFor(protocol), available: this.availability(protocol), source: 'baseline', fetchedAt: null }
  }

  /** Start listening; `port: 0` asks the OS for a free port (tests, second host). */
  async start({ port } = {}) {
    await this.init()
    const desired = port ?? this.configStore.get().port ?? 47321
    this.server = http.createServer((req, res) => {
      this.handle(req, res).catch((error) => {
        // Parameter errors come from lib/caps.js; every other failure keeps its
        // own status when it has one and becomes a 500 only as a last resort.
        const isParams = error?.name === 'ParamsError' || error?.code === 'invalid_params'
        const status = error instanceof HttpError ? error.status : isParams ? 400 : (error?.status ?? 500)
        const code = error instanceof HttpError ? error.code : isParams ? 'invalid_params' : (error?.code ?? 'internal')
        const message = String(error?.message ?? error)
        const extra = {
          ...(error?.field ? { field: error.field } : {}),
          ...(error?.allowed !== undefined && error?.allowed !== null ? { allowed: error.allowed } : {}),
          ...(error?.extra ?? {}),
        }
        if (!res.headersSent) sendJson(res, status, { ok: false, code, message, ...extra })
        else res.end()
      })
    })
    this.server.headersTimeout = 60000
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(desired, '127.0.0.1', resolve)
    })
    this.port = this.server.address().port
    this.store.setToken(this.token)
    await writeJsonAtomic(path.join(this.stateDir, 'instance.json'), {
      port: this.port,
      pid: process.pid,
      token: this.token,
      version: version(),
      startedAt: this.startedAt,
    })
    return this
  }

  async stop() {
    this.queue?.close()
    await new Promise((resolve) => {
      if (!this.server) return resolve()
      this.server.close(() => resolve())
      setTimeout(resolve, 1500)
    })
  }

  get origin() {
    return `http://127.0.0.1:${this.port}`
  }

  openUrl(workId) {
    const base = `${this.origin}/?tab=work`
    return workId ? `${base}&work=${encodeURIComponent(workId)}` : base
  }

  // ------------------------------------------------------------------ routing

  async handle(req, res) {
    const url = new URL(req.url ?? '/', 'http://kamente.internal')
    if (!isLocalHost(req.headers.host)) {
      throw new HttpError(403, 'forbidden', '只接受本机请求')
    }
    const pathname = url.pathname
    const method = req.method ?? 'GET'

    if (pathname === '/health') {
      sendJson(res, 200, {
        ok: true,
        version: version(),
        pid: process.pid,
        port: this.port,
        startedAt: this.startedAt,
        outputDir: this.configStore.outputDir(),
      })
      return
    }

    // The service is an API, not a site: `/` answers with a probe document so a
    // curious browser sees something true, and every other non-API path is 404.
    if (!pathname.startsWith('/api/')) {
      if (pathname === '/') {
        if (method !== 'GET' && method !== 'HEAD') throw new HttpError(405, 'forbidden', '方法不允许')
        sendJson(res, 200, {
          ok: true,
          name: 'Kmedia 本地服务',
          version: version(),
          outputDir: this.configStore.outputDir(),
          hint: '这个端口只提供 API；界面在 DeepSeek Harness 的「Kmedia」里。',
        })
        return
      }
      throw new HttpError(404, 'not_found', '没有这个接口')
    }

    const write = method !== 'GET' && method !== 'HEAD'
    if (write) {
      const token = String(req.headers['x-kamente-token'] ?? '')
      if (token !== this.token) throw new HttpError(401, 'unauthorized', '缺少或错误的 X-Kamente-Token')
    }

    const segments = pathname.slice('/api/'.length).split('/').filter(Boolean)
    const [head, ...rest] = segments

    if (head === 'file' && method === 'GET') {
      const given = String(url.searchParams.get('t') ?? '')
      if (given !== this.token) throw new HttpError(403, 'forbidden', '缺少文件访问令牌')
      const rel = String(url.searchParams.get('path') ?? '')
      const root = path.resolve(this.store.root)
      const target = path.resolve(root, rel)
      if (!target.startsWith(root) || rel.includes('..')) throw new HttpError(403, 'forbidden', '只允许读取输出目录内的文件')
      await streamFile(req, res, target, { download: url.searchParams.get('download') === '1' })
      return
    }

    switch (head) {
      case 'config':
        if (method === 'GET' && rest[0] === 'key') return this.getConfigKey(req, res)
        if (method === 'GET') return this.getConfig(res)
        if (method === 'POST') return this.postConfig(req, res)
        break
      case 'test':
        if (method === 'POST') return this.postTest(req, res)
        break
      case 'caps':
        if (method === 'GET') return this.getCaps(res)
        if (method === 'POST' && rest[0] === 'refresh') return this.refreshCaps(res)
        break
      case 'generate':
        if (method === 'POST') return this.postGenerate(req, res)
        break
      case 'films':
        if (method === 'POST') return this.postFilm(req, res)
        break
      case 'tasks':
        if (method === 'GET' && !rest.length) return this.getTasks(res, url)
        if (method === 'GET' && rest[0]) return this.getTask(res, decodeURIComponent(rest[0]))
        if (method === 'DELETE' && rest[0]) return this.deleteTask(res, decodeURIComponent(rest[0]))
        break
      case 'works':
        if (method === 'GET' && !rest.length) return this.getWorks(res, url)
        if (method === 'GET' && rest[0]) return this.getWork(res, decodeURIComponent(rest[0]))
        if (method === 'DELETE' && rest[0]) return this.deleteWork(res, url, decodeURIComponent(rest[0]))
        if (method === 'POST' && rest[0] === 'delete') return this.deleteWorks(req, res)
        if (method === 'POST' && rest[1] === 'favorite') return this.postFavorite(req, res, decodeURIComponent(rest[0]))
        break
      case 'favorites':
        if (method === 'GET') return this.getFavorites(res, url)
        if (method === 'POST' && rest[0] === 'folders') return this.postFolder(req, res)
        if (method === 'DELETE' && rest[0] === 'folders' && rest[1]) return this.deleteFolder(res, decodeURIComponent(rest.slice(1).join('/')))
        break
      case 'ideas':
        if (method === 'GET') return this.getIdeas(res)
        break
      case 'ffmpeg':
        if (method === 'GET') {
          const { detectFfmpeg } = await import('./film.js')
          const detected = await detectFfmpeg(this.configStore.get().ffmpegPath)
          sendJson(res, 200, { ...detected, install: this.ffmpegInstall })
          return
        }
        if (method === 'POST' && rest[0] === 'install') return this.postFfmpegInstall(res)
        break
      case 'output':
        if (method === 'POST' && rest[0] === 'reveal') return this.postReveal(res)
        break
      case 'import':
        // 从对话导入: files the chat generated live in DSH's attachment store,
        // not in the output directory, so they need their own scan + copy path.
        if (method === 'GET' && rest[0] === 'candidates') return this.getImportCandidates(res, url)
        if (method === 'GET' && rest[0] === 'thumb') return this.getImportThumb(req, res, url)
        if (method === 'POST' && !rest.length) return this.postImport(req, res)
        break
      default:
        break
    }
    throw new HttpError(404, 'not_found', `没有这个接口：${method} ${pathname}`)
  }

  // ------------------------------------------------------------------ handlers

  decorateWork(work) {
    if (!work) return work
    const decorated = this.store.decorate(work)
    return { ...decorated, openUrl: this.openUrl(work.id) }
  }

  async getConfig(res) {
    const config = this.configStore.get()
    sendJson(res, 200, {
      config,
      key: await this.configStore.keyState(),
      caps: this.capsCache,
      outputDir: this.configStore.outputDir(),
      version: version(),
    })
  }

  /**
   * 明文 key，只给点开眼睛那一下用。
   *
   * GET normally skips the token check, so this handler asserts it itself — the
   * same way `/api/file` does. The mask in `keyState().hint` rides along with
   * every config GET; the plaintext never does.
   */
  async getConfigKey(req, res) {
    const token = String(req.headers['x-kamente-token'] ?? '')
    if (token !== this.token) throw new HttpError(401, 'unauthorized', '缺少或错误的 X-Kamente-Token')
    sendJson(res, 200, { key: await this.configStore.readKey() })
  }

  /**
   * 一键安装 ffmpeg：立刻回一句话，真正的下载在后台跑。
   *
   * A 90 MB download cannot sit in a request: the panel would see a hung button
   * and no progress. So this starts the job and answers with the current phase;
   * `GET /api/ffmpeg` carries the progress, and the config is patched with the
   * discovered path when the job finishes.
   */
  async postFfmpegInstall(res) {
    const running = this.ffmpegInstall?.phase === 'downloading' || this.ffmpegInstall?.phase === 'extracting'
    if (running) {
      sendJson(res, 200, { install: this.ffmpegInstall })
      return
    }
    const { installFfmpeg } = await import('./ffmpeg-install.js')
    const progress = (patch) => {
      this.ffmpegInstall = { ...this.ffmpegInstall, ...patch }
    }
    this.ffmpegInstall = { phase: 'downloading', received: 0, total: 0, message: null }
    installFfmpeg({
      stateDir: this.configStore.stateDir,
      onProgress: (next) => progress(next),
    })
      .then(async (result) => {
        await this.configStore.patch({ ffmpegPath: result.path })
        progress({ phase: 'done', received: result.bytes, message: null, path: result.path })
      })
      .catch((error) => {
        progress({ phase: 'error', message: String(error?.message ?? error) })
      })
    sendJson(res, 200, { install: this.ffmpegInstall })
  }

  async postConfig(req, res) {
    const body = await readJson(req)
    const patch = pickConfig(body)
    if (body.apiKey !== undefined || body.clearApiKey === true) {
      if (body.clearApiKey === true) await this.configStore.clearKey()
      else await this.configStore.setKey(body.apiKey)
    }
    if (Object.keys(patch).length) await this.configStore.patch(patch)
    // A different protocol *or* a different endpoint invalidates what the last
    // 拉取模型 said: those ids belonged to the old channel.
    if (patch.protocol !== undefined || patch.baseURL !== undefined) this.resetCaps()
    // The output directory may have moved; the index lives with it.
    const root = this.configStore.outputDir()
    if (path.resolve(root) !== path.resolve(this.store.root)) {
      this.store.root = root
      this.store.file = path.join(root, 'works.json')
      await this.store.init()
    }
    sendJson(res, 200, {
      ok: true,
      config: this.configStore.get(),
      key: await this.configStore.keyState(),
      // `ok: false` means the local copy is current but the host mirror is not —
      // the panel says so instead of pretending the write fully landed.
      patch: this.configStore.persistState,
    })
  }

  async postTest(req, res) {
    const body = await readJson(req)
    const result = await this.gateway.probe({ baseURL: body.baseURL, key: body.apiKey })
    sendJson(res, 200, result)
  }

  async getCaps(res) {
    const protocol = this.configStore.get().protocol
    sendJson(res, 200, {
      // Which dialect these caps describe; 设置 compares it with the pill it is
      // editing before narrowing the model list by `available`.
      protocol,
      models: tableFor(protocol),
      available: this.capsCache.available,
      // What each protocol would offer, so 设置 can switch models + endpoint
      // without asking the service again. Entries carry the full caps table of
      // that protocol's view (sizes, count limits, defaults), letting the panel
      // auto-match the default parameters together with the model.
      protocols: {
        kamente: {
          image: modelsOf('image', 'kamente'),
          video: modelsOf('video', 'kamente'),
          baseURL: DEFAULT_CONFIG.baseURL,
        },
        openai: {
          // Native OpenAI models first: flipping the radio should land on
          // gpt-image-1, not on a Seedream id a plain api.openai.com lacks.
          image: imageIdsOfOpenAI(),
          video: [],
          baseURL: OPENAI_BASE,
        },
      },
      fetchedAt: this.capsCache.fetchedAt,
      source: this.capsCache.source,
      defaults: {
        imageModel: this.configStore.get().imageModel,
        videoModel: this.configStore.get().videoModel,
        defaultImageCount: this.configStore.get().defaultImageCount,
        defaultVideoCount: this.configStore.get().defaultVideoCount,
        watermark: this.configStore.get().watermark,
      },
    })
  }

  async refreshCaps(res) {
    const protocol = this.configStore.get().protocol
    const ids = await this.gateway.listModels()
    if (ids) {
      const known = (id) => {
        const caps = capsOf(id)
        return caps ? caps.kind : null
      }
      const image = ids.filter((id) => known(id) === 'image')
      // A relay's /models also lists chat and video ids; video stays unavailable
      // under this protocol no matter what it advertises.
      const video = protocol === 'openai' ? [] : ids.filter((id) => known(id) === 'video')
      if (image.length || video.length || protocol === 'openai') {
        const fallback = this.availability(protocol)
        this.capsCache = {
          models: tableFor(protocol),
          available: {
            image: image.length ? image : fallback.image,
            video: protocol === 'openai' ? [] : video.length ? video : fallback.video,
          },
          source: 'gateway',
          fetchedAt: nowIso(),
        }
      }
    }
    await this.getCaps(res)
  }

  /**
   * Resolve a reference (workId | path | data URL | http URL) into something the
   * gateway accepts. Local files travel as data URLs so nothing needs to be
   * publicly reachable.
   */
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
      const data = await readFile(abs)
      return `data:${mimeOf(abs)};base64,${data.toString('base64')}`
    }
    const abs = path.isAbsolute(value) ? value : path.resolve(this.store.root, value)
    try {
      const data = await readFile(abs)
      return `data:${mimeOf(abs)};base64,${data.toString('base64')}`
    } catch {
      throw new HttpError(400, 'invalid_params', `找不到参考图：${value}`)
    }
  }

  async postGenerate(req, res) {
    const body = await readJson(req)
    const kind = body.kind === 'video' ? 'video' : 'image'
    const config = this.configStore.get()
    // OpenAI Images has no video sibling in this plugin; say so instead of
    // failing on an empty model id.
    if (kind === 'video' && config.protocol === 'openai') {
      throw new HttpError(400, 'invalid_params', 'OpenAI 协议只做图片；要出视频请把设置里的接口协议切回 原厂（豆包）', {
        field: 'kind',
      })
    }
    const model = body.model ?? (kind === 'image' ? config.imageModel : config.videoModel)
    const prompt = String(body.prompt ?? '').trim()
    if (!prompt) throw new HttpError(400, 'invalid_params', '提示词不能为空', { field: 'prompt' })

    // 不传尺寸就按设置里的「默认分辨率」来；那个值存的时候是夹在配置的模型上的，
    // 而请求可能点名另一个模型，所以这里再按实际模型夹一次。
    const sized = withDefaultSize(model, { width: body.width, height: body.height }, config)
    const params = {
      width: Number(sized.width),
      height: Number(sized.height),
      count: body.count ?? (kind === 'image' ? config.defaultImageCount : config.defaultVideoCount),
      watermark: body.watermark ?? config.watermark,
      ...(kind === 'image' ? { format: body.format ?? 'png' } : { duration: body.duration }),
      ...(body.seed !== undefined && body.seed !== null && body.seed !== '' ? { seed: Number(body.seed) } : {}),
    }
    const refs = kind === 'image' ? (Array.isArray(body.refs) ? body.refs.filter(Boolean) : []) : []
    assertParams(
      kind,
      model,
      { ...params, refs, ...(kind === 'video' ? { firstFrame: body.firstFrame, lastFrame: body.lastFrame } : {}) },
      { protocol: config.protocol },
    )

    const workId = newId('w')
    const job = {
      kind,
      workId,
      model,
      prompt,
      params,
      source: body.source === 'chat' ? 'chat' : 'bench',
      ...(kind === 'image'
        ? { refs: (await Promise.all(refs.map((ref) => this.resolveImage(ref)))).filter(Boolean) }
        : {
            firstFrame: body.firstFrame ? await this.resolveImage(body.firstFrame) : null,
            lastFrame: body.lastFrame ? await this.resolveImage(body.lastFrame) : null,
          }),
    }
    const task = this.queue.submit(job)
    sendJson(res, 200, { ok: true, task: this.queue.view(task) })
  }

  async postFilm(req, res) {
    const body = await readJson(req)
    const clips = Array.isArray(body.clips) ? body.clips.filter((clip) => clip?.workId) : []
    if (clips.length < 2) throw new HttpError(400, 'invalid_params', '至少要选两段才能合成', { field: 'clips' })
    if (clips.length > 10) throw new HttpError(400, 'invalid_params', '最多 10 段', { field: 'clips' })
    for (const clip of clips) {
      const work = await this.store.get(clip.workId)
      if (!work) throw new HttpError(400, 'invalid_params', `片段不存在：${clip.workId}`, { field: 'clips' })
      if (work.kind !== 'video' && work.kind !== 'film') {
        throw new HttpError(400, 'invalid_params', '只有视频能进编排', { field: 'clips' })
      }
      // Trim is optional; when present it must be a sane window, or ffmpeg would
      // run for a minute only to fail on an empty stream.
      const start = clip.in === undefined || clip.in === null ? null : Number(clip.in)
      const end = clip.out === undefined || clip.out === null ? null : Number(clip.out)
      if ((start !== null && !Number.isFinite(start)) || (end !== null && !Number.isFinite(end))) {
        throw new HttpError(400, 'invalid_params', '裁剪时间必须是秒数', { field: 'clips' })
      }
      if (start !== null && start < 0) throw new HttpError(400, 'invalid_params', '裁剪起点不能是负数', { field: 'clips' })
      if (start !== null && end !== null && end <= start) {
        throw new HttpError(400, 'invalid_params', '裁剪终点必须大于起点', { field: 'clips' })
      }
    }
    const workId = newId('w')
    const job = {
      kind: 'film',
      workId,
      title: String(body.title ?? '').trim(),
      clips: clips.map((clip) => ({ workId: clip.workId, in: clip.in, out: clip.out })),
      transition: body.transition === 'fade' ? 'fade' : 'cut',
      transitionSec: [0.3, 0.5, 1].includes(Number(body.transitionSec)) ? Number(body.transitionSec) : 0.5,
      subtitle: {
        enabled: body.subtitle?.enabled === true,
        fontSize: ['small', 'medium', 'large'].includes(body.subtitle?.fontSize) ? body.subtitle.fontSize : 'medium',
        texts: Array.isArray(body.subtitle?.texts) ? body.subtitle.texts : [],
      },
      audio: {
        music: body.audio?.music ? String(body.audio.music) : null,
        keepOriginal: body.audio?.keepOriginal !== false,
      },
      size: /^(\d+)x(\d+)$/.test(String(body.size ?? '')) ? body.size : 'source',
    }
    const task = this.queue.submit(job)
    sendJson(res, 200, { ok: true, task: this.queue.view(task) })
  }

  getTasks(res, url) {
    sendJson(res, 200, { items: this.queue.list({ since: url.searchParams.get('since') }) })
  }

  getTask(res, id) {
    const task = this.queue.get(id)
    if (!task) throw new HttpError(404, 'not_found', '任务不存在')
    sendJson(res, 200, { task })
  }

  async deleteTask(res, id) {
    const task = await this.queue.cancel(id)
    if (!task) throw new HttpError(404, 'not_found', '任务不存在')
    sendJson(res, 200, { ok: true, task })
  }

  async getWorks(res, url) {
    const result = await this.store.list({
      kind: url.searchParams.get('kind'),
      q: url.searchParams.get('q'),
      cursor: url.searchParams.get('cursor'),
      limit: url.searchParams.get('limit'),
    })
    sendJson(res, 200, {
      items: result.items.map((work) => this.decorateWork(work)),
      nextCursor: result.nextCursor,
      total: result.total,
      folders: this.store.folders(),
    })
  }

  async getWork(res, id) {
    const work = await this.store.get(id)
    if (!work) throw new HttpError(404, 'not_found', '作品不存在')
    sendJson(res, 200, { work: this.decorateWork(work) })
  }

  async deleteWork(res, url, id) {
    const mode = ['record', 'files', 'both'].includes(url.searchParams.get('mode')) ? url.searchParams.get('mode') : 'record'
    const work = await this.store.get(id)
    if (!work) throw new HttpError(404, 'not_found', '作品不存在')
    const removed = await this.store.remove(id, mode)
    sendJson(res, 200, { ok: true, mode, work: removed ? this.decorateWork(removed) : null })
  }

  /**
   * 批量删除：面板多选之后一次发过来，不逐个跑那一百次请求。
   *
   * 单条 DELETE 保留原样（它有自己的语义：默认只摘记录），这里默认 `both` —
   * 界面上的"彻底删除"就是文件加记录一起没。
   */
  async deleteWorks(req, res) {
    const body = await readJson(req)
    const mode = ['record', 'files', 'both'].includes(body.mode) ? body.mode : 'both'
    const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === 'string' && id) : []
    if (ids.length === 0) throw new HttpError(400, 'bad_request', 'ids 不能为空')
    if (ids.length > 200) throw new HttpError(400, 'bad_request', '一次最多彻底删除 200 个作品')
    const result = await this.store.removeMany(ids, mode)
    sendJson(res, 200, { ok: true, mode, ...result })
  }

  async postFavorite(req, res, id) {
    const body = await readJson(req)
    const work = await this.store.favorite(id, { favorite: body.favorite, folder: body.folder })
    if (!work) throw new HttpError(404, 'not_found', '作品不存在')
    sendJson(res, 200, { ok: true, work: this.decorateWork(work) })
  }

  async getFavorites(res, url) {
    const items = await this.store.favorites({
      kind: url.searchParams.get('kind'),
      folder: url.searchParams.get('folder'),
    })
    sendJson(res, 200, { items: items.map((work) => this.decorateWork(work)), folders: this.store.folders() })
  }

  async postFolder(req, res) {
    const body = await readJson(req)
    const folders = await this.store.addFolder(body.name)
    sendJson(res, 200, { ok: true, folders })
  }

  async deleteFolder(res, name) {
    const folders = await this.store.removeFolder(name)
    sendJson(res, 200, { ok: true, folders })
  }

  getIdeas(res) {
    sendJson(res, 200, { items: this.ideas })
  }

  async postReveal(res) {
    const dir = this.configStore.outputDir()
    await ensureDir(dir)
    const command = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open'
    try {
      spawn(command, [dir], { detached: true, stdio: 'ignore', windowsHide: false }).unref()
      sendJson(res, 200, { ok: true, outputDir: dir })
    } catch (error) {
      throw new HttpError(500, 'internal', `打不开输出目录：${String(error?.message ?? error)}`)
    }
  }

  // ------------------------------------------------------------ 从对话导入

  /**
   * What the chat produced that the canvas does not have yet.
   *
   * Only images, only inside a time window, and every candidate is marked
   * `imported` when `works.json` already references its sha — the panel disables
   * those, so pressing twice cannot duplicate a card.
   */
  async getImportCandidates(res, url) {
    const hours = Number(url.searchParams.get('hours')) || 6
    const limit = Number(url.searchParams.get('limit')) || 60
    const scan = await scanAttachments({ root: this.importRoot, hours, limit })
    const known = new Set(
      this.store.data.items.map((item) => item.importRef).filter((value) => typeof value === 'string'),
    )
    const items = scan.items.map((item) => ({
      ...item,
      imported: known.has(item.sha),
      url: `/api/import/thumb?sha=${item.sha}&t=${encodeURIComponent(this.token)}`,
    }))
    sendJson(res, 200, { root: scan.root, since: scan.since, hours: scan.hours, items })
  }

  /** Copy the chosen attachments into the output directory and index them. */
  async postImport(req, res) {
    const body = await readJson(req)
    const wanted = Array.isArray(body.shas) ? body.shas : []
    const shas = [...new Set(wanted.map((value) => String(value).toLowerCase()))]
      .filter((value) => /^[a-f0-9]{64}$/.test(value))
      .slice(0, 50)
    if (!shas.length) throw new HttpError(400, 'invalid_params', '没有选中要导入的图片')

    const imported = []
    const skipped = []
    for (const sha of shas) {
      const existing = this.store.data.items.find((item) => item.importRef === sha)
      if (existing) {
        skipped.push({ sha, reason: 'already' })
        continue
      }
      const stored = await readAttachment(this.importRoot, sha)
      if (!stored) {
        skipped.push({ sha, reason: 'missing' })
        continue
      }
      const sniff = sniffImage(stored.buf)
      if (!sniff) {
        skipped.push({ sha, reason: 'not-image' })
        continue
      }
      const id = newId('w', stored.mtime)
      const rel = `${dayStamp(stored.mtime)}/${id}/img-1.${sniff.ext}`
      const abs = this.store.abs(rel)
      await ensureDir(path.dirname(abs))
      await writeFile(abs, stored.buf)
      const work = await this.store.add({
        id,
        kind: 'image',
        status: 'succeeded',
        source: 'import',
        prompt: '',
        model: null,
        params: { width: sniff.width, height: sniff.height, count: 1, format: sniff.ext },
        files: [{ rel, bytes: stored.buf.length, mime: sniff.mime, role: 'main' }],
        // The attachment's own timestamp keeps the imported card in the day it
        // was actually made, not the day someone pressed 导入.
        createdAt: stored.mtime.toISOString(),
        importRef: sha,
      })
      imported.push(this.decorateWork(work))
    }
    sendJson(res, 200, { ok: true, imported, skipped, total: this.store.data.items.length })
  }

  /** Thumbnail bytes for a candidate — read from the attachment store, no copy. */
  async getImportThumb(req, res, url) {
    const given = String(url.searchParams.get('t') ?? req.headers['x-kamente-token'] ?? '')
    if (given !== this.token) throw new HttpError(403, 'forbidden', '缺少文件访问令牌')
    const stored = await readAttachment(this.importRoot, url.searchParams.get('sha'))
    if (!stored) throw new HttpError(404, 'not_found', '附件不存在或已被清理')
    res.writeHead(200, {
      'content-type': sniffImage(stored.buf)?.mime ?? 'application/octet-stream',
      'cache-control': 'private, max-age=600',
      'content-length': stored.buf.length,
    })
    res.end(stored.buf)
  }
}

export { HttpError, sendJson, readJson, version }
