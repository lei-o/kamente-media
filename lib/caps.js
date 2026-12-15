/** Model capability table: single source of truth for the panel, API and tools. */

const IMAGE_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9']
const VIDEO_RATIOS = ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9']
// Official output frame sizes (Volcengine ModelArk, checked 2026-12-14).
const VIDEO_480P_25 = { '16:9': [854, 480], '4:3': [752, 560], '1:1': [640, 640], '3:4': [560, 752], '9:16': [480, 854], '21:9': [992, 432] }
const VIDEO_480P_20 = { ...VIDEO_480P_25, '16:9': [864, 496], '9:16': [496, 864] }
const VIDEO_720P = { '16:9': [1280, 720], '4:3': [1112, 834], '1:1': [960, 960], '3:4': [834, 1112], '9:16': [720, 1280], '21:9': [1470, 630] }
const VIDEO_1080P = { '16:9': [1920, 1080], '4:3': [1664, 1248], '1:1': [1440, 1440], '3:4': [1248, 1664], '9:16': [1080, 1920], '21:9': [2206, 946] }
const VIDEO_4K = { '16:9': [3840, 2160], '4:3': [3326, 2494], '1:1': [2880, 2880], '3:4': [2494, 3326], '9:16': [2160, 3840], '21:9': [4398, 1886] }
const videoTiers = (low) => [
  { id: '480p', height: 480, sizes: low }, { id: '720p', height: 720, sizes: VIDEO_720P },
  { id: '1080p', height: 1080, sizes: VIDEO_1080P }, { id: '4K', height: 2160, sizes: VIDEO_4K },
]
const videoLength = (min, max) => ({ duration: { min, max, step: 1 }, durations: Array.from({ length: max - min + 1 }, (_, index) => min + index) })
const outputPairs = (...tables) => [...new Map(tables.flatMap((table) => Object.values(table)).map((pair) => [pair.join('x'), pair])).values()]
const GPT_BASE = {
  protocol: 'openai', kind: 'image', sizeMode: 'fixed', sizes: [[1024, 1024], [1536, 1024], [1024, 1536]], formats: ['png', 'jpeg', 'webp'],
  refMax: 4, count: { min: 1, max: 4 }, seed: false, watermark: false, defaults: { size: [1024, 1024], format: 'png', count: 1, watermark: false },
}
const SEEDREAM_DEFAULTS = { size: [1280, 720], resolution: '1K', ratio: '1:1', format: 'png', count: 1, watermark: false }

export const MODEL_CAPS = {
  'doubao-seedream-5.5': {
    protocol: 'kamente', kind: 'image', label: 'Seedream 5.5', customSize: true,
    sizes: [[1280, 720], [1200, 900], [1024, 1024], [720, 1280], [900, 1200], [2048, 2048]],
    resolutions: [{ id: '1K', longEdge: 1024 }, { id: '2K', longEdge: 2048 }, { id: '4K', longEdge: 4096 }],
    ratios: IMAGE_RATIOS, formats: ['png', 'jpeg'], refMax: 4, count: { min: 1, max: 6 }, seed: true, watermark: true,
    defaults: SEEDREAM_DEFAULTS,
  },
  'doubao-seedream-5.0': {
    protocol: 'kamente', kind: 'image', label: 'Seedream 5.0', customSize: true,
    sizes: [[1280, 720], [1200, 900], [1024, 1024], [720, 1280]],
    resolutions: [{ id: '1K', longEdge: 1024 }, { id: '2K', longEdge: 2048 }],
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16'], formats: ['png'], refMax: 1, count: { min: 1, max: 4 },
    seed: false, watermark: true,
    defaults: SEEDREAM_DEFAULTS,
  },
  'doubao-seedance-2.5': {
    protocol: 'kamente', kind: 'video', label: 'Seedance 2.5',
    sizes: outputPairs(VIDEO_480P_25, VIDEO_720P, VIDEO_1080P, VIDEO_4K),
    resolutions: videoTiers(VIDEO_480P_25), ratios: VIDEO_RATIOS, ...videoLength(4, 30),
    firstFrame: true, lastFrame: true, count: { min: 1, max: 4 }, seed: true, watermark: true,
    defaults: { size: [854, 480], resolution: '480p', ratio: '16:9', duration: 4, count: 1, watermark: false },
  },
  'doubao-seedance-2.0': {
    protocol: 'kamente', kind: 'video', label: 'Seedance 2.0',
    sizes: outputPairs(VIDEO_480P_20, VIDEO_720P, VIDEO_1080P, VIDEO_4K),
    resolutions: videoTiers(VIDEO_480P_20), ratios: VIDEO_RATIOS, ...videoLength(4, 15),
    firstFrame: true, lastFrame: true, count: { min: 1, max: 2 }, seed: false, watermark: true,
    defaults: { size: [864, 496], resolution: '480p', ratio: '16:9', duration: 4, count: 1, watermark: false },
  },
  'gpt-image-1': { ...GPT_BASE, label: 'GPT Image 1' },
  'gpt-image-1-mini': { ...GPT_BASE, label: 'GPT Image 1 mini' },
  'dall-e-3': { ...GPT_BASE, label: 'DALL·E 3', sizes: [[1024, 1024], [1792, 1024], [1024, 1792]], formats: ['png'], refMax: 0, count: { min: 1, max: 1 } },
}

