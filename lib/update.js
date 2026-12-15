import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pluginVersion } from './version.js'

const MANIFEST_CACHE_MS = 6 * 60 * 60 * 1000
const CHECK_TIMEOUT_MS = 8000
const DOWNLOAD_TIMEOUT_MS = 60000
const MAX_TARBALL_BYTES = 64 * 1024 * 1024
const PACKAGE_NAME = '@kamente/dsh-media-dev'
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value ?? '').trim())
  return match ? { main: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].split('.') : [] } : null
}

/** Semver comparison for the shapes we publish; 0 also means uncomparable. */
export function compareVersions(left, right) {
  const [a, b] = [parseVersion(left), parseVersion(right)]
  if (!a || !b) return 0
  for (let i = 0; i < 3; i += 1) if (a.main[i] !== b.main[i]) return a.main[i] > b.main[i] ? 1 : -1
  if (!a.pre.length || !b.pre.length) return a.pre.length === b.pre.length ? 0 : a.pre.length ? -1 : 1
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const [x, y] = [a.pre[i], b.pre[i]]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const nx = /^\d+$/.test(x)
    const ny = /^\d+$/.test(y)
    if (nx && ny) { if (Number(x) !== Number(y)) return Number(x) > Number(y) ? 1 : -1; continue }
    if (nx !== ny) return nx ? -1 : 1
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

export function manifestURL({ updateURL, baseURL }) {
  const explicit = String(updateURL ?? '').trim()
  if (explicit) return explicit
  try {
    return new URL('/media/update/update.json', String(baseURL ?? '').trim()).href
  } catch { return '' }
}

export function manifestURLs({ updateURL, mirrorURL, baseURL }) {
  const list = []
  for (const value of [updateURL, mirrorURL]) {
    const url = String(value ?? '').trim() || manifestURL({ updateURL: '', baseURL })
    if (url && !list.includes(url)) list.push(url)
  }
  return list
}

const failureCode = (error) =>
  error?.name === 'TimeoutError' ? 'timeout' : ['bad-status', 'bad-manifest'].includes(error?.code) ? error.code : 'offline'
const failure = (code, message, extra = {}) => ({ ok: false, code, message, available: false, ...extra })

function assertTarballURL(value) {
  let url
  try { url = new URL(value) } catch { throw new Error(`更新包地址不合法：${value}`) }
  if (url.protocol === 'https:') return url.href
  if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname.toLowerCase())) return url.href
  throw new Error(`更新包必须走 https（本机地址除外）：${url.href}`)
}

function normalizeManifest(body, source) {
  if (!body || typeof body !== 'object') throw new Error('清单不是 JSON 对象')
  if (body.schema !== undefined && body.schema !== 1) throw new Error(`不认识的清单版本 ${body.schema}`)
  if (body.name && body.name !== PACKAGE_NAME) throw new Error(`清单属于 ${body.name}`)
  if (!parseVersion(body.latest)) throw new Error(`latest 不是版本号：${body.latest}`)
  const tarball = body.tarball
  if (!tarball || typeof tarball.url !== 'string' || !tarball.url.trim()) throw new Error('清单缺少 tarball.url')
  if (!/^[0-9a-f]{64}$/i.test(String(tarball.sha256 ?? ''))) throw new Error('清单缺少合法的 sha256')
  const size = Number(tarball.size)
  if (!Number.isFinite(size) || size <= 0) throw new Error('清单缺少合法的 size')
  if (size > MAX_TARBALL_BYTES) throw new Error(`包体积 ${size} 超过上限`)
  return {
    latest: String(body.latest), publishedAt: body.publishedAt ?? null,
    notes: Array.isArray(body.notes?.zh) ? body.notes.zh.map(String) : [],
    tarball: {
      url: assertTarballURL(new URL(tarball.url, source).href), sha256: String(tarball.sha256).toLowerCase(), size,
    },
  }
}

