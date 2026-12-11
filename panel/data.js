/**
 * Data layer for the React panel: one HTTP client for the local service plus the
 * small formatters and model helpers the views share.
 *
 * The API contract is docs/API.md. `baseUrl` is the plugin proxy prefix inside
 * DSH (`/kamente-media/api`) and `/api` when the panel is opened directly.
 */

export function createApi({ baseUrl = '/kamente-media/api', token = '' } = {}) {
  const send = async (path, { method = 'GET', body, timeoutMs = 120000, auth = method !== 'GET' } = {}) => {
    const headers = { 'content-type': 'application/json' }
    // Reads are normally public (the service is bound to loopback and the panel
    // proxy is token-scoped); the ones that hand back a secret say `auth: true`.
    if (auth) headers['x-kamente-token'] = token
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = { raw: text }
    }
    if (!res.ok) {
      const error = new Error(data?.message ?? `HTTP ${res.status}`)
      error.code = data?.code ?? 'internal'
      error.status = res.status
      throw error
    }
    return data
  }

  return {
    baseUrl,
    token,
    health: () => send('/health', { timeoutMs: 5000 }),
    config: () => send('/config'),
    // 眼睛点开那一下：只有这个 GET 会回明文，且要带 token。
    revealKey: () => send('/config/key', { auth: true, timeoutMs: 10000 }),
    saveConfig: (patch) => send('/config', { method: 'POST', body: patch }),
    test: (payload = {}) => send('/test', { method: 'POST', body: payload, timeoutMs: 30000 }),
    caps: () => send('/caps'),
    refreshCaps: () => send('/caps/refresh', { method: 'POST', body: {} }),
    ideas: () => send('/ideas'),
    ffmpeg: () => send('/ffmpeg'),
    // 一键安装 / 更新：立刻返回当前进度，真正的下载在服务端后台跑，用 ffmpeg() 轮询。
    // `{ upgrade: true }` 表示「更新到最新版」——强制重新下载，不吃已装的旧构建。
    installFfmpeg: (body = {}) => send('/ffmpeg/install', { method: 'POST', body, timeoutMs: 30000 }),
    // Update endpoints belong to the plugin, not the media service; the host
    // answers them before the proxy (index.js), so they work with no gateway key.
    checkUpdate: (force = false) => send(`/update/check${force ? '?force=1' : ''}`, { timeoutMs: 20000 }),
    downloadUpdate: () => send('/update/download', { method: 'POST', body: {}, timeoutMs: 120000 }),
    // 一键升级：把已校验的包交给 Host 的 pluginManager。安装会热重载这个插件，
    // 所以这个请求可能被掐断——断掉不代表失败，调用方按版本号判断结果。
    installUpdate: () => send('/update/install', { method: 'POST', body: {}, timeoutMs: 60000 }),
    updateStatus: () => send('/update/status', { timeoutMs: 10000 }),
    revealOutput: () => send('/output/reveal', { method: 'POST', body: {} }),
    // 唯一会删作品的入口：设置页里确认之后才调用，卸载流程不走这里。
    deleteOutputDir: () => send('/output/delete', { method: 'POST', body: {}, timeoutMs: 120000 }),
    generate: (payload) => send('/generate', { method: 'POST', body: payload }),
    renderFilm: (payload) => send('/films', { method: 'POST', body: payload }),
    tasks: (since) => send(`/tasks${since ? `?since=${encodeURIComponent(since)}` : ''}`),
    task: (id) => send(`/tasks/${encodeURIComponent(id)}`),
    cancel: (id) => send(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    works: ({ kind, q, cursor, limit } = {}) => {
      const query = new URLSearchParams()
      if (kind) query.set('kind', kind)
      if (q) query.set('q', q)
      if (cursor) query.set('cursor', cursor)
      if (limit) query.set('limit', String(limit))
      const suffix = query.toString()
      return send(`/works${suffix ? `?${suffix}` : ''}`)
    },
    work: (id) => send(`/works/${encodeURIComponent(id)}`),
    deleteWork: (id, mode = 'record') => send(`/works/${encodeURIComponent(id)}?mode=${mode}`, { method: 'DELETE' }),
    // 批量彻底删除：一次请求、一次落盘，返回 { removed, unknown, bytes }。
    deleteWorks: (ids, mode = 'both') =>
      send('/works/delete', { method: 'POST', body: { ids, mode }, timeoutMs: 180000 }),
    favorite: (id, payload) => send(`/works/${encodeURIComponent(id)}/favorite`, { method: 'POST', body: payload }),
    favorites: ({ kind, folder } = {}) => {
      const query = new URLSearchParams()
      if (kind) query.set('kind', kind)
      if (folder) query.set('folder', folder)
      const suffix = query.toString()
      return send(`/favorites${suffix ? `?${suffix}` : ''}`)
    },
    createFolder: (name) => send('/favorites/folders', { method: 'POST', body: { name } }),
    // 从对话导入: DSH keeps chat images in its attachment store; these three
    // calls list them, preview them, and copy the chosen ones into 作品.
    importCandidates: ({ hours = 6, limit = 60 } = {}) =>
      send(`/import/candidates?hours=${encodeURIComponent(hours)}&limit=${encodeURIComponent(limit)}`, { timeoutMs: 30000 }),
    importShas: (shas) => send('/import', { method: 'POST', body: { shas }, timeoutMs: 180000 }),
  }
}

