import path from 'node:path'
import { chmod, readFile, writeFile } from 'node:fs/promises'
import { capsOf, defaultModel, defaultSizeKey } from './caps.js'
import { ensureDir, fileExists, readJsonFile, removeFile, writeJsonAtomic } from './util.js'

/**
 * One configuration, one store, every host (DEV-SPEC M1/M13). The DSH plugin
 * keeps the authoritative copy in `cordis.patch.yml` and the credential store;
 * the standalone service keeps it in `<stateDir>/config.json`. Both surfaces
 * (plugin page, panel settings) write through this object so they can never
 * disagree.
 */
export const DEFAULT_CONFIG = {
  // `kamente` = Seedream/Seedance relay; `openai` = OpenAI Images API
  // (gpt-image-1 / dall-e-3). The dialect decides paths, body shape and which
  // models are offered at all.
  protocol: 'kamente',
  baseURL: 'https://www.kamente.com/api/v3',
  imageModel: 'doubao-seedream-5.5',
  videoModel: 'doubao-seedance-2.5',
  outputDir: 'kamente-output',
  ffmpegPath: '',
  maxConcurrent: 4,
  paramStyle: 'top',
  port: 47321,
  defaultImageCount: 4,
  defaultVideoCount: 1,
  // 默认分辨率：面板的工作台打开时就按这个尺寸起步（`WxH`，网关记法）。
  // 存的是字符串而不是 width/height 两个数，是因为它属于某个模型——模型一换，
  // 能选的尺寸就变了，normalizeConfig 会把它夹回模型支持的那几个里。
  defaultImageSize: '1280x720',
  defaultVideoSize: '1920x1080',
  watermark: false,
  // 对话内模型胶囊：图片、视频各一颗开关，各自控制输入框右侧那一颗胶囊。
  showImagePill: false,
  showVideoPill: false,
}

/** OpenAI's default endpoint; the user's relay may be anything else. */
export const OPENAI_BASE = 'https://api.openai.com/v1'

export function normalizeProtocol(value) {
  return value === 'openai' ? 'openai' : 'kamente'
}

/** A model id only survives if it belongs to the active protocol and kind.
 *  Under `openai` any *image* model is legal (a relay can serve Seedream over
 *  the OpenAI shape), but video ids are not. */
function modelFor(id, kind, protocol) {
  const caps = capsOf(id)
  const ok = Boolean(caps) && caps.kind === kind && (protocol === 'openai' ? kind === 'image' : caps.protocol === protocol)
  if (ok) return String(id)
  return defaultModel(kind, protocol) ?? ''
}

// People paste the endpoint they were handed (".../v1/images/generations"), not
// the base the plugin appends paths to. Strip those suffixes so the stored
// address is always the base — the request would otherwise go to
// /v1/images/generations/images/generations and come back 400.
const ENDPOINT_SUFFIXES = [
  '/images/generations',
  '/images/edits',
  '/images/variations',
  '/chat/completions',
  '/contents/generations/tasks',
  '/models',
]

