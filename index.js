import path from 'node:path'
import { existsSync } from 'node:fs'
import { defineTool } from '@deepseek-ai/dsh-tools'
import Schema from '@deepseek-ai/schemastery'
import { Service, rewriteFileUrls } from './lib/server.js'
import { fileKeyAdapter } from './lib/config.js'
import { defaultStateDir, readJsonFile } from './lib/util.js'
import { buildTools, toDshParameters } from './lib/tools.js'
import { ApiClient } from './lib/api-client.js'
import { forwardWithHeal } from './lib/proxy.js'
import { createUpdater } from './lib/update.js'
import { PACKAGE_DIR } from './lib/version.js'
import { cleanupHome } from './lib/cleanup.js'

export const name = 'kamente-media'
export const inject = ['tools']

const API_PREFIX = '/kamente-media/api'
const ATTACH_TIMEOUT_MS = 4000

const str = (fallback, description = '') => Schema.string().default(fallback).description(description)
const num = (fallback, description = '') => Schema.number().default(fallback).description(description)
const bool = (fallback, description = '') => Schema.boolean().default(fallback).description(description)

/** Kmedia's DSH shell: starts/attaches the local service, tools and API proxy. */
export const Config = Schema.object({
  protocol: Schema.union(['kamente', 'openai']).default('kamente').description('Wire dialect: Kamente relay or OpenAI Images API'),
  baseURL: str('https://www.kamente.com/api/v3', 'Gateway base URL, without /images/... or /contents/...'),
  apiKeyRef: str('KAMENTE_MEDIA_API_KEY', 'Credential key that holds the gateway API key'),
  imageModel: str('doubao-seedream-5.5', 'Default Seedream model'), videoModel: str('doubao-seedance-2.5', 'Default Seedance model'),
  paramStyle: Schema.union(['prompt', 'top']).default('prompt').description('How video parameters travel'),
  outputDir: str('kamente-output', 'Where produced files live; absolute or relative to the state directory'),
  ffmpegPath: str('', 'ffmpeg executable; empty means auto-detect'), maxConcurrent: num(4, 'How many tasks run at once (1–8)'),
  port: num(47321, 'Port of the local service; 0 picks a free one'), defaultImageCount: num(4), defaultVideoCount: num(1),
  defaultImageSize: str('1280x720', 'Default image size (`WxH`)'), defaultVideoSize: str('1920x1080', 'Default video size (`WxH`)'),
  watermark: bool(false), showImagePill: bool(false, '在对话输入框右侧显示图片模型胶囊'), showVideoPill: bool(false, '在对话输入框右侧显示视频模型胶囊'),
  updateURL: str('https://lei-o.github.io/kamente-media/update.json', '更新清单地址'),
  updateMirrorURL: str('', '清单镜像地址（国内更快）'), updateCheck: bool(true, '启动时查一次更新（6 小时缓存）'),
  imageModels: Schema.array(Schema.string()).default([]), videoModels: Schema.array(Schema.string()).default([]),
})

const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

function reply(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': String(Buffer.byteLength(payload)) })
  res.end(payload)
}

function configFromPlugin(config) {
  const out = {
    protocol: config.protocol ?? 'kamente', baseURL: config.baseURL, imageModel: config.imageModel, videoModel: config.videoModel,
    paramStyle: config.paramStyle, outputDir: config.outputDir, ffmpegPath: config.ffmpegPath, maxConcurrent: config.maxConcurrent,
    port: config.port, defaultImageCount: config.defaultImageCount, defaultVideoCount: config.defaultVideoCount, defaultImageSize: config.defaultImageSize,
    defaultVideoSize: config.defaultVideoSize, watermark: config.watermark, showImagePill: config.showImagePill === true, showVideoPill: config.showVideoPill === true,
  }
  for (const key of ['updateURL', 'updateMirrorURL', 'updateCheck']) if (config[key] !== undefined) out[key] = config[key]
  return out
}

async function probeHealth(baseUrl) {
  const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(ATTACH_TIMEOUT_MS) }).catch(() => null)
  if (!res?.ok) return null
  const body = await res.json().catch(() => null)
  return body?.ok ? body : null
}