// ---------------------------------------------------------------- formatters

/** `1280×720` — the only size notation the interface is allowed to show. */
export function sizeText(width, height) {
  return `${width}×${height}`
}

/**
 * `1280x720` from the config → `[1280, 720]` when the model accepts it.
 *
 * The config keeps a default size as a string (one field instead of two), so the
 * benchmark form has to read it back; an unknown or unsupported size is null and
 * the caller falls back to the model's own default.
 */
export function sizeFrom(spec, key) {
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec(String(key ?? '').trim())
  if (!match) return null
  const width = Number(match[1])
  const height = Number(match[2])
  const ok = (spec?.sizes ?? []).some(([w, h]) => w === width && h === height)
  return ok ? [width, height] : null
}

/** Pixels for one official tier + ratio, mirrored from lib/caps.js. */
export function pixelsFor(spec, resolutionId, ratio) {
  const tier = (spec?.resolutions ?? []).find((entry) => entry.id === resolutionId)
  const pair = /^\s*(\d{1,2})\s*[:：]\s*(\d{1,2})\s*$/.exec(String(ratio ?? ''))
  if (!tier || !pair) return null
  const [rw, rh] = [Number(pair[1]), Number(pair[2])]
  if (!rw || !rh) return null
  const even = (n) => Math.max(2, Math.round(n / 2) * 2)
  if (spec.kind === 'image') {
    const long = tier.longEdge ?? tier.height
    return rw >= rh ? [even(long), even((long * rh) / rw)] : [even((long * rw) / rh), even(long)]
  }
  const short = tier.height
  return rw >= rh ? [even((short * rw) / rh), even(short)] : [even(short), even((short * rh) / rw)]
}

/** The model's official duration slider range; null for fixed-size models. */
export function durationRange(spec) {
  if (spec?.duration) {
    return { min: Number(spec.duration.min), max: Number(spec.duration.max), step: Number(spec.duration.step) || 1 }
  }
  const list = spec?.durations ?? []
  return list.length ? { min: list[0], max: list[list.length - 1], step: list.length > 1 ? list[1] - list[0] : 1 } : null
}

export function durationText(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `${value.toFixed(1)} 秒`
}

/** `24.6 MB` — what a batch delete freed, kept to one decimal above 10 MB. */
export function bytesText(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function badgeText(work) {
  const size = sizeText(work?.params?.width ?? 0, work?.params?.height ?? 0)
  if (!work) return size
  if (work.kind === 'video' || work.kind === 'film') {
    const duration = durationText(work.durationSec ?? work.params?.duration)
    return duration ? `${duration} · ${size}` : size
  }
  return size
}

const pad = (value) => String(value).padStart(2, '0')

export function dayText(iso) {
  const date = iso ? new Date(iso) : null
  if (!date || Number.isNaN(date.getTime())) return ''
  const now = new Date()
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay =
    date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth() && date.getDate() === now.getDate()
  if (sameDay) return `今天 ${clock}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${clock}`
  }
  return `${date.getMonth() + 1}月${date.getDate()}日 ${clock}`
}

export function secondsLeft(etaMs) {
  const seconds = Math.max(0, Math.round((Number(etaMs) || 0) / 1000))
  return seconds > 0 ? `还剩 ${seconds} 秒` : ''
}

// ------------------------------------------------------------ model helpers

/**
 * Mirrors `lib/caps.js` `reconcile` for the client: values the new model still
 * supports are kept, the rest fall back to that model's defaults, and rows the
 * model does not have come back absent.
 */