const accepts = (caps, kind, protocol) => caps.kind === kind && (protocol === 'openai' ? kind === 'image' : caps.protocol === 'kamente')
const viewFor = (caps, protocol) => (protocol === 'openai' ? asOpenAICaps(caps) : caps)

export const modelsOf = (kind, protocol) => Object.entries(MODEL_CAPS)
  .filter(([, caps]) => accepts(caps, kind, protocol))
  .map(([id, caps]) => ({ id, ...viewFor(caps, protocol) }))

export const asOpenAICaps = (caps) => ({ ...caps, protocol: 'openai', seed: false })

export const tableFor = (protocol) => Object.fromEntries(
  Object.entries(MODEL_CAPS).filter(([, caps]) => accepts(caps, caps.kind, protocol)).map(([id, caps]) => [id, viewFor(caps, protocol)]),
)

export const protocolOf = (model) => MODEL_CAPS[model]?.protocol ?? 'kamente'

export function defaultModel(kind, protocol) {
  const ids = Object.keys(MODEL_CAPS).filter((id) => accepts(MODEL_CAPS[id], kind, protocol))
  if (protocol === 'openai' && kind === 'image') return ids.find((id) => MODEL_CAPS[id].protocol === 'openai') ?? ids[0] ?? null
  return ids[0] ?? null
}

export const capsOf = (model) => MODEL_CAPS[model] ?? null
export const labelOf = (model) => MODEL_CAPS[model]?.label ?? String(model ?? '')
export const sizeLabel = (width, height) => `${width}×${height}`
export const sizeKey = (width, height) => `${width}x${height}`
export const hasSize = (caps, width, height) => caps.sizes.some(([w, h]) => w === Number(width) && h === Number(height))

export function parseSize(value) {
  const pair = (w, h) => {
    const [width, height] = [Number(w), Number(h)]
    return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? [Math.round(width), Math.round(height)] : null
  }
  if (Array.isArray(value)) return pair(value[0], value[1])
  if (value && typeof value === 'object') return pair(value.width, value.height)
  const match = /^\s*(\d{2,5})\s*[x×*]\s*(\d{2,5})\s*$/i.exec(String(value ?? ''))
  return match ? pair(match[1], match[2]) : null
}

export function fitSize(model, wanted) {
  const caps = model ? capsOf(model) : null
  if (!caps) return null
  const parsed = parseSize(wanted)
  return parsed && hasSize(caps, parsed[0], parsed[1]) ? parsed : [caps.defaults.size[0], caps.defaults.size[1]]
}
export const defaultSizeKey = (model, wanted) => { const pair = fitSize(model, wanted); return pair ? sizeKey(pair[0], pair[1]) : '' }

export function withDefaultSize(model, params = {}, config = {}) {
  const given = (value) => value !== undefined && value !== null && value !== ''
  if (given(params.width) && given(params.height)) return params
  const caps = capsOf(model)
  if (!caps) return params
  const pair = fitSize(model, caps.kind === 'image' ? config.defaultImageSize : config.defaultVideoSize)
  return pair ? { ...params, width: pair[0], height: pair[1] } : params
}

export const sizeList = (caps) => caps.sizes.map(([w, h]) => sizeLabel(w, h)).join(' / ')

export function ratioPair(ratio) {
  const match = /^\s*(\d{1,2})\s*[:：]\s*(\d{1,2})\s*$/.exec(String(ratio ?? ''))
  return match && Number(match[1]) > 0 && Number(match[2]) > 0 ? [Number(match[1]), Number(match[2])] : null
}

