import path from 'node:path'
import { readdir } from 'node:fs/promises'
import { createLock, ensureDir, fileExists, mimeOf, readJsonFile, removeFile, writeJsonAtomic } from './util.js'

const DEFAULT_FOLDER = '未分组'

/**
 * `works.json` — every produced file, one record per generation (DEV-SPEC M6).
 * Files live under `<outputDir>/<yyyyMMdd>/<workId>/`; records keep relative
 * paths so the folder can be moved or synced.
 */
export class WorksStore {
  constructor({ root, token = '' }) {
    this.root = root
    this.file = path.join(root, 'works.json')
    this.token = token
    this.data = { version: 1, items: [], folders: [] }
    this.lock = createLock()
    this.ready = false
  }

  setToken(token) {
    this.token = token
  }

  async init() {
    await ensureDir(this.root)
    const loaded = await readJsonFile(this.file, null)
    if (loaded && Array.isArray(loaded.items)) {
      this.data = {
        version: 1,
        items: loaded.items.map((item) => normalizeWork(item)),
        folders: Array.isArray(loaded.folders) ? loaded.folders.filter((f) => typeof f === 'string') : [],
      }
    }
    this.ready = true
    await this.reconcile()
    return this
  }

  abs(rel) {
    return path.resolve(this.root, String(rel ?? ''))
  }

  rel(absPath) {
    return path.relative(this.root, path.resolve(absPath)).split(path.sep).join('/')
  }

  /** Attach fresh signed URLs — tokens rotate when the service restarts. */
  decorate(work) {
    if (!work) return work
    const token = this.token ? `&t=${encodeURIComponent(this.token)}` : ''
    const files = (work.files ?? []).map((file) => {
      const query = `/api/file?path=${encodeURIComponent(file.rel)}${token}`
      return {
        ...file,
        name: file.name ?? path.basename(file.rel),
        mime: file.mime ?? mimeOf(file.rel),
        url: query,
        downloadUrl: `${query}&download=1`,
      }
    })
    const poster = work.poster
      ? {
          ...work.poster,
          url: `/api/file?path=${encodeURIComponent(work.poster.rel)}${token}`,
        }
      : files.find((file) => file.role === 'poster') ?? (work.kind === 'image' ? files[0] ?? null : null)
    return { ...work, files, poster }
  }

  save() {
    return this.lock(async () => {
      await writeJsonAtomic(this.file, {
        version: 1,
        folders: this.data.folders,
        items: this.data.items,
      })
    })
  }

  async all() {
    return this.data.items
  }

  async get(id) {
    return this.data.items.find((item) => item.id === id) ?? null
  }

  async add(work) {
    const record = normalizeWork(work)
    this.data.items.unshift(record)
    await this.save()
    return record
  }

  async update(id, patch) {
    const item = this.data.items.find((entry) => entry.id === id)
    if (!item) return null
    Object.assign(item, patch, { updatedAt: new Date().toISOString() })
    await this.save()
    return item
  }

  async has(id) {
    return this.data.items.some((item) => item.id === id)
  }

  /**
   * 启动时只做一致性校验：记录在、文件不在 → missing；文件在、记录不在 → 不动。
   * Nothing is ever deleted on a timer (DEV-SPEC M6).
   */
  async reconcile() {
    let changed = false
    for (const item of this.data.items) {
      const mains = (item.files ?? []).filter((file) => file.role !== 'subtitle' && file.role !== 'poster')
      if (mains.length === 0) continue
      const present = await Promise.all(mains.map((file) => fileExists(this.abs(file.rel))))
      const allGone = present.every((ok) => !ok)
      if (allGone && item.status !== 'missing' && item.status !== 'failed') {
        item.status = 'missing'
        item.updatedAt = new Date().toISOString()
        changed = true
      }
    }
    if (changed) await this.save()
    return changed
  }

  async list({ kind, q, cursor, limit } = {}) {
    const size = Math.min(60, Math.max(1, Number(limit) || 24))
    let items = this.data.items
    if (kind === 'image' || kind === 'video') items = items.filter((item) => item.kind === kind)
    else if (kind === 'film') items = items.filter((item) => item.kind === 'film')
    const needle = String(q ?? '').trim().toLowerCase()
    if (needle) {
      items = items.filter((item) =>
        `${item.prompt ?? ''} ${item.model ?? ''}`.toLowerCase().includes(needle),
      )
    }
    const start = cursor ? Number(cursor) || 0 : 0
    const page = items.slice(start, start + size)
    const next = start + page.length
    return { items: page, nextCursor: next < items.length ? String(next) : null, total: items.length }
  }

  async removeFiles(id) {
    const item = await this.get(id)
    if (!item) return null
    for (const file of item.files ?? []) {
      await removeFile(this.abs(file.rel))
    }
    item.status = 'missing'
    item.updatedAt = new Date().toISOString()
    await this.save()
    return item
  }

  async removeRecord(id) {
    const index = this.data.items.findIndex((item) => item.id === id)
    if (index === -1) return null
    const [item] = this.data.items.splice(index, 1)
    await this.save()
    return item
  }

  /** `mode`: record | files | both */
  async remove(id, mode = 'record') {
    if (mode === 'files') return this.removeFiles(id)
    if (mode === 'both') {
      const removed = await this.removeFiles(id)
      await this.removeRecord(id)
      return removed
    }
    return this.removeRecord(id)
  }

