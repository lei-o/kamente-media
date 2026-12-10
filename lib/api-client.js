/**
 * One HTTP client for the local service. The tools and the DSH panel both go
 * through it, so every surface sees exactly the same state (DEV-SPEC M7).
 */

export class ApiError extends Error {
  constructor(message, { status = 0, code = 'internal', field = null, allowed = null } = {}) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.field = field
    this.allowed = allowed
  }
}

export class ApiClient {
  constructor({ baseUrl, token, timeoutMs = 30000 }) {
    this.baseUrl = String(baseUrl ?? '').replace(/\/+$/, '')
    this.token = token ?? ''
    this.timeoutMs = timeoutMs
  }

  async request(pathname, { method = 'GET', body, timeoutMs } = {}) {
    const headers = { 'content-type': 'application/json' }
    if (method !== 'GET') headers['x-kamente-token'] = this.token
    let res
    try {
      res = await fetch(`${this.baseUrl}${pathname}`, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
      })
    } catch (error) {
      throw new ApiError(`本地服务没有响应：${String(error?.message ?? error)}`, { status: 0, code: 'internal' })
    }
    const text = await res.text()
    let data = null
    try {
      data = text ? JSON.parse(text) : null
    } catch {
      data = { raw: text }
    }
    if (!res.ok) {
      throw new ApiError(data?.message ?? `HTTP ${res.status}`, {
        status: res.status,
        code: data?.code ?? 'internal',
        field: data?.field ?? null,
        allowed: data?.allowed ?? null,
      })
    }
    return data
  }

  health() {
    return this.request('/health', { timeoutMs: 4000 })
  }

  config() {
    return this.request('/api/config')
  }

  setConfig(patch) {
    return this.request('/api/config', { method: 'POST', body: patch })
  }

  test(payload = {}) {
    return this.request('/api/test', { method: 'POST', body: payload })
  }

  caps() {
    return this.request('/api/caps')
  }

  refreshCaps() {
    return this.request('/api/caps/refresh', { method: 'POST', body: {} })
  }

  ideas() {
    return this.request('/api/ideas')
  }

  generate(payload) {
    return this.request('/api/generate', { method: 'POST', body: payload })
  }

  render(payload) {
    return this.request('/api/films', { method: 'POST', body: payload })
  }

  tasks(since) {
    return this.request(`/api/tasks${since ? `?since=${since}` : ''}`)
  }

  task(id) {
    return this.request(`/api/tasks/${encodeURIComponent(id)}`)
  }

  cancel(id) {
    return this.request(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  works({ kind, q, cursor, limit } = {}) {
    const query = new URLSearchParams()
    if (kind) query.set('kind', kind)
    if (q) query.set('q', q)
    if (cursor) query.set('cursor', cursor)
    if (limit) query.set('limit', String(limit))
    const suffix = query.toString()
    return this.request(`/api/works${suffix ? `?${suffix}` : ''}`)
  }

  work(id) {
    return this.request(`/api/works/${encodeURIComponent(id)}`)
  }

  deleteWork(id, mode = 'record') {
    return this.request(`/api/works/${encodeURIComponent(id)}?mode=${mode}`, { method: 'DELETE' })
  }

  favorite(id, payload) {
    return this.request(`/api/works/${encodeURIComponent(id)}/favorite`, { method: 'POST', body: payload })
  }

  favorites({ kind, folder } = {}) {
    const query = new URLSearchParams()
    if (kind) query.set('kind', kind)
    if (folder) query.set('folder', folder)
    const suffix = query.toString()
    return this.request(`/api/favorites${suffix ? `?${suffix}` : ''}`)
  }

  /** Poll one task until it reaches a final phase. */
  async waitTask(id, { timeoutMs = 600000, intervalMs = 1000 } = {}) {
    const deadline = Date.now() + timeoutMs
    let last = null
    while (Date.now() < deadline) {
      last = (await this.task(id)).task
      if (['done', 'failed', 'cancelled', 'interrupted'].includes(last.phase)) return last
      await new Promise((resolve) => setTimeout(resolve, intervalMs))
    }
    return last ?? (await this.task(id)).task
  }

  async download(url, dest) {
    const { writeFile, mkdir } = await import('node:fs/promises')
    const path = await import('node:path')
    const res = await fetch(url, { signal: AbortSignal.timeout(300000) })
    if (!res.ok) throw new ApiError(`下载失败：HTTP ${res.status}`, { status: res.status })
    const buf = Buffer.from(await res.arrayBuffer())
    const target = path.resolve(dest)
    await mkdir(path.dirname(target), { recursive: true })
    await writeFile(target, buf)
    return { path: target, bytes: buf.length }
  }

  /** Absolute local path of one file of a work, downloaded if needed. */
  async materialize(work, { index = 0, dir } = {}) {
    const file = work.files?.[index]
    if (!file) throw new ApiError(`作品 ${work.id} 没有文件`, { status: 404, code: 'not_found' })
    if (dir) {
      const path = await import('node:path')
      const target = path.join(dir, path.basename(file.rel))
      return this.download(`${this.baseUrl}${file.url}`, target)
    }
    return { path: `${this.baseUrl}${file.url}`, url: `${this.baseUrl}${file.url}` }
  }
}