export function ratioFromSize(width, height) {
  const [a, b] = [Math.abs(Math.round(Number(width) || 0)), Math.abs(Math.round(Number(height) || 0))]
  if (!a || !b) return null
  const gcd = (x, y) => (y ? gcd(y, x % y) : x)
  const d = gcd(a, b)
  return `${a / d}:${b / d}`
}

const filled = (value) => String(value ?? '').trim()
const loose = (value) => filled(value).replace(/\s+/g, '').toLowerCase()

export function tierOf(caps, value) {
  const wanted = loose(value)
  if (!wanted) return null
  const tiers = caps?.resolutions ?? []
  const exact = tiers.find((entry) => loose(entry.id) === wanted)
  if (exact) return exact.id
  const numeric = /^(?:(\d{3,4})p|(\d{3,5}))$/.exec(wanted)
  if (!numeric) return null
  const [height, edge] = [numeric[1] === undefined ? null : Number(numeric[1]), numeric[2] === undefined ? null : Number(numeric[2])]
  const hit = tiers.find((entry) => (height !== null ? Number(entry.height) === height : Number(entry.height ?? entry.longEdge) === edge))
  return hit?.id ?? null
}

export function lowestResolution(caps) {
  const tiers = caps?.resolutions ?? []
  if (!tiers.length) return undefined
  const fallback = caps?.defaults?.resolution
  return tiers.some((entry) => entry.id === fallback) ? fallback : tiers[0].id
}

export const pixelBounds = { min: 64, max: 8192 }

export function fitPixels(model, width, height) {
  const even = (value) => Math.round(Number(value) / 2) * 2
  const pair = [even(width), even(height)]
  const { min, max } = pixelBounds
  if (!pair.every((side) => Number.isFinite(side) && side >= min && side <= max))
    throw new ParamsError(`${labelOf(model)} 的像素尺寸需在 ${min}–${max} 之间，收到 ${sizeLabel(width, height)}`, { field: 'size' })
  return pair
}

export function pixelsFor(caps, resolutionId, ratio) {
  const tier = (caps?.resolutions ?? []).find((entry) => entry.id === resolutionId)
  const pair = ratioPair(ratio)
  if (!tier || !pair) return null
  if (caps.kind === 'video' && tier.sizes?.[ratio]) return [...tier.sizes[ratio]]
  const [rw, rh] = pair
  const even = (n) => Math.max(2, Math.round(n / 2) * 2)
  if (caps.kind === 'image') {
    const long = tier.longEdge ?? tier.height
    return rw >= rh ? [even(long), even((long * rh) / rw)] : [even((long * rw) / rh), even(long)]
  }
  const short = tier.height
  return rw >= rh ? [even((short * rw) / rh), even(short)] : [even(short), even((short * rh) / rw)]
}

export function resolutionFor(caps, width, height) {
  const list = caps?.resolutions ?? []
  if (!list.length) return null
  const [w, h] = [Number(width) || 0, Number(height) || 0]
  const target = caps.kind === 'image' ? Math.max(w, h) : Math.min(w, h)
  let [best, distance] = [list[0], Infinity]
  for (const entry of list) {
    const d = Math.abs((caps.kind === 'image' ? entry.longEdge ?? entry.height : entry.height) - target)
    if (d < distance) [best, distance] = [entry, d]
  }
  return best.id
}

export function durationRange(caps) {
  const range = caps?.duration
  if (range) return { min: Number(range.min), max: Number(range.max), step: Number(range.step) || 1 }
  const list = caps?.durations ?? []
  return list.length ? { min: list[0], max: list[list.length - 1], step: list.length > 1 ? list[1] - list[0] : 1 } : null
}

export class ParamsError extends Error {
  constructor(message, { field, allowed } = {}) {
    super(message)
    Object.assign(this, { name: 'ParamsError', code: 'invalid_params', field: field ?? null, allowed: allowed ?? null })
  }
}

function requireModel(kind, model, protocol) {
  const caps = capsOf(model)
  if (!caps) {
    const allowed = modelsOf(kind, protocol).map((entry) => entry.id)
    throw new ParamsError(`未知模型：${model}（可用：${allowed.join(' / ')}）`, { field: 'model', allowed })
  }
  if (caps.kind !== kind) {
    const name = (value) => (value === 'image' ? '图片' : '视频')
    throw new ParamsError(`${labelOf(model)} 是${name(caps.kind)}模型，不能用来生成${name(kind)}`, { field: 'model' })
  }
  return caps
}