  /**
   * 批量删除，语义与 remove() 一致，但只写一次 works.json。
   *
   * 面板的多选删除走这条：一百个作品就是一百个文件加一次落盘，而不是一百次
   * 全量 JSON 重写。返回真正删掉的 id、找不到的 id 和释放的字节数——弹窗
   * 之后用户要知道"删了几个、腾了多少地方"。
   */
  async removeMany(ids, mode = 'both') {
    const wanted = new Set((ids ?? []).map((id) => String(id)).filter(Boolean))
    const removed = []
    const unknown = []
    let bytes = 0
    if (!wanted.size) return { removed, unknown, bytes }
    const next = []
    for (const item of this.data.items) {
      if (!wanted.has(item.id)) {
        next.push(item)
        continue
      }
      wanted.delete(item.id)
      if (mode !== 'record') {
        for (const file of item.files ?? []) {
          await removeFile(this.abs(file.rel))
          bytes += Number(file.bytes) || 0
        }
      }
      removed.push(item.id)
      if (mode === 'files') {
        // 文件没了、记录留着并标为缺失，和单条删除的 `files` 完全一样。
        item.status = 'missing'
        item.files = []
        item.updatedAt = new Date().toISOString()
        next.push(item)
      }
    }
    for (const id of wanted) unknown.push(id)
    if (mode !== 'files') this.data.items = next
    await this.save()
    return { removed, unknown, bytes }
  }

  folders() {
    return [DEFAULT_FOLDER, ...this.data.folders.filter((name) => name && name !== DEFAULT_FOLDER)]
  }

  async addFolder(name) {
    const value = String(name ?? '').trim()
    if (!value) return this.folders()
    if (value !== DEFAULT_FOLDER && !this.data.folders.includes(value)) {
      this.data.folders.push(value)
      await this.save()
    }
    return this.folders()
  }

  async removeFolder(name) {
    this.data.folders = this.data.folders.filter((folder) => folder !== name)
    for (const item of this.data.items) {
      if (item.folder === name) item.folder = null
    }
    await this.save()
    return this.folders()
  }

  async favorite(id, { favorite, folder } = {}) {
    const item = await this.get(id)
    if (!item) return null
    item.favorite = favorite === undefined ? !item.favorite : Boolean(favorite)
    if (folder !== undefined) {
      item.folder = folder || null
      if (item.folder && item.folder !== DEFAULT_FOLDER && !this.data.folders.includes(item.folder)) {
        this.data.folders.push(item.folder)
      }
    }
    if (item.favorite && !item.folder) item.folder = DEFAULT_FOLDER
    item.updatedAt = new Date().toISOString()
    await this.save()
    return item
  }

  async favorites({ kind, folder } = {}) {
    let items = this.data.items.filter((item) => item.favorite)
    if (kind === 'video') items = items.filter((item) => item.kind === 'video' || item.kind === 'film')
    if (kind === 'prompt') items = items.filter((item) => item.kind === 'image')
    if (folder && folder !== '全部') {
      items = items.filter((item) => (item.folder ?? DEFAULT_FOLDER) === folder)
    }
    return items
  }

  /** Every subdirectory currently holding files — used by the orphan sweep. */
  async dayDirs() {
    try {
      const entries = await readdir(this.root, { withFileTypes: true })
      return entries.filter((entry) => entry.isDirectory() && /^\d{8}$/.test(entry.name)).map((entry) => entry.name)
    } catch {
      return []
    }
  }
}

export function normalizeWork(raw = {}) {
  const now = new Date().toISOString()
  const params = raw.params ?? {}
  return {
    id: raw.id,
    kind: raw.kind ?? 'image',
    status: raw.status ?? 'succeeded',
    source: raw.source ?? 'bench',
    prompt: raw.prompt ?? '',
    model: raw.model ?? null,
    params: {
      width: Number(params.width) || 0,
      height: Number(params.height) || 0,
      ...(params.resolution ? { resolution: String(params.resolution) } : {}),
      ...(params.ratio ? { ratio: String(params.ratio) } : {}),
      count: Number(params.count) || 1,
      ...(params.duration ? { duration: Number(params.duration) } : {}),
      ...(params.format ? { format: params.format } : {}),
      ...(params.seed !== undefined && params.seed !== null ? { seed: Number(params.seed) } : {}),
      ...(params.watermark !== undefined ? { watermark: Boolean(params.watermark) } : {}),
    },
    files: Array.isArray(raw.files) ? raw.files.map((file) => ({ ...file, rel: String(file.rel ?? '').replaceAll('\\', '/') })) : [],
    poster: raw.poster ?? null,
    durationSec: raw.durationSec ?? (params.duration ? Number(params.duration) : null),
    remoteUrl: raw.remoteUrl ?? null,
    // sha256 of the DSH attachment a 从对话导入 work came from — the dedupe key.
    importRef: raw.importRef ?? null,
    error: raw.error ?? null,
    clips: Array.isArray(raw.clips) ? raw.clips : undefined,
    favorite: raw.favorite === true,
    folder: raw.folder ?? null,
    createdAt: raw.createdAt ?? now,
    updatedAt: raw.updatedAt ?? now,
  }
}

export { DEFAULT_FOLDER }