export function createUpdater({ stateDir, baseURL = '', updateURL = '', mirrorURL = '', version = pluginVersion(), fetchImpl = (...args) => fetch(...args) } = {}) {
  const cacheFile = path.join(stateDir, 'update.json')
  const downloadDir = path.join(stateDir, 'updates')
  let memo = null
  let checking = null
  let downloading = null

  const sources = () => manifestURLs({ updateURL, mirrorURL, baseURL })
  const stagedFile = (latest) => path.join(downloadDir, `kamente-dsh-media-dev-${latest}.tgz`)

  async function readCache() {
    const doc = await fs.readFile(cacheFile, 'utf8').then((text) => { try { return JSON.parse(text) } catch { return null } }, () => null)
    return Number.isFinite(doc?.checkedAt) ? doc : null
  }

  async function writeCache(value) {
    try {
      await fs.mkdir(stateDir, { recursive: true })
      const tmp = `${cacheFile}.tmp`; await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
      await fs.rename(tmp, cacheFile)
    } catch { /* caching is optional; a read-only state dir must still work */ }
  }

  async function staged(manifest) {
    const file = stagedFile(manifest.latest), expected = manifest.tarball
    const discard = async () => (await fs.rm(file, { force: true }).catch(() => {}), null)
    const info = await fs.stat(file).catch(() => null); if (!info) return null
    if (!info.isFile() || info.size !== expected.size) return discard()
    const buffer = await fs.readFile(file).catch(() => null)
    if (!buffer || buffer.length !== expected.size) return discard()
    if (createHash('sha256').update(buffer).digest('hex') !== expected.sha256) return discard()
    return file
  }

  async function assemble(url, manifest, checkedAt) {
    const difference = compareVersions(manifest.latest, version)
    const file = difference > 0 ? await staged(manifest) : null
    return {
      ok: true, name: PACKAGE_NAME, current: version, installed: pluginVersion(), latest: manifest.latest, available: difference > 0, publishedAt: manifest.publishedAt, notes: manifest.notes, tarball: manifest.tarball, source: url, checkedAt, staged: file ? { file, version: manifest.latest } : null,
    }
  }

  async function fetchManifest(url) {
    const res = await fetchImpl(url, {
      headers: { accept: 'application/json', 'user-agent': `kamente-media/${version}` }, signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!res.ok) {
      const error = new Error(res.status === 404 ? '更新清单不存在（404）' : `更新清单返回 HTTP ${res.status}`)
      error.code = 'bad-status'; error.status = res.status
      throw error
    }
    try { return normalizeManifest(await res.json(), url) } catch (error) { error.code = 'bad-manifest'; throw error }
  }

  async function check({ force = false } = {}) {
    const urls = sources()
    if (!urls.length) return failure('not-configured', '没有配置更新地址')
    if (!force && memo && Date.now() - Date.parse(memo.checkedAt) < MANIFEST_CACHE_MS) return memo

    if (!force) {
      const cached = await readCache()
      if (cached && Date.now() - cached.checkedAt < MANIFEST_CACHE_MS) {
        const cachedURL = urls.includes(cached.source) ? cached.source : urls[0]
        try { memo = await assemble(cachedURL, normalizeManifest(cached.manifest, cachedURL), new Date(cached.checkedAt).toISOString()); return memo }
        catch { /* an older cache shape is simply refetched */ }
      }
    }

    if (checking) return checking
    checking = (async () => {
      const tried = []
      let last = null
      for (const url of urls) {
        try {
          const manifest = await fetchManifest(url)
          const result = await assemble(url, manifest, new Date().toISOString())
          memo = result
          await writeCache({ checkedAt: Date.now(), manifest, source: url })
          return result
        } catch (error) {
          last = error
          tried.push({ source: url, code: failureCode(error), message: String(error?.message ?? error) })
        }
      }
      return failure(failureCode(last), String(last?.message ?? last), { current: version, source: urls[0], tried, ...(memo ? { latest: memo.latest, staged: memo.staged } : {}) })
    })().finally(() => { checking = null })
    return checking
  }

  async function download() {
    if (downloading) return downloading
    downloading = (async () => {
      const state = await check({})
      if (!state.ok) throw Object.assign(new Error(state.message), { code: state.code })
      if (!state.available) throw Object.assign(new Error(`已经是最新版本（${version}）`), { code: 'no_update' })
      const target = stagedFile(state.latest)
      await fs.mkdir(downloadDir, { recursive: true })
      const res = await fetchImpl(state.tarball.url, { headers: { accept: 'application/gzip, application/octet-stream', 'user-agent': `kamente-media/${version}` }, signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
      if (!res.ok) throw Object.assign(new Error(`下载失败：HTTP ${res.status}`), { code: 'download-failed' })
      const buffer = Buffer.from(await res.arrayBuffer())
      if (buffer.length !== state.tarball.size) throw Object.assign(new Error(`包体积不符：期望 ${state.tarball.size}，实际 ${buffer.length}`), { code: 'bad_size' })
      const sha256 = createHash('sha256').update(buffer).digest('hex')
      if (sha256 !== state.tarball.sha256) throw Object.assign(new Error(`sha256 不符：期望 ${state.tarball.sha256.slice(0, 12)}…，实际 ${sha256.slice(0, 12)}…`), { code: 'bad_checksum' })
      const tmp = `${target}.part`; await fs.writeFile(tmp, buffer)
      await fs.rename(tmp, target)
      memo = { ...state, staged: { file: target, version: state.latest } }
      return { ok: true, version: state.latest, file: target, sha256, size: buffer.length, installCommand: `plugin_manager install_bundle target=file:${target}` }
    })()
    try { return await downloading } finally { downloading = null }
  }

  async function stagedForInstall() {
    const state = await check({})
    if (!state.ok) return { ok: false, code: state.code, message: state.message }
    if (!state.available && !state.staged) return { ok: false, code: 'no_update', message: `已经是最新版本（${version}）` }
    const file = await staged(state)
    if (!file) return { ok: false, code: 'not-staged', message: `v${state.latest} 还没有下载到本机` }
    return { ok: true, file, version: state.latest }
  }

  return { check, download, stagedForInstall, manifestURL: () => sources()[0] ?? '', manifestURLs: sources, version }
}