function checkCount(caps, value) {
  const count = value === undefined ? caps.defaults.count : Number(value), { min, max } = caps.count
  if (!Number.isInteger(count) || count < min || count > max) throw new ParamsError(`数量超出范围：${min}–${max}`, { field: 'count', allowed: { min, max } })
  return count
}
function checkFormat(caps, model, value) {
  const format = value ?? caps.defaults.format
  if (!caps.formats.includes(format)) throw new ParamsError(`${labelOf(model)} 只支持 ${caps.formats.join(' / ')} 格式，收到 ${format}`, { field: 'format', allowed: caps.formats })
  return format
}
function checkRefs(caps, model, value) {
  const refs = Array.isArray(value) ? value.filter(Boolean) : []
  if (refs.length <= caps.refMax) return refs
  const message = caps.refMax === 0 ? `${labelOf(model)} 不支持参考图，收到 ${refs.length} 张`
    : caps.refMax === 1 ? `${labelOf(model)} 最多 1 张参考图，收到 ${refs.length} 张` : `参考图最多 ${caps.refMax} 张，收到 ${refs.length} 张`
  throw new ParamsError(message, { field: 'refs', allowed: caps.refMax })
}
function checkFrames(caps, model, params) {
  if (!caps.firstFrame && params.firstFrame) throw new ParamsError(`${labelOf(model)} 不支持首帧`, { field: 'firstFrame' })
  if (!caps.lastFrame && params.lastFrame) throw new ParamsError(`${labelOf(model)} 不支持尾帧`, { field: 'lastFrame' })
}
function checkSeed(caps, model, seed) {
  if (seed !== undefined && seed !== null && seed !== '' && !caps.seed) throw new ParamsError(`${labelOf(model)} 不支持种子`, { field: 'seed' })
}
function checkDuration(caps, model, value) {
  const range = durationRange(caps)
  if (!range) return
  const allowed = { min: range.min, max: range.max, step: range.step }
  if (!Number.isFinite(value) || value < range.min || value > range.max) {
    const m = range.min === range.max ? `${labelOf(model)} 只支持 ${range.min} 秒，收到 ${value}` : `${labelOf(model)} 时长需在 ${range.min}–${range.max} 秒，收到 ${value}`
    throw new ParamsError(m, { field: 'duration', allowed })
  }
  const steps = (value - range.min) / range.step
  if (Math.abs(steps - Math.round(steps)) > 1e-6) throw new ParamsError(`${labelOf(model)} 时长步长为 ${range.step} 秒，收到 ${value}`, { field: 'duration', allowed })
}

/** Turn a request into a legal parameter set. A stated `resolution` wins over pixels. */
export function normalizeParams(kind, model, params = {}, { protocol } = {}) {
  const caps = requireModel(kind, model, protocol)
  const tiers = caps.resolutions ?? []
  if (!tiers.length) {
    const sized = withDefaultSize(model, { width: params.width, height: params.height }, {})
    const next = {
      ...params, width: Number(sized.width), height: Number(sized.height), count: checkCount(caps, params.count),
      watermark: params.watermark === undefined ? caps.defaults.watermark : Boolean(params.watermark),
    }
    next.format = checkFormat(caps, model, params.format); checkRefs(caps, model, params.refs)
    validateSize(caps, model, next.width, next.height)
    checkSeed(caps, model, params.seed)
    if (next.watermark && !caps.watermark) throw new ParamsError(`${labelOf(model)} 不支持水印`, { field: 'watermark' })
    return next
  }
  const stated = filled(params.resolution), statedTier = tierOf(caps, params.resolution), statedRatio = filled(params.ratio)
  const hasPixels = ['width', 'height'].every((key) => Number(params[key]) > 0 && Number.isFinite(Number(params[key])))
  if (stated && !statedTier) {
    throw new ParamsError(`${labelOf(model)} 只支持 ${tiers.map((entry) => entry.id).join(' / ')}，收到 ${stated}`, { field: 'resolution', allowed: tiers.map((entry) => entry.id) })
  }
  let resolution, ratio, width, height
  if (hasPixels && !stated) {
    ;[width, height] = fitPixels(model, params.width, params.height)
    const derived = ratioFromSize(width, height)
    if (caps.kind === 'video') {
      // Video takes a band + ratio only; map pixels to what will be rendered.
      ratio = (caps.ratios ?? []).includes(derived) ? derived : statedRatio || caps.defaults.ratio
      resolution = resolutionFor(caps, width, height)
      const rendered = pixelsFor(caps, resolution, ratio)
      if (rendered) [width, height] = rendered
    } else {
      ratio = derived ?? caps.defaults.ratio; resolution = resolutionFor(caps, width, height)
    }
  } else {
    resolution = statedTier ?? lowestResolution(caps)
    ratio = statedRatio || caps.defaults.ratio
    if (!(caps.ratios ?? []).includes(ratio)) throw new ParamsError(`${labelOf(model)} 只支持 ${(caps.ratios ?? []).join(' / ')} 画幅，收到 ${ratio}`, { field: 'ratio', allowed: caps.ratios })
    ;[width, height] = pixelsFor(caps, resolution, ratio)
  }
  const count = checkCount(caps, params.count)
  const watermark = params.watermark === undefined ? caps.defaults.watermark : Boolean(params.watermark)
  if (watermark && !caps.watermark) throw new ParamsError(`${labelOf(model)} 不支持水印`, { field: 'watermark' })
  const next = { ...params, width, height, resolution, ratio, count, watermark }
  if (caps.kind === 'image') {
    next.format = checkFormat(caps, model, params.format); checkRefs(caps, model, params.refs)
  } else {
    next.duration = params.duration === undefined ? caps.defaults.duration : Number(params.duration)
    checkDuration(caps, model, next.duration); checkFrames(caps, model, params); checkSeed(caps, model, params.seed)
  }
  return next
}

