// One HTTP client for the local Kmedia service, plus the small shared formatters.
export function createApi({ baseUrl = '/kamente-media/api', token = '' } = {}) {
  const send = async (path, { method = 'GET', body, timeoutMs = 120000, auth = method !== 'GET' } = {}) => {
    const headers = { 'content-type': 'application/json' }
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
  const query = (values) => {
    const params = new URLSearchParams()
    for (const [key, value] of Object.entries(values)) {
      if (value !== undefined && value !== null && value !== '') params.set(key, String(value))
    }
    const text = params.toString()
    return text ? `?${text}` : ''
  }
  const post = (path, body = {}, timeoutMs = 120000) => send(path, { method: 'POST', body, timeoutMs })
  return {
    baseUrl,
    token,
    health: () => send('/health', { timeoutMs: 5000 }),
    config: () => send('/config'),
    revealKey: () => send('/config/key', { auth: true, timeoutMs: 10000 }),
    saveConfig: (patch) => post('/config', patch),
    test: (payload) => post('/test', payload, 30000),
    caps: () => send('/caps'),
    refreshCaps: () => post('/caps/refresh'),
    ideas: () => send('/ideas'),
    ffmpeg: () => send('/ffmpeg'),
    installFfmpeg: (body = {}) => post('/ffmpeg/install', body, 30000),
    checkUpdate: (force = false) => send(`/update/check${force ? '?force=1' : ''}`, { timeoutMs: 20000 }),
    downloadUpdate: () => post('/update/download', {}, 120000),
    installUpdate: () => post('/update/install', {}, 60000),
    updateStatus: () => send('/update/status', { timeoutMs: 10000 }),
    revealOutput: () => post('/output/reveal'),
    deleteOutputDir: () => post('/output/delete', {}, 120000),
    generate: (payload) => post('/generate', payload),
    renderFilm: (payload) => post('/films', payload),
    tasks: (since) => send(`/tasks${query({ since })}`),
    task: (id) => send(`/tasks/${encodeURIComponent(id)}`),
    cancel: (id) => send(`/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    works: (params = {}) => send(`/works${query(params)}`),
    work: (id) => send(`/works/${encodeURIComponent(id)}`),
    deleteWork: (id, mode = 'record') => send(`/works/${encodeURIComponent(id)}${query({ mode })}`, { method: 'DELETE' }),
    deleteWorks: (ids, mode = 'both') => post('/works/delete', { ids, mode }, 180000),
    favorite: (id, payload) => post(`/works/${encodeURIComponent(id)}/favorite`, payload),
    favorites: ({ kind, folder } = {}) => send(`/favorites${query({ kind, folder })}`),
    createFolder: (name) => post('/favorites/folders', { name }),
    importCandidates: ({ hours = 6, limit = 60 } = {}) => send(`/import/candidates${query({ hours, limit })}`, { timeoutMs: 30000 }),
    importShas: (shas) => post('/import', { shas }, 180000),
  }
}

export const sizeText = (width, height) => (width && height ? `${width}×${height}` : '尺寸未知')

export function bytesText(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value <= 0) return ''
  if (value < 1024) return `${Math.round(value)} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(0)} KB`
  if (value < 1024 * 1024 * 1024) return `${(value / 1024 / 1024).toFixed(value < 10 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function durationText(seconds) {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return ''
  return `${Number.isInteger(value) ? value : value.toFixed(1)} 秒`
}

export function badgeText(work) {
  const size = sizeText(work?.params?.width, work?.params?.height)
  if (work && (work.kind === 'video' || work.kind === 'film')) {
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
  if (date.toDateString() === now.toDateString()) return `今天 ${clock}`
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (date.toDateString() === yesterday.toDateString()) return `昨天 ${clock}`
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日 ${clock}`
}

export function secondsLeft(etaMs) {
  const seconds = Math.max(0, Math.round((Number(etaMs) || 0) / 1000))
  return seconds > 0 ? `预计还剩 ${seconds} 秒` : ''
}

export const isPlayable = (work) => work?.kind === 'video' || work?.kind === 'film'
export const mainFile = (work) => (work?.files ?? []).find((file) => file.role === 'main') ?? work?.files?.[0] ?? null
export const mainFiles = (work) => {
  const files = (work?.files ?? []).filter((file) => file.role === 'main')
  return files.length ? files : [mainFile(work)].filter(Boolean)
}
export function posterUrl(work) {
  if (!work) return ''
  if (work.poster?.url) return work.poster.url
  const poster = (work.files ?? []).find((file) => file.role === 'poster' && String(file.mime ?? '').startsWith('image/'))
  if (poster?.url) return poster.url
  return work.kind === 'image' ? mainFile(work)?.url ?? '' : ''
}

export function ratioFromSize(width, height) {
  let a = Math.abs(Math.round(Number(width) || 0))
  let b = Math.abs(Math.round(Number(height) || 0))
  if (!a || !b) return null
  const gcd = (x, y) => (y ? gcd(y, x % y) : x)
  const divisor = gcd(a, b)
  return `${a / divisor}:${b / divisor}`
}

/** Pixels for one official tier + aspect ratio; mirrors the service's calculation. */
export function pixelsFor(spec, tierId, ratio) {
  const tier = (spec?.resolutions ?? []).find((entry) => entry.id === tierId)
  const parts = /^\s*(\d{1,2})\s*[:：]\s*(\d{1,2})\s*$/.exec(String(ratio ?? ''))
  if (!tier || !parts) return null
  const rw = Number(parts[1])
  const rh = Number(parts[2])
  const even = (value) => Math.max(2, Math.round(value / 2) * 2)
  if (!rw || !rh) return null
  if (spec.kind === 'video' && tier.sizes?.[ratio]) return [...tier.sizes[ratio]]
  if (spec.kind === 'image') {
    const long = tier.longEdge ?? tier.height
    return rw >= rh ? [even(long), even((long * rh) / rw)] : [even((long * rw) / rh), even(long)]
  }
  const short = tier.height
  return rw >= rh ? [even((short * rw) / rh), even(short)] : [even(short), even((short * rh) / rw)]
}

export function defaultPair(spec, tier = spec?.defaults?.resolution, ratio = spec?.defaults?.ratio) {
  return pixelsFor(spec, tier, ratio) ?? spec?.defaults?.size ?? [1024, 1024]
}

export function durationRange(spec) {
  if (spec?.duration) return { min: Number(spec.duration.min), max: Number(spec.duration.max), step: Number(spec.duration.step) || 1 }
  const list = spec?.durations ?? []
  return list.length ? { min: list[0], max: list[list.length - 1], step: list.length > 1 ? list[1] - list[0] : 1 } : null
}

export function modelsOf(caps, kind) {
  return Object.entries(caps ?? {})
    .filter(([, spec]) => spec.kind === kind)
    .map(([id, spec]) => ({ id, ...spec }))
}

/** Endpoint-confirmed model ids, or null while the static capability table is authoritative. */
export function servedIds(caps, kind) {
  if (caps?.source !== 'gateway') return null
  const ids = caps?.available?.[kind]
  return Array.isArray(ids) && ids.length ? ids : null
}

export function shelfOptions(caps, kind, keep) {
  const list = modelsOf(caps?.models, kind)
  const served = servedIds(caps, kind)
  if (!served) return list
  const shown = list.filter((entry) => served.includes(entry.id))
  const kept = served.includes(keep) ? null : list.find((entry) => entry.id === keep)
  return kept ? [kept, ...shown] : shown
}