export function trimBase(base) {
  let value = String(base ?? '')
    .trim()
    .split(/[?#]/)[0]
    .replace(/\/+$/, '')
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
  if (!Number.isFinite(n)) return fallback
  const rounded = Math.round(n)
  return Math.min(max, Math.max(min, rounded))
}

export function normalizeConfig(raw = {}, fallback = DEFAULT_CONFIG) {
  const merged = { ...fallback, ...Object.fromEntries(Object.entries(raw ?? {}).filter(([, v]) => v !== undefined && v !== null)) }
  const protocol = normalizeProtocol(merged.protocol ?? fallback.protocol)
  // Switching protocol must also switch models: a doubao id under the OpenAI
  // dialect would be accepted by the form and then fail at request time.
  const imageModel = modelFor(merged.imageModel || fallback.imageModel, 'image', protocol)
  const videoModel = modelFor(merged.videoModel || fallback.videoModel, 'video', protocol)
  const next = {
    protocol,
    baseURL: trimBase(merged.baseURL || fallback.baseURL),
    imageModel,
    videoModel,
    outputDir: String(merged.outputDir || fallback.outputDir),
    ffmpegPath: String(merged.ffmpegPath ?? ''),
    maxConcurrent: coerceInt(merged.maxConcurrent, fallback.maxConcurrent, 1, 8),
    paramStyle: merged.paramStyle === 'prompt' ? 'prompt' : 'top',
    port: coerceInt(merged.port, fallback.port, 0, 65535),
    defaultImageCount: coerceInt(merged.defaultImageCount, fallback.defaultImageCount, 1, 6),
    defaultVideoCount: coerceInt(merged.defaultVideoCount, fallback.defaultVideoCount, 1, 4),
    // A default size only means something for a model that still exists, so both
    // are pinned to the model chosen above: an unknown or unsupported size falls
    // back to that model's own default instead of failing at 生成 time.
    defaultImageSize: defaultSizeKey(imageModel, merged.defaultImageSize) || fallback.defaultImageSize,
    defaultVideoSize: videoModel ? defaultSizeKey(videoModel, merged.defaultVideoSize) || fallback.defaultVideoSize : '',
    watermark: merged.watermark === true,
    showImagePill: merged.showImagePill === true,
    showVideoPill: merged.showVideoPill === true,
  }
  return next
}

/**
 * The mask the settings page shows by default: `sk-demo*******abcd`.
 *
 * The four characters at each end are the *real* ones — the point of the mask is
 * that the user recognises their own key, not that it is a placeholder. A short
 * key keeps only three plus two so the mask never leaks half of it.
 */
export function keyHint(key) {
  const value = String(key ?? '').trim()
  if (!value) return ''
  const head = value.startsWith('sk-') ? 7 : 4
  if (value.length <= head + 6) {
    return `${value.slice(0, 3)}${'*'.repeat(Math.max(4, value.length - 5))}${value.slice(-2)}`
  }
  return `${value.slice(0, head)}${'*'.repeat(7)}${value.slice(-4)}`
}

/** Key kept in a 0600 file — the standalone fallback when no OS keychain exists. */
export function fileKeyAdapter(file) {
  return {
    async describe() {
      return { configured: await fileExists(file), writable: true, source: 'file' }
    },
    async get() {
      try {
        return (await readFile(file, 'utf8')).trim()
      } catch {
        return ''
      }
    },
    async set(value) {
      await ensureDir(path.dirname(file))
      await writeFile(file, `${String(value).trim()}\n`, { encoding: 'utf8', mode: 0o600 })
      try {
        await chmod(file, 0o600)
      } catch {
        /* Windows ignores the mode; the ACL still scopes it to the user. */
      }
    },
    async unset() {
      await removeFile(file)
    },
  }
}

/** An env var wins over the file so CI and shells need no extra step. */
export function envThenFileKeyAdapter(envName, file) {
  const inner = fileKeyAdapter(file)
  return {
    async describe() {
      if (String(process.env[envName] ?? '').trim()) return { configured: true, writable: true, source: `env:${envName}` }
      return inner.describe()
    },
    async get() {
      const fromEnv = String(process.env[envName] ?? '').trim()
      return fromEnv || inner.get()
    },
    set: inner.set,
    unset: inner.unset,
  }
}

export class ConfigStore {
  /**
   * @param {object} options
   * @param {string} options.stateDir            directory for config.json + instance state
   * @param {(next: object) => Promise<void>} [options.persist]  host-side writer (DSH patch)
   * @param {{get(): Promise<string>, set(v: string): Promise<void>, unset(): Promise<void>, describe(): Promise<object>}} options.keys
   */
  constructor({ stateDir, persist, keys, config }) {
    this.stateDir = stateDir
    this.file = path.join(stateDir, 'config.json')
    this.persist = persist ?? null
    this.keys = keys
    this.current = normalizeConfig(config)
    this.loaded = false
    // Whether the last save also reached the host copy (cordis.patch.yml).
    this.persistState = { ok: true, message: null }
  }

  async load() {
    if (this.loaded) return this.current
    const stored = await readJsonFile(this.file, null)
    if (stored) this.current = normalizeConfig(stored, this.current)
    this.loaded = true
    return this.current
  }

  get() {
    return { ...this.current }
  }

  /** Apply a patch from any surface and persist exactly once. */
  async patch(partial) {
    await this.load()
    const next = normalizeConfig({ ...this.current, ...pickConfig(partial) }, this.current)
    this.current = next
    await writeJsonAtomic(this.file, next)
    // `$KAMENTE_HOME/config.json` is the authoritative copy: the service reads it
    // on start, and DSH's patch layer is only the host-facing mirror. Writing that
    // mirror can be *refused* — installing a bundle runs an HMR transaction whose
    // async context the plugin's own HTTP server inherits, so every later
    // `configEditor.edit()` looks like a nested transaction ("HMR transactions
    // cannot be nested", 500). A stale mirror must therefore never fail the save:
    // the user's setting takes effect here and now, and the patch catches up on
    // the first save after the window restarts.
    this.persistState = { ok: true, message: null }
    if (this.persist) {
      try {
        await this.persist(next)
      } catch (error) {
        this.persistState = { ok: false, message: String(error?.message ?? error) }
      }
    }
    return next
  }

  async readKey() {
    try {
      return String((await this.keys.get()) ?? '').trim()
    } catch {
      return ''
    }
  }

  async setKey(value) {
    const trimmed = String(value ?? '').trim()
    if (!trimmed) return this.clearKey()
    await this.keys.set(trimmed)
  }

  async clearKey() {
    await this.keys.unset()
  }

  async keyState() {
    try {
      const info = await this.keys.describe()
      const configured = Boolean(info?.configured)
      return {
        configured,
        writable: info?.writable !== false,
        source: info?.source ?? null,
        // 面板默认显示这一串（真实 key 的头尾各 4 位）；点眼睛才去取明文。
        hint: configured ? keyHint(await this.readKey()) : '',
      }
    } catch (error) {
      return { configured: false, writable: false, source: String(error?.message ?? error), hint: '' }
    }
  }

  /** `outputDir` may be absolute or relative to the state directory. */
  outputDir() {
    const raw = String(this.current.outputDir || 'kamente-output')
    return path.isAbsolute(raw) ? raw : path.resolve(this.stateDir, raw)
  }
}

const CONFIG_FIELDS = [
  'protocol',
  'baseURL',
  'imageModel',
  'videoModel',
  'outputDir',
  'ffmpegPath',
  'maxConcurrent',
  'paramStyle',
  'port',
  'defaultImageCount',
  'defaultVideoCount',
  'defaultImageSize',
  'defaultVideoSize',
  'watermark',
  'showImagePill',
  'showVideoPill',
]

export function pickConfig(source = {}) {
  const out = {}
  for (const field of CONFIG_FIELDS) {
    if (source[field] !== undefined && source[field] !== null) out[field] = source[field]
  }
  return out
}