export function defaults(model) {
  const caps = capsOf(model)
  if (!caps) throw new ParamsError(`未知模型：${model}`, { field: 'model' })
  return {
    model, width: caps.defaults.size[0], height: caps.defaults.size[1],
    ...(caps.defaults.resolution ? { resolution: lowestResolution(caps) } : {}), ...(caps.defaults.ratio ? { ratio: caps.defaults.ratio } : {}),
    count: caps.defaults.count, watermark: caps.defaults.watermark,
    ...(caps.kind === 'image' ? { format: caps.defaults.format } : { duration: caps.defaults.duration }),
  }
}

function validateSize(caps, model, width, height) {
  if (hasSize(caps, width, height)) return
  if ((caps.resolutions ?? []).length) return fitPixels(model, width, height)
  throw new ParamsError(`尺寸 ${sizeLabel(width, height)} 不在 ${labelOf(model)} 支持列表：${sizeList(caps)}`, { field: 'size', allowed: caps.sizes })
}

export function assertParams(kind, model, params = {}, { protocol } = {}) {
  const caps = requireModel(kind, model, protocol)
  if (protocol === 'openai' && kind === 'video') throw new ParamsError('OpenAI 协议只做图片；要出视频请把设置里的接口协议切回 原厂（豆包）', { field: 'kind' })
  const width = Number(params.width), height = Number(params.height)
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new ParamsError(`${labelOf(model)} 需要 width 和 height（像素），例如 ${sizeLabel(...caps.defaults.size)}`, { field: 'size', allowed: caps.sizes })
  }
  validateSize(caps, model, width, height)
  normalizeParams(kind, model, { ...params, resolution: undefined, ratio: undefined }, { protocol })
  return true
}

export function reconcile(model, current = {}) {
  const caps = capsOf(model)
  if (!caps) throw new ParamsError(`未知模型：${model}`, { field: 'model' })
  const base = defaults(model)
  const next = { model }
  if ((caps.resolutions ?? []).length) {
    next.resolution = caps.resolutions.some((entry) => entry.id === current.resolution) ? current.resolution : base.resolution
    next.ratio = (caps.ratios ?? []).includes(current.ratio) ? current.ratio : base.ratio
    ;[next.width, next.height] = pixelsFor(caps, next.resolution, next.ratio) ?? caps.defaults.size
  } else {
    const keep = hasSize(caps, current.width, current.height)
    next.width = keep ? Number(current.width) : base.width; next.height = keep ? Number(current.height) : base.height
  }
  const { min, max } = caps.count
  const count = Number(current.count)
  next.count = Number.isInteger(count) && count >= min && count <= max ? count : base.count
  next.watermark = typeof current.watermark === 'boolean' ? current.watermark : base.watermark
  if (caps.kind === 'image') {
    next.format = caps.formats.includes(current.format) ? current.format : base.format
    next.refs = Array.isArray(current.refs) ? current.refs.filter(Boolean).slice(0, caps.refMax) : []
  } else {
    const range = durationRange(caps)
    const duration = Number(current.duration)
    next.duration = range && duration >= range.min && duration <= range.max ? duration : base.duration
    if (caps.firstFrame) next.firstFrame = current.firstFrame ?? null
    if (caps.lastFrame) next.lastFrame = current.lastFrame ?? null
  }
  if (caps.seed) next.seed = current.seed ?? null
  return next
}
