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

/**
 * Kamente Media — Kmedia.
 *
 * A local HTTP service (REST + storage + the queue) is the product; this plugin
 * is the shell around it: it starts or attaches to that service, exposes the
 * tools, and proxies the one URL prefix the React panel talks to (`client.js`
 * carries the panel itself, so no other route is needed).
 * See docs/DEV-SPEC.md (M0), docs/API.md and docs/DEV-NOTES.md.
 */
export const Config = Schema.object({
  // The dialect decides paths, body shape and the model surface, so it has to be
  // a first-class field here: without it a save through the plugin page could not
  // express "OpenAI Images" at all, and `persist()` silently dropped the value on
  // the way to cordis.patch.yml.
  protocol: Schema.union(['kamente', 'openai'])
    .default('kamente')
    .description('Wire dialect: the Kamente relay (Seedream/Seedance) or the OpenAI Images API'),
  baseURL: Schema.string()
    .default('https://www.kamente.com/api/v3')
    .description('Gateway base URL, without /images/... or /contents/...'),
  apiKeyRef: Schema.string()
    .default('KAMENTE_MEDIA_API_KEY')
    .description('Credential key that holds the gateway API key'),
  imageModel: Schema.string().default('doubao-seedream-5.5').description('Default Seedream model'),
  videoModel: Schema.string().default('doubao-seedance-2.5').description('Default Seedance model'),
  paramStyle: Schema.union(['prompt', 'top'])
    .default('prompt')
    .description('How video parameters travel: prompt flags or top-level fields'),
  outputDir: Schema.string()
    .default('kamente-output')
    .description('Where produced files live; absolute, or relative to the state directory'),
  ffmpegPath: Schema.string().default('').description('ffmpeg executable; empty means auto-detect'),
  maxConcurrent: Schema.number().default(4).description('How many tasks run at once (1–8)'),
  port: Schema.number().default(47321).description('Port of the local service; 0 picks a free one'),
  defaultImageCount: Schema.number().default(4),
  defaultVideoCount: Schema.number().default(1),
  defaultImageSize: Schema.string()
    .default('1280x720')
    .description('Default image size (`WxH`); clamped to what the image model supports'),
  defaultVideoSize: Schema.string()
    .default('1920x1080')
    .description('Default video size (`WxH`); clamped to what the video model supports'),
  watermark: Schema.boolean().default(false),
  showImagePill: Schema.boolean()
    .default(false)
    .description('在对话输入框右侧显示图片模型胶囊'),
  showVideoPill: Schema.boolean()
    .default(false)
    .description('在对话输入框右侧显示视频模型胶囊'),
  updateURL: Schema.string()
    .default('https://lei-o.github.io/kamente-media/update.json')
    .description('更新清单地址；留空则按 baseURL 的同源 /media/update/update.json 推导'),
  updateMirrorURL: Schema.string()
    .default('')
    .description('清单镜像地址（国内更快）；留空则回退到 baseURL 同源的 /media/update/update.json'),
  updateCheck: Schema.boolean().default(true).description('启动时查一次更新（6 小时缓存）'),
  // Deprecated: the capability table decides which models exist now.
  imageModels: Schema.array(Schema.string()).default([]),
  videoModels: Schema.array(Schema.string()).default([]),
})

function text(value) {
  return [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]
}

function reply(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': String(Buffer.byteLength(payload)),
  })
  res.end(payload)
}

