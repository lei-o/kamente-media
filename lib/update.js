/**
 * Plugin self-update — manifest, download, verification, and the staged file.
 *
 * Installation itself is not this module's job: it hands a verified tarball to
 * the Host's plugin manager (`ctx.pluginManager`), which owns the profile files.
 * Everything here stays offline-safe and side-effect free:
 *
 *   read the manifest → compare versions → fetch the tarball → verify sha256
 *   → leave one verified file on disk.
 *
 * The manifest is plain static JSON (see docs/UPDATE.md §9), so the server side
 * is a directory, not a program. Nothing here executes a downloaded file.
 */
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pluginVersion } from './version.js'

const MANIFEST_CACHE_MS = 6 * 60 * 60 * 1000
const CHECK_TIMEOUT_MS = 8000
const DOWNLOAD_TIMEOUT_MS = 60000
const MAX_TARBALL_BYTES = 64 * 1024 * 1024
const PACKAGE_NAME = '@kamente/dsh-media-dev'

function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value ?? '').trim())
  if (!match) return null
  return {
    main: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  }
}

/** Semver comparison for the shapes we publish; `0` also means "uncomparable". */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (!a || !b) return 0
  for (let index = 0; index < 3; index += 1) {
    if (a.main[index] !== b.main[index]) return a.main[index] > b.main[index] ? 1 : -1
  }
  if (!a.pre.length && !b.pre.length) return 0
  if (!a.pre.length) return 1
  if (!b.pre.length) return -1
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index += 1) {
    const x = a.pre[index]
    const y = b.pre[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const numeric = /^\d+$/.test(x) && /^\d+$/.test(y)
    if (numeric) {
      const delta = Number(x) - Number(y)
      if (delta !== 0) return delta > 0 ? 1 : -1
      continue
    }
    if (/^\d+$/.test(x) !== /^\d+$/.test(y)) return /^\d+$/.test(x) ? -1 : 1
    if (x !== y) return x > y ? 1 : -1
  }
  return 0
}

/**
 * `updateURL` wins; otherwise the manifest is expected beside the gateway the
 * plugin already talks to, so one host serves generation and updates.
 */
export function manifestURL({ updateURL, baseURL }) {
  const explicit = String(updateURL ?? '').trim()
  if (explicit) return explicit
  try {
    return new URL('/media/update/update.json', String(baseURL ?? '').trim()).href
  } catch {
    return ''
  }
}

/**
 * Every manifest address to try, in order: the configured one, then the mirror.
 *
 * The published channel is GitHub Pages, which is reachable but not fast from
 * mainland China; the product's own domain is. With no explicit mirror the
 * gateway's own `/media/update/update.json` is used, so a host that serves
 * generation can also mirror updates without any extra setting. A check is one
 * small JSON, so trying the next address costs a single request and only happens
 * when the previous one failed.
 */
export function manifestURLs({ updateURL, mirrorURL, baseURL }) {
  const list = []
  const add = (value) => {
    const url = String(value ?? '').trim() || manifestURL({ updateURL: '', baseURL })
    if (url && !list.includes(url)) list.push(url)
  }
  add(updateURL)
  add(mirrorURL)
  return list
}

/** One code for the panel to word differently: timeout, server problem, unreachable. */
function failureCode(error) {
  if (error?.name === 'TimeoutError') return 'timeout'
  if (error?.code === 'bad-status' || error?.code === 'bad-manifest') return error.code
  return 'offline'
}

function failure(code, message, extra = {}) {
  return { ok: false, code, message, available: false, ...extra }
}

/**
 * 更新包只认 https：清单本身可以放在别处，但一旦落到「下载并交给宿主安装」，
 * 明文 http 就等于让链路上的任何一环换掉整包。本机回环地址例外——本地清单服务
 * 和测试都跑在 `http://127.0.0.1:端口` 上，它出不了这台机器。
 */
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])