export function apply(ctx, config) {
  const stateDir = defaultStateDir()
  const fileKeys = fileKeyAdapter(path.join(stateDir, 'api-key'))
  const credentialStore = () => {
    try { return ctx.get('credentials') ?? null } catch { return null }
  }
  const fromCredentials = async (store) => {
    try { return String((await store.resolve(config.apiKeyRef))?.value ?? '').trim() } catch { return '' }
  }
  const keys = {
    async describe() {
      const store = credentialStore()
      const info = store ? await Promise.resolve().then(() => store.describe(config.apiKeyRef)).catch(() => null) : null
      if (info?.configured) return { configured: true, writable: info?.writable !== false, source: info?.source ?? 'credential' }
      return fileKeys.describe()
    },
    async get() {
      const store = credentialStore()
      const value = store ? await fromCredentials(store) : ''
      return value || fileKeys.get()
    },
    async set(value) {
      const raw = String(value).trim()
      const store = credentialStore()
      if (store) {
        try {
          await store.set(config.apiKeyRef, raw)
          if ((await fromCredentials(store)) === raw) return
        } catch { /* fall through to the file */ }
      }
      await fileKeys.set(raw)
    },
    async unset() {
      const store = credentialStore()
      if (store) await Promise.resolve().then(() => store.unset(config.apiKeyRef)).catch(() => {})
      await fileKeys.unset()
    },
  }

  const persist = async (next) => {
    const editor = ctx.get('configEditor')
    const entry = ctx.fiber?.entry
    if (!editor || !entry) return
    await editor.edit(entry, (current) => ({
      ...(current ?? configFromPlugin(config)), ...configFromPlugin(next), apiKeyRef: config.apiKeyRef,
    }))
  }

  let handle = null
  let starting = null
  let bound = null
  const HEALTH_TTL_MS = 60000

  async function startService() {
    const instance = await readJsonFile(path.join(stateDir, 'instance.json'), null)
    if (instance?.port && (await probeHealth(`http://127.0.0.1:${instance.port}`))) {
      return { baseUrl: `http://127.0.0.1:${instance.port}`, token: String(instance.token ?? ''), attached: true, service: null, checkedAt: Date.now() }
    }
    const service = new Service({ stateDir, config: configFromPlugin(config), persist, keys })
    try {
      await service.start({ port: config.port })
    } catch (error) {
      if (error?.code === 'EADDRINUSE') await service.start({ port: 0 })
      else throw error
    }
    return { baseUrl: service.origin, token: service.token, attached: false, service, checkedAt: Date.now() }
  }

  function ensureService() {
    if (handle) return Promise.resolve(handle)
    if (!starting) {
      starting = startService().then((value) => { handle = value; return value }, (error) => { starting = null; throw error })
    }
    return starting
  }

  function resetService() {
    const stale = handle?.service
    handle = null; starting = null; bound = null
    stale?.stop?.().catch(() => {})
  }

  async function liveService() {
    const cached = await ensureService()
    if (Date.now() - (cached.checkedAt ?? 0) < HEALTH_TTL_MS) return cached
    if (await probeHealth(cached.baseUrl)) { cached.checkedAt = Date.now(); return cached }
    resetService()
    return ensureService()
  }

  const client = new ApiClient({ baseUrl: '', token: '' })
  function bind() {
    if (!bound) {
      bound = ensureService().then((resolved) => { client.baseUrl = resolved.baseUrl; client.token = resolved.token; return resolved })
    }
    return bound
  }
  const apiClient = new Proxy(client, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver)
      if (typeof value !== 'function') return value
      return async (...args) => {
        await bind()
        return value.apply(target, args)
      }
    },
  })
  const getConfig = async () => (await apiClient.config()).config
  const tools = buildTools({ api: apiClient, getConfig })
  const updater = createUpdater({ stateDir, baseURL: config.baseURL, updateURL: config.updateURL, mirrorURL: config.updateMirrorURL })
  if (config.updateCheck) updater.check().catch(() => {})

  let installOutcome = null
  let installTask = null
  async function startInstall() {
    if (installTask) return { ok: true, started: true, reused: true, ...(installOutcome ?? {}) }
    const manager = (() => {
      try { return ctx.get('pluginManager') ?? null } catch { return null }
    })()
    if (!manager) return { ok: false, code: 'no_service', message: '当前 Host 没有 pluginManager 服务；用「复制指令」交给助手安装' }
    const staged = await updater.stagedForInstall()
    if (!staged.ok) return staged
    const requestId = `kamente-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    installOutcome = { ok: null, version: staged.version, requestId, startedAt: new Date().toISOString(), result: null }
    installTask = manager.installBundle(`file:${staged.file}`, { requestId }).then((result) => {
      installOutcome = {
        ...installOutcome, ok: result?.application !== 'failed', application: result?.application ?? null,
        error: result?.error ?? null, warnings: Array.isArray(result?.warnings) ? result.warnings : [],
      }
      return installOutcome
    }).catch((error) => {
      installOutcome = { ...installOutcome, ok: false, code: error?.code ?? 'install_failed', message: String(error?.message ?? error) }
      return installOutcome
    }).finally(() => { installTask = null })
    return { ok: true, started: true, version: staged.version, requestId }
  }

  for (const spec of tools) {
    ctx.tools.register(defineTool({
      name: spec.name, description: spec.description, parameters: toDshParameters(spec.input),
      output: { schema: { type: 'json' }, render: (_args, value) => text(value) },
      execute: (args) => spec.run(args),
    }))
  }
  ctx.tools.register(defineTool({
    name: 'kamente_update',
    description: 'Kmedia (Kamente Media) self-update: check the published manifest, download and verify the package (size + sha256), or install it. `action: "install"` hands the verified package to `plugin_manager install_bundle` itself, so no separate call is needed.',
    parameters: {
      action: { type: 'string', description: 'check = 只检查；download = 下载并校验到本机；install = 下载并直接装到当前 profile', required: true },
      force: { type: 'boolean', description: '忽略 6 小时清单缓存，立即重新检查' },
    },
    output: { schema: { type: 'json' }, render: (_args, value) => text(value) },
    execute: async (args) => {
      try {
        const action = String(args?.action ?? 'check')
        if (action === 'install') {
          const result = await startInstall()
          if (result?.ok === false) return result
          return { ...result, nextStep: '安装已开始；装完重开 DSH 窗口让 Host 半侧加载新代码（面板会显示当前版本变化）' }
        }
        if (action === 'download') {
          return { ...(await updater.download()), nextStep: '调用 plugin_manager install_bundle target=file:<file>，然后重开 DSH 窗口让 Host 半侧加载新代码' }
        }
        return await updater.check({ force: args?.force === true })
      } catch (error) {
        return { ok: false, code: error?.code ?? 'internal', message: String(error?.message ?? error) }
      }
    },
  }))

  ensureService().catch((error) => { console.error(`[kamente-media] the local service did not start: ${error?.message ?? error}`) })

  ctx.effect(() => () => {
    const pending = starting
    handle?.service?.stop?.().catch(() => {})
    pending?.then((value) => value?.service?.stop?.().catch(() => {})).catch(() => {})
    handle = null; bound = null; starting = null
    // A package that disappears was uninstalled; a reload leaves package.json.
    const startedAt = Date.now()
    const timer = setInterval(async () => {
      if (existsSync(path.join(PACKAGE_DIR, 'package.json'))) {
        if (Date.now() - startedAt > 20000) clearInterval(timer); return
      }
      clearInterval(timer)
      try {
        await keys.unset()
        await cleanupHome(stateDir, config.outputDir)
      } catch { /* cleanup failure must not take DSH down */ }
    }, 1500)
    timer.unref?.()
  })

  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(() => {
      const stopApi = scoped.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: async (req, res) => {
          const url = new URL(req.url ?? '/', 'http://dsh.internal')
          const relative = url.pathname.slice(API_PREFIX.length)
          if (['/update/check', '/update/download', '/update/install'].includes(relative)) {
            if (req.method !== 'GET' && req.method !== 'POST') return reply(res, 405, { ok: false, code: 'method_not_allowed', message: '只支持 GET 或 POST' })
            try {
              if (relative === '/update/install') reply(res, 200, await startInstall())
              else if (relative === '/update/download') reply(res, 200, await updater.download())
              else reply(res, 200, await updater.check({ force: url.searchParams.get('force') === '1' }))
            } catch (error) {
              const code = error?.code ?? 'internal'
              reply(res, code === 'no_update' ? 409 : code === 'not-configured' ? 400 : 502, { ok: false, code, message: String(error?.message ?? error) })
            }
            return
          }
          if (relative === '/update/status') return reply(res, 200, { ok: true, install: installOutcome, version: updater.version })
          try {
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            const body = chunks.length ? Buffer.concat(chunks) : undefined
            const pathPart = relative === '/health' ? '/health' : `/api${relative}`
            const upstream = await forwardWithHeal({
              resolve: liveService, reset: resetService,
              send: (resolved) => {
                const headers = { 'x-kamente-token': resolved.token }
                if (body) headers['content-type'] = req.headers['content-type'] ?? 'application/json'
                if (req.headers.range) headers.range = String(req.headers.range)
                if (req.headers.accept) headers.accept = String(req.headers.accept)
                return fetch(`${resolved.baseUrl}${pathPart}${url.search}`, { method: req.method, headers, body, signal: AbortSignal.timeout(900000) })
              },
            })
            const buffer = Buffer.from(await upstream.arrayBuffer())
            const contentType = upstream.headers.get('content-type') ?? 'application/json; charset=utf-8'
            const passthrough = {}
            for (const name of ['content-type', 'content-range', 'accept-ranges', 'content-disposition', 'cache-control'])
              if (upstream.headers.get(name)) passthrough[name] = upstream.headers.get(name)
            const payload = contentType.includes('json') ? Buffer.from(rewriteFileUrls(buffer.toString('utf8'), API_PREFIX), 'utf8') : buffer
            res.writeHead(upstream.status, { ...passthrough, 'content-type': contentType, 'content-length': String(payload.length) })
            res.end(payload)
          } catch (error) {
            res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
            res.end(JSON.stringify({ ok: false, code: 'internal', message: String(error?.message ?? error) }))
          }
        },
      })
      return () => stopApi()
    })
  })
}