function configFromPlugin(config) {
  const out = {
    protocol: config.protocol ?? 'kamente',
    baseURL: config.baseURL,
    imageModel: config.imageModel,
    videoModel: config.videoModel,
    paramStyle: config.paramStyle,
    outputDir: config.outputDir,
    ffmpegPath: config.ffmpegPath,
    maxConcurrent: config.maxConcurrent,
    port: config.port,
    defaultImageCount: config.defaultImageCount,
    defaultVideoCount: config.defaultVideoCount,
    defaultImageSize: config.defaultImageSize,
    defaultVideoSize: config.defaultVideoSize,
    watermark: config.watermark,
    showImagePill: config.showImagePill === true,
    showVideoPill: config.showVideoPill === true,
  }
  // Plugin-only settings: the service config has no such fields, so copying them
  // as `undefined` from a panel save would erase whatever the plugin page wrote.
  if (config.updateURL !== undefined) out.updateURL = config.updateURL
  if (config.updateMirrorURL !== undefined) out.updateMirrorURL = config.updateMirrorURL
  if (config.updateCheck !== undefined) out.updateCheck = config.updateCheck
  return out
}

async function probeHealth(baseUrl, token) {
  try {
    const res = await fetch(`${baseUrl}/health`, { signal: AbortSignal.timeout(ATTACH_TIMEOUT_MS) })
    if (!res.ok) return null
    const body = await res.json()
    return body?.ok ? body : null
  } catch {
    return null
  }
}

