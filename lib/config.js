import path from 'node:path'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { capsOf, defaultModel, defaultSizeKey } from './caps.js'
import { ensureDir, fileExists, readJsonFile, removeFile, writeJsonAtomic } from './util.js'

/** One config shape for the DSH plugin and the standalone service. */
export const DEFAULT_CONFIG = {
  protocol: 'kamente', baseURL: 'https://www.kamente.com/api/v3', imageModel: 'doubao-seedream-5.5',
  videoModel: 'doubao-seedance-2.5', outputDir: 'kamente-output', ffmpegPath: '', maxConcurrent: 4,
  paramStyle: 'top', port: 47321, defaultImageCount: 4, defaultVideoCount: 1,
  defaultImageSize: '1280x720', defaultVideoSize: '1920x1080', watermark: false,
  showImagePill: false, showVideoPill: false,
}

export const OPENAI_BASE = 'https://api.openai.com/v1'
export const normalizeProtocol = (value) => (value === 'openai' ? 'openai' : 'kamente')

function modelFor(id, kind, protocol) {
  const caps = capsOf(id)
  const ok = caps?.kind === kind && (protocol === 'openai' ? kind === 'image' : caps.protocol === protocol)
  return ok ? String(id) : defaultModel(kind, protocol) ?? ''
}

const ENDPOINT_SUFFIXES = ['/images/generations', '/images/edits', '/images/variations', '/chat/completions', '/contents/generations/tasks', '/models']

/** Strip a pasted endpoint path so the stored address is always the base. */
export function trimBase(base) {
  let value = String(base ?? '').trim().split(/[?#]/)[0].replace(/\/+$/, '')
  for (let stripped = true; stripped; ) {
    stripped = false
    const lower = value.toLowerCase()
    for (const suffix of ENDPOINT_SUFFIXES) {
      if (lower.endsWith(suffix) && value.length > suffix.length) {
        value = value.slice(0, -suffix.length).replace(/\/+$/, '')
        stripped = true
        break
      }
    }
  }
  return value
}

function coerceInt(value, fallback, min, max) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback
}

export function normalizeConfig(raw = {}, fallback = DEFAULT_CONFIG) {
  const merged = { ...fallback, ...Object.fromEntries(Object.entries(raw ?? {}).filter(([, value]) => value !== undefined && value !== null)) }
  const protocol = normalizeProtocol(merged.protocol ?? fallback.protocol)
  const imageModel = modelFor(merged.imageModel || fallback.imageModel, 'image', protocol)
  const videoModel = modelFor(merged.videoModel || fallback.videoModel, 'video', protocol)
  return {
    protocol, baseURL: trimBase(merged.baseURL || fallback.baseURL), imageModel, videoModel,
    outputDir: String(merged.outputDir || fallback.outputDir), ffmpegPath: String(merged.ffmpegPath ?? ''),
    maxConcurrent: coerceInt(merged.maxConcurrent, fallback.maxConcurrent, 1, 8),
    paramStyle: merged.paramStyle === 'prompt' ? 'prompt' : 'top',
    port: coerceInt(merged.port, fallback.port, 0, 65535),
    defaultImageCount: coerceInt(merged.defaultImageCount, fallback.defaultImageCount, 1, 6),
    defaultVideoCount: coerceInt(merged.defaultVideoCount, fallback.defaultVideoCount, 1, 4),
    defaultImageSize: defaultSizeKey(imageModel, merged.defaultImageSize) || fallback.defaultImageSize,
    defaultVideoSize: videoModel ? defaultSizeKey(videoModel, merged.defaultVideoSize) || fallback.defaultVideoSize : '',
    watermark: merged.watermark === true, showImagePill: merged.showImagePill === true, showVideoPill: merged.showVideoPill === true,
  }
}

/** `sk-demo*******abcd` — real first/last characters, stars in the middle. */
export function keyHint(key) {
  const value = String(key ?? '').trim()
  if (!value) return ''; const head = value.startsWith('sk-') ? 7 : 4
  if (value.length <= head + 6) return `${value.slice(0, 3)}${'*'.repeat(Math.max(4, value.length - 5))}${value.slice(-2)}`
  return `${value.slice(0, head)}${'*'.repeat(7)}${value.slice(-4)}`
}

export function fileKeyAdapter(file) {
  return {
    async describe() { return { configured: await fileExists(file), writable: true, source: 'file' } },
    get: () => readFile(file, 'utf8').then((text) => text.trim(), () => ''),
    async set(value) {
      await ensureDir(path.dirname(file)); await writeFile(file, `${String(value).trim()}\n`, { encoding: 'utf8', mode: 0o600 })
      await chmod(file, 0o600).catch(() => {})
    },
    unset: () => removeFile(file),
  }
}

export function envThenFileKeyAdapter(envName, file) {
  const inner = fileKeyAdapter(file), envValue = () => String(process.env[envName] ?? '').trim()
  return {
    async describe() { return envValue() ? { configured: true, writable: true, source: `env:${envName}` } : inner.describe() },
    async get() { return envValue() || inner.get() },
    set: inner.set, unset: inner.unset,
  }
}

export class ConfigStore {
  constructor({ stateDir, persist, keys, config }) {
    Object.assign(this, { stateDir, file: path.join(stateDir, 'config.json'), persist: persist ?? null, keys, current: normalizeConfig(config), loaded: false, persistState: { ok: true, message: null } })
  }

  async load() {
    if (this.loaded) return this.current
    const stored = await readJsonFile(this.file, null)
    if (stored) this.current = normalizeConfig(stored, this.current); this.loaded = true; return this.current
  }

  get() { return { ...this.current } }

  /** Apply a patch from any surface and persist exactly once. */
  async patch(partial) {
    await this.load()
    const next = normalizeConfig({ ...this.current, ...pickConfig(partial) }, this.current); this.current = next; await writeJsonAtomic(this.file, next)
    this.persistState = { ok: true, message: null }
    if (this.persist) {
      try { await this.persist(next) } catch (error) {
        // The local copy is authoritative; a stale host mirror must not fail the save.
        this.persistState = { ok: false, message: String(error?.message ?? error) }
      }
    }
    return next
  }

  async readKey() {
    try { return String((await this.keys.get()) ?? '').trim() } catch { return '' }
  }
  async setKey(value) {
    const trimmed = String(value ?? '').trim()
    if (!trimmed) return this.clearKey(); await this.keys.set(trimmed)
  }
  clearKey() { return this.keys.unset() }

  async keyState() {
    try {
      const info = await this.keys.describe()
      const configured = Boolean(info?.configured)
      return { configured, writable: info?.writable !== false, source: info?.source ?? null, hint: configured ? keyHint(await this.readKey()) : '' }
    } catch (error) {
      return { configured: false, writable: false, source: String(error?.message ?? error), hint: '' }
    }
  }

  outputDir() {
    const raw = String(this.current.outputDir || 'kamente-output')
    return path.isAbsolute(raw) ? raw : path.resolve(this.stateDir, raw)
  }
}

const CONFIG_FIELDS = [
  'protocol', 'baseURL', 'imageModel', 'videoModel', 'outputDir', 'ffmpegPath', 'maxConcurrent',
  'paramStyle', 'port', 'defaultImageCount', 'defaultVideoCount', 'defaultImageSize', 'defaultVideoSize',
  'watermark', 'showImagePill', 'showVideoPill',
]

export function pickConfig(source = {}) {
  return Object.fromEntries(CONFIG_FIELDS.filter((field) => source[field] !== undefined && source[field] !== null).map((field) => [field, source[field]]))
}