export function reconcile(model, current, caps) {
  const spec = caps?.[model]
  if (!spec) return current
  const defaults = {
    width: spec.defaults.size[0],
    height: spec.defaults.size[1],
    ...(spec.defaults.resolution ? { resolution: spec.defaults.resolution } : {}),
    ...(spec.defaults.ratio ? { ratio: spec.defaults.ratio } : {}),
    count: spec.defaults.count,
    watermark: spec.defaults.watermark,
    ...(spec.kind === 'image' ? { format: spec.defaults.format } : { duration: spec.defaults.duration }),
  }
  const next = { model }
  if (!(spec.resolutions ?? []).length) {
    delete next.resolution
    delete next.ratio
  }
  if ((spec.resolutions ?? []).length) {
    const keepResolution = spec.resolutions.some((entry) => entry.id === current?.resolution)
    next.resolution = keepResolution ? current.resolution : defaults.resolution
    const keepRatio = (spec.ratios ?? []).includes(current?.ratio)
    next.ratio = keepRatio ? current.ratio : defaults.ratio
    const pair = pixelsFor(spec, next.resolution, next.ratio) ?? spec.defaults.size
    next.width = pair[0]
    next.height = pair[1]
  } else {
    const keepsSize = (spec.sizes ?? []).some(
      ([w, h]) => w === Number(current?.width) && h === Number(current?.height),
    )
    next.width = keepsSize ? Number(current.width) : defaults.width
    next.height = keepsSize ? Number(current.height) : defaults.height
  }
  const min = spec.count?.min ?? 1
  const max = spec.count?.max ?? 1
  const count = Number(current?.count)
  next.count = Number.isInteger(count) && count >= min && count <= max ? count : defaults.count
  next.watermark = typeof current?.watermark === 'boolean' ? current.watermark : defaults.watermark

  if (spec.kind === 'image') {
    next.format = (spec.formats ?? []).includes(current?.format) ? current.format : defaults.format
    next.refs = Array.isArray(current?.refs) ? current.refs.filter(Boolean).slice(0, spec.refMax ?? 0) : []
  } else {
    const range = durationRange(spec)
    const duration = Number(current?.duration)
    next.duration = range && duration >= range.min && duration <= range.max ? duration : defaults.duration
    if (spec.firstFrame) next.firstFrame = current?.firstFrame ?? null
    if (spec.lastFrame) next.lastFrame = current?.lastFrame ?? null
  }
  if (spec.seed) next.seed = current?.seed ?? ''
  // Keep everything the capability table does not own (prompt, refs of other
  // kinds, in/out trims) so a model switch never wipes the form.
  const merged = { ...current, ...next }
  if (!(spec.resolutions ?? []).length) {
    delete merged.resolution
    delete merged.ratio
  }
  return merged
}

/**
 * A model switch starts from that model's lowest official tier, not the previous
 * model's values: opening the panel after a 4K run must not silently keep 4K.
 * Prompt, references and first frame survive because they describe the shot.
 */
export function resetForModel(model, current = {}, caps = {}) {
  const spec = caps?.[model]
  if (!spec) return { ...current, model }
  const resolution = spec.defaults.resolution
  const ratio = spec.defaults.ratio
  const pair = resolution && ratio ? pixelsFor(spec, resolution, ratio) : spec.defaults.size
  const next = {
    ...current,
    model,
    width: pair?.[0] ?? spec.defaults.size[0],
    height: pair?.[1] ?? spec.defaults.size[1],
    count: spec.defaults.count,
    watermark: spec.defaults.watermark,
    ...(spec.kind === 'image' ? { format: spec.defaults.format } : { duration: spec.defaults.duration }),
    seed: '',
    ...(spec.kind === 'image'
      ? { refs: Array.isArray(current?.refs) ? current.refs.filter(Boolean).slice(0, spec.refMax ?? 0) : [] }
      : {}),
    firstFrame: spec.firstFrame ? current?.firstFrame ?? null : null,
    lastFrame: spec.lastFrame ? current?.lastFrame ?? null : null,
  }
  if (resolution) next.resolution = resolution
  else delete next.resolution
  if (ratio) next.ratio = ratio
  else delete next.ratio
  return next
}

export function modelsOf(caps, kind) {
  return Object.entries(caps ?? {})
    .filter(([, spec]) => spec.kind === kind)
    .map(([id, spec]) => ({ id, ...spec }))
}

/**
 * Ids the endpoint itself reported in the last 拉取模型, or null while the panel
 * still shows the static table. A protocol switch resets it server-side, so
 * `null` means "nothing has been verified for this channel yet".
 */
export function servedIds(caps, kind) {
  if (caps?.source !== 'gateway') return null
  const ids = caps?.available?.[kind]
  return Array.isArray(ids) && ids.length ? ids : null
}

/**
 * Options for a model picker: the protocol table narrowed to what the endpoint
 * actually serves, so a channel that only runs Seedream cannot hand the user a
 * `gpt-image-1` it will reject. `keep` stays visible until 拉取 replaces it.
 */
export function shelfOptions(caps, kind, keep) {
  const list = modelsOf(caps?.models, kind)
  const served = servedIds(caps, kind)
  if (!served) return list
  const shown = list.filter((entry) => served.includes(entry.id))
  const kept = served.includes(keep) ? null : list.find((entry) => entry.id === keep)
  return kept ? [kept, ...shown] : shown
}

export const MESSAGE = {
  noKey: '还没有配置 API Key',
  emptyWorks: '还没有产出',
}