export function apply(ctx, config) {
  const stateDir = defaultStateDir()

  // ---------------------------------------------------------------- API key
  // The key has two possible homes and the choice must not depend on *when* this
  // apply() ran. It used to: `ctx.get('credentials')` was read once, so a load
  // that happened before the credential service registered wrote the key to
  // `$KAMENTE_HOME/api-key`, while the reloaded plugin (the same save triggers a
  // restart) looked only in the credential store — the panel said 已保存 and the
  // service still answered 还没有配置 API Key.
  //
  // Now the credential service is asked on every call, and the file is the
  // fallback in both directions: read the store first, then the file; write the
  // store, verify it, and only write the file when that did not take.
  const fileKeys = fileKeyAdapter(path.join(stateDir, 'api-key'))
  const credentialStore = () => {
    try {
      return ctx.get('credentials') ?? null
    } catch {
      return null
    }
  }
  const fromCredentials = async (store) => {
    try {
      const hit = await store.resolve(config.apiKeyRef)
      return String(hit?.value ?? '').trim()
    } catch {
      return ''
    }
  }

  const keys = {
    async describe() {
      const store = credentialStore()
      if (store) {
        try {
          const info = await store.describe(config.apiKeyRef)
          if (info?.configured) {
            return { configured: true, writable: info?.writable !== false, source: info?.source ?? 'credential' }
          }
        } catch {
          /* fall through to the file */
        }
      }
      return fileKeys.describe()
    },
    async get() {
      const store = credentialStore()
      if (store) {
        const value = await fromCredentials(store)
        if (value) return value
      }
      return fileKeys.get()
    },
    async set(value) {
      const raw = String(value).trim()
      const store = credentialStore()
      if (store) {
        try {
          await store.set(config.apiKeyRef, raw)
          // A store that accepts but does not keep the value must not eat the key.
          if ((await fromCredentials(store)) === raw) return
        } catch {
          /* fall through to the file */
        }
      }
      await fileKeys.set(raw)
    },
    async unset() {
      const store = credentialStore()
      if (store) {
        try {
          await store.unset(config.apiKeyRef)
        } catch {
          /* the file still has to go */
        }
      }
      await fileKeys.unset()
    },
  }

  // Settings written in the panel land in cordis.patch.yml, so the plugin page,
  // the panel and the CLI all read one configuration (DEV-SPEC M13).
  const persist = async (next) => {
    const editor = ctx.get('configEditor')
    const entry = ctx.fiber?.entry
    if (!editor || !entry) return
    await editor.edit(entry, (current) => ({
      ...(current ?? configFromPlugin(config)),
      ...configFromPlugin(next),
      apiKeyRef: config.apiKeyRef,
    }))
  }

  let handle = null
  let starting = null
  let bound = null

  async function startService() {
    const instance = await readJsonFile(path.join(stateDir, 'instance.json'), null)
    if (instance?.port) {
      const healthy = await probeHealth(`http://127.0.0.1:${instance.port}`, instance.token)
      if (healthy) {
        return {
          baseUrl: `http://127.0.0.1:${instance.port}`,
          token: String(instance.token ?? ''),
          attached: true,
          service: null,
          checkedAt: Date.now(),
        }
      }
    }
    const service = new Service({
      stateDir,
      config: configFromPlugin(config),
      persist,
      keys,
    })
    try {
      await service.start({ port: config.port })
    } catch (error) {
      if (error?.code === 'EADDRINUSE') {
        await service.start({ port: 0 })
      } else {
        throw error
      }
    }
    return { baseUrl: service.origin, token: service.token, attached: false, service, checkedAt: Date.now() }
  }

  function ensureService() {
    if (handle) return Promise.resolve(handle)
    if (!starting) {
      starting = startService()
        .then((value) => {
          handle = value
          return value
        })
        .catch((error) => {
          starting = null
          throw error
        })
    }
    return starting
  }

  /**
   * Drop the cached service. Its own instance (if any) is stopped here: with a
   * stale token or port it is worse than useless, and the next resolve starts or
   * attaches to a clean one.
   */
  function resetService() {
    const stale = handle?.service
    handle = null
    starting = null
    bound = null
    stale?.stop?.().catch(() => {})
  }

  const HEALTH_TTL_MS = 60000

  /**
   * The target for one proxy request. A cached service is trusted for a minute;
   * after that a `/health` probe decides whether it is still the one listening,
   * so a restarted service is picked up instead of answering 503 forever.
   */
  async function liveService() {
    const cached = await ensureService()
    if (Date.now() - (cached.checkedAt ?? 0) < HEALTH_TTL_MS) return cached
    if (await probeHealth(cached.baseUrl, cached.token)) {
      cached.checkedAt = Date.now()
      return cached
    }
    resetService()
    return ensureService()
  }

  const client = new ApiClient({ baseUrl: '', token: '' })

  function bind() {
    if (!bound) {
      bound = ensureService().then((resolved) => {
        client.baseUrl = resolved.baseUrl
        client.token = resolved.token
        return resolved
      })
    }
    return bound
  }

  /**
   * Every API call goes through `bind()` first, so a tool can never talk to a
   * client that has no service behind it. A Proxy forwards all of `ApiClient` —
   * adding a method to the client cannot leave a hand-written wrapper behind.
   */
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

  // -------- self-update: check, stage, and install through the Host --------
  // Installing used to stop at "verified .tgz + the exact install command",
  // because a plugin cannot edit its own `dsh.profile.bundles` entry. That is
  // still true — but the Host Service that owns those files is reachable from
  // here (`ctx.pluginManager`), so the panel can offer a real one-click upgrade
  // instead of a copy-the-command hint.
  const updater = createUpdater({
    stateDir,
    baseURL: config.baseURL,
    updateURL: config.updateURL,
    mirrorURL: config.updateMirrorURL,
  })
  if (config.updateCheck) updater.check().catch(() => {})

  /** Last install attempt, kept for the panel's `/update/status` poll. */
  let installOutcome = null
  let installTask = null

  /**
   * Hand the verified tarball to DSH's plugin manager.
   *
   * The request must not await the install: applying a bundle reloads this very
   * plugin, so the HTTP response would be cut off mid-flight. It answers
   * `{ started: true }` and the panel watches `/update/check` for `current` to
   * change; `/update/status` carries the outcome when this half survives.
   */
  async function startInstall() {
    if (installTask) return { ok: true, started: true, reused: true, ...(installOutcome ?? {}) }
    const manager = (() => {
      try {
        return ctx.get('pluginManager') ?? null
      } catch {
        return null
      }
    })()
    if (!manager) {
      return { ok: false, code: 'no_service', message: '当前 Host 没有 pluginManager 服务；用「复制指令」交给助手安装' }
    }
    const staged = await updater.stagedForInstall()
    if (!staged.ok) return staged

    const requestId = `kamente-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    installOutcome = { ok: null, version: staged.version, requestId, startedAt: new Date().toISOString(), result: null }
    installTask = manager
      .installBundle(`file:${staged.file}`, { requestId })
      .then((result) => {
        const failed = result?.application === 'failed'
        installOutcome = {
          ...installOutcome,
          ok: !failed,
          application: result?.application ?? null,
          error: result?.error ?? null,
          warnings: Array.isArray(result?.warnings) ? result.warnings : [],
        }
        return installOutcome
      })
      .catch((error) => {
        installOutcome = {
          ...installOutcome,
          ok: false,
          code: error?.code ?? 'install_failed',
          message: String(error?.message ?? error),
        }
        return installOutcome
      })
      .finally(() => {
        installTask = null
      })
    return { ok: true, started: true, version: staged.version, requestId }
  }


  for (const spec of tools) {
    ctx.tools.register(
      defineTool({
        name: spec.name,
        description: spec.description,
        parameters: toDshParameters(spec.input),
        output: { schema: { type: 'json' }, render: (_args, value) => text(value) },
        execute: (args) => spec.run(args),
      }),
    )
  }

  ctx.tools.register(
    defineTool({
      name: 'kamente_update',
      description:
        'Kmedia (Kamente Media) self-update: check the published manifest, download and verify the package (size + sha256), or install it. `action: "install"` hands the verified package to `plugin_manager install_bundle` itself, so no separate call is needed.',
      parameters: {
        action: {
          type: 'string',
          description: 'check = 只检查；download = 下载并校验到本机；install = 下载并直接装到当前 profile',
          required: true,
        },
        force: { type: 'boolean', description: '忽略 6 小时清单缓存，立即重新检查' },
      },
      output: { schema: { type: 'json' }, render: (_args, value) => text(value) },
      execute: async (args) => {
        try {
          const action = String(args?.action ?? 'check')
          if (action === 'install') {
            const result = await startInstall()
            if (result?.ok === false) return result
            return {
              ...result,
              nextStep: '安装已开始；装完重开 DSH 窗口让 Host 半侧加载新代码（面板会显示当前版本变化）',
            }
          }
          if (action === 'download') {
            const result = await updater.download()
            return {
              ...result,
              nextStep: '调用 plugin_manager install_bundle target=file:<file>，然后重开 DSH 窗口让 Host 半侧加载新代码',
            }
          }
          return await updater.check({ force: args?.force === true })
        } catch (error) {
          return { ok: false, code: error?.code ?? 'internal', message: String(error?.message ?? error) }
        }
      },
    }),
  )

  // Kick the service off in the background so the first panel open is warm.
  ensureService().catch((error) => {
    console.error(`[kamente-media] the local service did not start: ${error?.message ?? error}`)
  })

  ctx.effect(() => () => {
    const pending = starting
    handle?.service?.stop?.().catch(() => {})
    // 清理跑的时候服务可能**还在启动中**（`ensureService` 的 Promise 没落地，
    // `handle` 里就还没有实例）。落地之后再停一次，否则这个实例会一直占着端口和
    // 定时器，插件重载一次漏一个。
    pending?.then((value) => value?.service?.stop?.().catch(() => {})).catch(() => {})
    handle = null
    bound = null
    starting = null

    // 卸载 ≠ 重载：重载时包目录还在，绝不能动配置。卸载由 pluginManager 把包移走，
    // 这里隔一会儿确认包真没了，再清插件自己的本机状态（媒体目录与 tools/ 保留）。
    const startedAt = Date.now()
    const timer = setInterval(async () => {
      if (existsSync(path.join(PACKAGE_DIR, 'package.json'))) {
        // 20 秒还在就是重载/升级，不是卸载；停掉轮询，什么都不删。
        if (Date.now() - startedAt > 20000) clearInterval(timer)
        return
      }
      clearInterval(timer)
      try {
        // 先把 API Key 从凭据服务和 api-key 文件里清掉，再删目录：keys.unset()
        // 还要读 config.apiKeyRef 与文件路径。
        await keys.unset()
        // 整个状态目录都清掉，只保留作品目录（空的话连它一起删）。作品不自动删：
        // 要删只能走面板里那个需要确认的动作。
        await cleanupHome(stateDir, config.outputDir)
      } catch {
        /* 清理失败不影响卸载，也不该把 DSH 带崩 */
      }
    }, 1500)
    timer.unref?.()
  })

  // -------- the one web route: the API proxy the panel talks to --------

  ctx.inject(['webServer'], (scoped) => {
    scoped.effect(() => {
      const stopApi = scoped.webServer.register({
        kind: 'prefix',
        path: API_PREFIX,
        handler: async (req, res) => {
          const url = new URL(req.url ?? '/', 'http://dsh.internal')
          const relative = url.pathname.slice(API_PREFIX.length)
          // Update endpoints belong to the plugin, not to the media service: they
          // are answered here and never proxied, so an update still works when the
          // gateway key or the service itself is broken.
          if (relative === '/update/check' || relative === '/update/download' || relative === '/update/install') {
            if (req.method !== 'GET' && req.method !== 'POST') {
              reply(res, 405, { ok: false, code: 'method_not_allowed', message: '只支持 GET 或 POST' })
              return
            }
            try {
              if (relative === '/update/install') {
                reply(res, 200, await startInstall())
              } else if (relative === '/update/download') {
                reply(res, 200, await updater.download())
              } else {
                reply(res, 200, await updater.check({ force: url.searchParams.get('force') === '1' }))
              }
            } catch (error) {
              const code = error?.code ?? 'internal'
              const status = code === 'no_update' ? 409 : code === 'not-configured' ? 400 : 502
              reply(res, status, { ok: false, code, message: String(error?.message ?? error) })
            }
            return
          }
          // The install runs across a plugin reload; the panel polls this instead
          // of holding the install request open.
          if (relative === '/update/status') {
            reply(res, 200, { ok: true, install: installOutcome, version: updater.version })
            return
          }
          try {
            const chunks = []
            for await (const chunk of req) chunks.push(chunk)
            const body = chunks.length ? Buffer.concat(chunks) : undefined
            // `/health` lives outside /api on the service; everything else is /api/*.
            const pathPart = relative === '/health' ? '/health' : `/api${relative}`
            // A restarted service invalidates the port/token a cached target
            // remembers; `forwardWithHeal` re-resolves and retries once instead of
            // handing the panel a 401 (see lib/proxy.js).
            const upstream = await forwardWithHeal({
              resolve: liveService,
              reset: resetService,
              send: (resolved) => {
                const headers = { 'x-kamente-token': resolved.token }
                if (body) headers['content-type'] = req.headers['content-type'] ?? 'application/json'
                // Range must survive the hop or `<video>` cannot seek in the panel.
                if (req.headers.range) headers.range = String(req.headers.range)
                if (req.headers.accept) headers.accept = String(req.headers.accept)
                return fetch(`${resolved.baseUrl}${pathPart}${url.search}`, {
                  method: req.method,
                  headers,
                  body,
                  signal: AbortSignal.timeout(900000),
                })
              },
            })
            const buffer = Buffer.from(await upstream.arrayBuffer())
            const contentType = upstream.headers.get('content-type') ?? 'application/json; charset=utf-8'
            const passthrough = {}
            for (const name of ['content-type', 'content-range', 'accept-ranges', 'content-disposition', 'cache-control']) {
              const value = upstream.headers.get(name)
              if (value) passthrough[name] = value
            }
            // JSON bodies are the only place `/api/file` URLs appear; binary media
            // must pass through untouched or images and videos break.
            const payload = contentType.includes('json') ? Buffer.from(rewriteFileUrls(buffer.toString('utf8'), API_PREFIX), 'utf8') : buffer
            // Length is recomputed: the rewritten body is longer than upstream's,
            // and a stale length truncates the JSON.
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