function assertTarballURL(value) {
  let url
  try {
    url = new URL(value)
  } catch {
    throw new Error(`更新包地址不合法：${value}`)
  }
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
    latest: String(body.latest),
    publishedAt: body.publishedAt ?? null,
    notes: Array.isArray(body.notes?.zh) ? body.notes.zh.map(String) : [],
    // 先按清单地址解成绝对地址，再按绝对地址判协议：相对路径 `x.tgz` 继承的是
    // 清单自己的协议，所以这一步同时管住「清单是 http」和「清单里写死 http」。
    tarball: {
      url: assertTarballURL(new URL(tarball.url, source).href),
      sha256: String(tarball.sha256).toLowerCase(),
      size,
    },
  }
}

export function createUpdater({
  stateDir,
  baseURL = '',
  updateURL = '',
  mirrorURL = '',
  version = pluginVersion(),
  fetchImpl = (...args) => fetch(...args),
} = {}) {
  const cacheFile = path.join(stateDir, 'update.json')
  const downloadDir = path.join(stateDir, 'updates')

  let memo = null
  let checking = null
  let downloading = null

  const sources = () => manifestURLs({ updateURL, mirrorURL, baseURL })
  const stagedFile = (latest) => path.join(downloadDir, `kamente-dsh-media-dev-${latest}.tgz`)

  async function readCache() {
    try {
      const doc = JSON.parse(await fs.readFile(cacheFile, 'utf8'))
      return Number.isFinite(doc?.checkedAt) ? doc : null
    } catch {
      return null
    }
  }

  async function writeCache(value) {
    try {
      await fs.mkdir(stateDir, { recursive: true })
      const tmp = `${cacheFile}.tmp`
      await fs.writeFile(tmp, JSON.stringify(value, null, 2), 'utf8')
      await fs.rename(tmp, cacheFile)
    } catch {
      // The cache is an optimisation; a read-only state dir must still work.
    }
  }

  /**
   * 缓存目录里那份包，只有和**当前清单**对得上才算数：体积和 sha256 都要重算。
   *
   * 文件名只是 `kamente-dsh-media-dev-<版本>.tgz`，谁都能往这个目录里放一个同名
   * 文件，磁盘上的半截下载也一样长着这个名字。所以「存在」不构成信任——对不上就
   * 删掉（下次下载会重写），返回 null 让面板重新下，而不是把坏包交给宿主安装。
   */
  async function staged(manifest) {
    const file = stagedFile(manifest.latest)
    const expected = manifest.tarball
    const discard = async () => {
      await fs.rm(file, { force: true }).catch(() => {})
      return null
    }
    let info
    try {
      info = await fs.stat(file)
    } catch {
      return null
    }
    if (!info.isFile() || info.size !== expected.size) return discard()
    const buffer = await fs.readFile(file).catch(() => null)
    if (!buffer || buffer.length !== expected.size) return discard()
    if (createHash('sha256').update(buffer).digest('hex') !== expected.sha256) return discard()
    return file
  }

  async function assemble(url, manifest, checkedAt) {
    const difference = compareVersions(manifest.latest, version)
    // 已经是最新时不再翻本地 tgz：装完后那个包还躺在 updates/ 里，若照算 staged，
    // 标题栏会在「已是最新」时继续挂「有新版本 / 已就绪」。
    const file = difference > 0 ? await staged(manifest) : null
    return {
      ok: true,
      name: PACKAGE_NAME,
      current: version,
      // 磁盘上已装的版本：安装完、重开 DSH 之前它比 `current` 新。面板靠这两个
      // 值的差显示「待重启」，否则装好了还会一直挂着「有新版本」。
      installed: pluginVersion(),
      latest: manifest.latest,
      available: difference > 0,
      publishedAt: manifest.publishedAt,
      notes: manifest.notes,
      tarball: manifest.tarball,
      source: url,
      checkedAt,
      staged: file ? { file, version: manifest.latest } : null,
    }
  }

  async function fetchManifest(url) {
    const res = await fetchImpl(url, {
      headers: { accept: 'application/json', 'user-agent': `kamente-media/${version}` },
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    })
    if (!res.ok) {
      const error = new Error(res.status === 404 ? '更新清单不存在（404）' : `更新清单返回 HTTP ${res.status}`)
      error.code = 'bad-status'
      error.status = res.status
      throw error
    }
    try {
      return normalizeManifest(await res.json(), url)
    } catch (error) {
      // A broken manifest is a server-side problem, not an offline one, and the
      // panel wording differs — keep the two apart.
      error.code = 'bad-manifest'
      throw error
    }
  }

  /** Never throws: the panel renders "查不到" instead of breaking a tab. */
  async function check({ force = false } = {}) {
    const urls = sources()
    if (!urls.length) return failure('not-configured', '没有配置更新地址')

    if (!force && memo && Date.now() - Date.parse(memo.checkedAt) < MANIFEST_CACHE_MS) return memo

    if (!force) {
      const cached = await readCache()
      if (cached && Date.now() - cached.checkedAt < MANIFEST_CACHE_MS) {
        const cachedURL = urls.includes(cached.source) ? cached.source : urls[0]
        try {
          memo = await assemble(cachedURL, normalizeManifest(cached.manifest, cachedURL), new Date(cached.checkedAt).toISOString())
          return memo
        } catch {
          // A cache written by an older manifest shape is simply refetched.
        }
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
      return failure(failureCode(last), String(last?.message ?? last), {
        current: version,
        source: urls[0],
        tried,
        ...(memo ? { latest: memo.latest, staged: memo.staged } : {}),
      })
    })().finally(() => {
      checking = null
    })
    return checking
  }

  /** Download + verify, twice over: declared size and sha256 must both match. */
  async function download() {
    if (downloading) return downloading
    downloading = (async () => {
      const state = await check({})
      if (!state.ok) throw Object.assign(new Error(state.message), { code: state.code })
      if (!state.available) throw Object.assign(new Error(`已经是最新版本（${version}）`), { code: 'no_update' })

      const target = stagedFile(state.latest)
      await fs.mkdir(downloadDir, { recursive: true })
      const res = await fetchImpl(state.tarball.url, {
        headers: { accept: 'application/gzip, application/octet-stream', 'user-agent': `kamente-media/${version}` },
        signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      })
      if (!res.ok) throw Object.assign(new Error(`下载失败：HTTP ${res.status}`), { code: 'download-failed' })

      const buffer = Buffer.from(await res.arrayBuffer())
      if (buffer.length !== state.tarball.size) {
        throw Object.assign(new Error(`包体积不符：期望 ${state.tarball.size}，实际 ${buffer.length}`), { code: 'bad_size' })
      }
      const sha256 = createHash('sha256').update(buffer).digest('hex')
      if (sha256 !== state.tarball.sha256) {
        throw Object.assign(new Error(`sha256 不符：期望 ${state.tarball.sha256.slice(0, 12)}…，实际 ${sha256.slice(0, 12)}…`), {
          code: 'bad_checksum',
        })
      }

      const tmp = `${target}.part`
      await fs.writeFile(tmp, buffer)
      await fs.rename(tmp, target)
      memo = { ...state, staged: { file: target, version: state.latest } }
      return {
        ok: true,
        version: state.latest,
        file: target,
        sha256,
        size: buffer.length,
        installCommand: `plugin_manager install_bundle target=file:${target}`,
      }
    })()
    try {
      return await downloading
    } finally {
      downloading = null
    }
  }

  /**
   * The staged tarball for the newest manifest version, or why there is none.
   *
   * The panel's one-click install asks for this instead of re-deriving the file
   * name: `staged()` recomputes size and sha256 against the manifest on every
   * call, so only a file that still matches the manifest reaches the installer.
   */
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
