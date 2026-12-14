/**
 * MODEL_CAPS — the single source of truth for what the UI may show and what the
 * tools may accept (UI-SPEC-v5 §3, DEV-SPEC M2).
 *
 * Nothing else in this package may hard-code a size, a duration, a count range,
 * a format or a model label. The local server hands this table to the SPA via
 * `GET /api/caps`; the SPA also embeds a copy as a fallback when the service is
 * unreachable, and the tools re-validate through `assertParams` before any
 * network request is made.
 *
 * `protocol` names the API dialect a model is served by: `kamente` is the
 * Seedream/Seedance relay (/images/generations with watermark/seed, task-based
 * video), `openai` is the OpenAI Images shape (/images/generations +
 * /images/edits, multipart reference images). The setting picks which one the
 * gateway speaks, and only that protocol's models are offered.
 *
 * `resolutions` is ordered lowest → highest, because entry 0 is the provider's
 * own minimum: that is the band a request without `resolution` must take
 * (`lowestResolution`), so the cheapest official setting is never guessed from
 * whatever the last session used.
 *
 * `sizes` is the *preset* grid the panel offers, not a whitelist: a caller that
 * names an exact pixel size gets exactly that size (see `fitPixels`). Refusing
 * 1200×1200 just because the presets list 1024/2048 is how a request for a
 * specific size used to come back as 2K.
 */

export const MODEL_CAPS = {
  'doubao-seedream-5.5': {
    protocol: 'kamente',
    kind: 'image',
    label: 'Seedream 5.5',
    sizes: [
      [1280, 720],
      [1200, 900],
      [1024, 1024],
      [720, 1280],
      [900, 1200],
      [2048, 2048],
    ],
    resolutions: [
      { id: '1K', longEdge: 1024 },
      { id: '2K', longEdge: 2048 },
      { id: '4K', longEdge: 4096 },
    ],
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3', '21:9'],
    formats: ['png', 'jpeg'],
    refMax: 4,
    count: { min: 1, max: 6 },
    seed: true,
    watermark: true,
    defaults: { size: [1280, 720], resolution: '1K', ratio: '1:1', format: 'png', count: 1, watermark: false },
  },
  'doubao-seedream-5.0': {
    protocol: 'kamente',
    kind: 'image',
    label: 'Seedream 5.0',
    sizes: [
      [1280, 720],
      [1200, 900],
      [1024, 1024],
      [720, 1280],
    ],
    resolutions: [
      { id: '1K', longEdge: 1024 },
      { id: '2K', longEdge: 2048 },
    ],
    ratios: ['1:1', '4:3', '3:4', '16:9', '9:16'],
    formats: ['png'],
    refMax: 1,
    count: { min: 1, max: 4 },
    seed: false,
    watermark: true,
    defaults: { size: [1280, 720], resolution: '1K', ratio: '1:1', format: 'png', count: 1, watermark: false },
  },
  'doubao-seedance-2.5': {
    protocol: 'kamente',
    kind: 'video',
    label: 'Seedance 2.5',
    sizes: [
      [1920, 1080],
      [1280, 720],
      [1080, 1920],
      [960, 960],
      [720, 1280],
      [1680, 720],
    ],
    resolutions: [
      { id: '480p', height: 480 },
      { id: '720p', height: 720 },
      { id: '1080p', height: 1080 },
      { id: '4K', height: 2160 },
    ],
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'],
    duration: { min: 5, max: 10, step: 1 },
    durations: [5, 6, 7, 8, 9, 10],
    firstFrame: true,
    lastFrame: true,
    count: { min: 1, max: 4 },
    seed: true,
    watermark: true,
    defaults: { size: [1920, 1080], resolution: '480p', ratio: '16:9', duration: 5, count: 1, watermark: false },
  },
  'doubao-seedance-2.0': {
    protocol: 'kamente',
    kind: 'video',
    label: 'Seedance 2.0',
    sizes: [
      [1280, 720],
      [720, 1280],
      [960, 960],
      [854, 480],
    ],
    resolutions: [
      { id: '480p', height: 480 },
      { id: '720p', height: 720 },
      { id: '1080p', height: 1080 },
    ],
    ratios: ['16:9', '4:3', '1:1', '3:4', '9:16', '21:9'],
    duration: { min: 5, max: 5, step: 1 },
    durations: [5],
    firstFrame: true,
    lastFrame: false,
    count: { min: 1, max: 2 },
    seed: false,
    watermark: true,
    defaults: { size: [1280, 720], resolution: '480p', ratio: '16:9', duration: 5, count: 1, watermark: false },
  },
  // ---- OpenAI Images (protocol: 'openai') --------------------------------
  // Sizes are OpenAI's own enum, not free pixels; `refMax` is the edits limit
  // (gpt-image-1 takes up to 16, 4 keeps the panel's reference slots honest).
  // gpt-image-* always answers base64 and accepts `output_format`; dall-e-3 is
  // url-only, one image per request, no reference images.
  'gpt-image-1': {
    protocol: 'openai',
    kind: 'image',
    sizeMode: 'fixed',
    label: 'GPT Image 1',
    sizes: [
      [1024, 1024],
      [1536, 1024],
      [1024, 1536],
    ],
    formats: ['png', 'jpeg', 'webp'],
    refMax: 4,
    count: { min: 1, max: 4 },
    seed: false,
    watermark: false,
    defaults: { size: [1024, 1024], format: 'png', count: 1, watermark: false },
  },
  'gpt-image-1-mini': {
    protocol: 'openai',
    kind: 'image',
    sizeMode: 'fixed',
    label: 'GPT Image 1 mini',
    sizes: [
      [1024, 1024],
      [1536, 1024],
      [1024, 1536],
    ],
    formats: ['png', 'jpeg', 'webp'],
    refMax: 4,
    count: { min: 1, max: 4 },
    seed: false,
    watermark: false,
    defaults: { size: [1024, 1024], format: 'png', count: 1, watermark: false },
  },
  'dall-e-3': {
    protocol: 'openai',
    kind: 'image',
    sizeMode: 'fixed',
    label: 'DALL·E 3',
    sizes: [
      [1024, 1024],
      [1792, 1024],
      [1024, 1792],
    ],
    formats: ['png'],
    refMax: 0,
    count: { min: 1, max: 1 },
    seed: false,
    watermark: false,
    defaults: { size: [1024, 1024], format: 'png', count: 1, watermark: false },
  },
}

/** Models of one kind under a protocol. `openai` swaps the wire format, not the
 *  model list: a relay that speaks the OpenAI shape can still serve Seedream —
 *  that is how the Kamente gateway's own `/v1` behaves — so every image model is
 *  offered there. `kamente` keeps its own models only, and video has no OpenAI
 *  sibling at all. */
export function modelsOf(kind, protocol) {
  return Object.entries(MODEL_CAPS)
    .filter(([, caps]) => {
      if (caps.kind !== kind) return false
      if (protocol === 'openai') return kind === 'image'
      return caps.protocol === 'kamente'
    })
    .map(([id, caps]) => ({ id, ...(protocol === 'openai' ? asOpenAICaps(caps) : caps) }))
}

/** The same model seen through the OpenAI wire: no seed. `watermark` is kept —
 *  a Kamente-served model still honours it (the gateway's /v1 accepts the extra
 *  field), while native OpenAI models never had it. Exported because the server
 *  hands the panel this openai-viewed table when it previews a protocol switch. */
export function asOpenAICaps(caps) {
  return { ...caps, protocol: 'openai', seed: false }
}

/** The table as one protocol sees it — the panel must never offer the other. */
export function tableFor(protocol) {
  const out = {}
  for (const [id, caps] of Object.entries(MODEL_CAPS)) {
    if (protocol === 'openai') {
      if (caps.kind !== 'image') continue
      out[id] = asOpenAICaps(caps)
      continue
    }
    if (caps.protocol !== 'kamente') continue
    out[id] = caps
  }
  return out
}

export function protocolOf(model) {
  return MODEL_CAPS[model]?.protocol ?? 'kamente'
}

/** First model of a kind under a protocol — the default when none is chosen.
 *  Under `openai` a native OpenAI model wins; an arbitrary relay may still
 *  serve something else, and 拉取通道里可用的模型 narrows the list to it. */
export function defaultModel(kind, protocol) {
  const ids = Object.keys(MODEL_CAPS).filter((id) => {
    const caps = MODEL_CAPS[id]
    if (caps.kind !== kind) return false
    if (protocol === 'openai') return kind === 'image'
    return caps.protocol === 'kamente'
  })
  if (protocol === 'openai' && kind === 'image') {
    const native = ids.find((id) => MODEL_CAPS[id].protocol === 'openai')
    return native ?? ids[0] ?? null
  }
  return ids[0] ?? null
}

export function capsOf(model) {
  return MODEL_CAPS[model] ?? null
}

/** Display label for a model id; unknown ids fall back to the id itself. */
export function labelOf(model) {
  return MODEL_CAPS[model]?.label ?? String(model ?? '')
}

/** `1280×720` — the only size notation the UI is allowed to show. */
export function sizeLabel(width, height) {
  return `${width}×${height}`
}

/** `1280x720` — the only size notation the gateway accepts. */
export function sizeKey(width, height) {
  return `${width}x${height}`
}

export function hasSize(caps, width, height) {
  return caps.sizes.some(([w, h]) => w === Number(width) && h === Number(height))
}

/**
 * `1280x720` | `1280×720` | `[1280,720]` | `{ width, height }` → `[1280, 720]`.
 *
 * The config stores a size as one string (`defaultImageSize`), the gateway takes
 * `WxH`, and the UI shows `W×H`; parsing all three keeps one reader instead of
 * three regexes drifting apart.
 */
export function parseSize(value) {
  const pair = (w, h) => {
    const width = Number(w)
    const height = Number(h)
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null
    return [Math.round(width), Math.round(height)]
  }
  if (Array.isArray(value)) return pair(value[0], value[1])
  if (value && typeof value === 'object') return pair(value.width, value.height)
  const match = /^\s*(\d{2,5})\s*[x×*]\s*(\d{2,5})\s*$/i.exec(String(value ?? ''))
  return match ? pair(match[1], match[2]) : null
}

/** The configured size when `model` accepts it, otherwise that model's default. */
export function fitSize(model, wanted) {
  const caps = model ? capsOf(model) : null
  if (!caps) return null
  const parsed = parseSize(wanted)
  if (parsed && hasSize(caps, parsed[0], parsed[1])) return parsed
  return [caps.defaults.size[0], caps.defaults.size[1]]
}

/** `fitSize` in the config's `WxH` notation; empty when the model has no size. */
export function defaultSizeKey(model, wanted) {
  const pair = fitSize(model, wanted)
  return pair ? sizeKey(pair[0], pair[1]) : ''
}

/**
 * Fill `width`/`height` from the configured default when the caller left them out.
 *
 * Both the API and the MCP tools accept a request without a size now, and the
 * value still has to be legal for the model that was actually asked for: a tool
 * may name a model other than the configured one, whose table may not contain
 * the saved default. So the default is fitted to that model and falls back to the
 * model's own size — the same rule `normalizeConfig` uses when it stores the
 * setting. A half-specified size (only width, say) is replaced as a whole.
 */
export function withDefaultSize(model, params = {}, config = {}) {
  const given = (value) => value !== undefined && value !== null && value !== ''
  if (given(params.width) && given(params.height)) return params
  const caps = capsOf(model)
  if (!caps) return params
  const pair = fitSize(model, caps.kind === 'image' ? config.defaultImageSize : config.defaultVideoSize)
  return pair ? { ...params, width: pair[0], height: pair[1] } : params
}

export function sizeList(caps) {
  return caps.sizes.map(([w, h]) => sizeLabel(w, h)).join(' / ')
}

export function ratioPair(ratio) {
  const match = /^\s*(\d{1,2})\s*[:：]\s*(\d{1,2})\s*$/.exec(String(ratio ?? ''))
  if (!match) return null
  const w = Number(match[1])
  const h = Number(match[2])
  return w > 0 && h > 0 ? [w, h] : null
}

/** Reduce a pixel size to the ratio notation the UI shows. */
export function ratioFromSize(width, height) {
  let a = Math.abs(Math.round(Number(width) || 0))
  let b = Math.abs(Math.round(Number(height) || 0))
  if (!a || !b) return null
  const gcd = (x, y) => (y ? gcd(y, x % y) : x)
  const d = gcd(a, b)
  return `${a / d}:${b / d}`
}

/** A value a caller actually sent, trimmed; empty when the field was left out. */
function filled(value) {
  return String(value ?? '').trim()
}

/** What a form or a model prompt has typed around a tier id: `' 4K '` → `'4k'`. */
function loose(value) {
  return filled(value).replace(/\s+/g, '').toLowerCase()
}

/**
 * The official tier a caller meant, or `null` when the value names nothing.
 *
 * Callers hand over whatever a field held: `''`, `'  '`, `'1k'`, `'1080P'`,
 * `'2160p'` or even the pixel figure `'2048'`. The returned id is always the
 * official spelling, so the rest of the pipeline only ever sees `1K` / `480p`.
 *
 * A blank value is *not* an error — it means "not specified" and the caller of
 * this helper falls back to `lowestResolution`. Only a value that names a tier
 * the model does not have comes back `null` while looking specified, which is
 * what `normalizeParams` turns into the allowed-list error.
 */
export function tierOf(caps, value) {
  const wanted = loose(value)
  if (!wanted) return null
  const tiers = caps?.resolutions ?? []
  const exact = tiers.find((entry) => loose(entry.id) === wanted)
  if (exact) return exact.id
  // `720p`/`2160p` name the short edge of a video band; a bare `2048` names the
  // long edge of an image band. Both are what a user reads off the result.
  const numeric = /^(?:(\d{3,4})p|(\d{3,5}))$/.exec(wanted)
  if (numeric) {
    const height = numeric[1] === undefined ? null : Number(numeric[1])
    const edge = numeric[2] === undefined ? null : Number(numeric[2])
    const hit = tiers.find((entry) =>
      height !== null ? Number(entry.height) === height : Number(entry.height ?? entry.longEdge) === edge,
    )
    if (hit) return hit.id
  }
  return null
}

/**
 * The model's official lowest tier — what a request without `resolution` gets.
 *
 * `resolutions` is ordered lowest → highest (and `defaults.resolution` names the
 * same entry), so this is the cheap band on the provider's price list rather
 * than whatever the last session used.
 */
export function lowestResolution(caps) {
  const tiers = caps?.resolutions ?? []
  if (!tiers.length) return undefined
  const fallback = caps?.defaults?.resolution
  return tiers.some((entry) => entry.id === fallback) ? fallback : tiers[0].id
}

/**
 * Sanity rails for an explicitly requested pixel size.
 *
 * These are not the provider's limit — they only keep obviously impossible
 * figures (0, a stray digit, a size no model renders) out of the queue. Asking
 * for 1200×1200 must reach the gateway as 1200×1200 even though the preset grid
 * in `sizes` only lists 1024² and 2048²; if the provider dislikes a size its own
 * message is more useful than a local "not in the list".
 */
const PIXEL_BOUNDS = { min: 64, max: 8192 }

/**
 * The pixel pair a request will actually use, rounded to even for the encoder.
 *
 * Odd figures are a half-pixel nobody can render, so they are nudged to the
 * nearest even number; everything else is kept verbatim.
 */
export function fitPixels(model, width, height) {
  const even = (value) => Math.round(Number(value) / 2) * 2
  const pair = [even(width), even(height)]
  const { min, max } = PIXEL_BOUNDS
  if (!pair.every((side) => Number.isFinite(side) && side >= min && side <= max)) {
    throw new ParamsError(
      `${labelOf(model)} 的像素尺寸需在 ${min}–${max} 之间，收到 ${sizeLabel(width, height)}`,
      { field: 'size' },
    )
  }
  return pair
}

/**
 * Pixels for one official tier and one ratio.
 *
 * Video tiers are named by their short edge (`1080p` = 1080 high); image tiers
 * are named by their long edge (`2K` ≈ 2048 on the long side). Both are rounded
 * to an even number so encoders never see an odd dimension.
 */
export function pixelsFor(caps, resolutionId, ratio) {
  const tier = (caps?.resolutions ?? []).find((entry) => entry.id === resolutionId)
  const pair = ratioPair(ratio)
  if (!tier || !pair) return null
  const [rw, rh] = pair
  const even = (n) => Math.max(2, Math.round(n / 2) * 2)
  if (caps.kind === 'image') {
    const long = tier.longEdge ?? tier.height
    return rw >= rh ? [even(long), even((long * rh) / rw)] : [even((long * rw) / rh), even(long)]
  }
  const short = tier.height
  return rw >= rh ? [even((short * rw) / rh), even(short)] : [even(short), even((short * rh) / rw)]
}

/** Nearest tier to a legacy pixel size; used only to annotate old requests. */
export function resolutionFor(caps, width, height) {
  const list = caps?.resolutions ?? []
  if (!list.length) return null
  const target = caps.kind === 'image' ? Math.max(Number(width) || 0, Number(height) || 0) : Math.min(Number(width) || 0, Number(height) || 0)
  let best = list[0]
  let distance = Infinity
  for (const entry of list) {
    const value = caps.kind === 'image' ? entry.longEdge ?? entry.height : entry.height
    const d = Math.abs(value - target)
    if (d < distance) {
      best = entry
      distance = d
    }
  }
  return best.id
}

export function durationRange(caps) {
  const range = caps?.duration
  if (range) return { min: Number(range.min), max: Number(range.max), step: Number(range.step) || 1 }
  const list = caps?.durations ?? []
  return list.length ? { min: list[0], max: list[list.length - 1], step: list.length > 1 ? list[1] - list[0] : 1 } : null
}

function checkDuration(caps, model, value) {
  const range = durationRange(caps)
  if (!range) return
  if (!Number.isFinite(value) || value < range.min || value > range.max) {
    const message =
      range.min === range.max
        ? `${labelOf(model)} 只支持 ${range.min} 秒，收到 ${value}`
        : `${labelOf(model)} 时长需在 ${range.min}–${range.max} 秒，收到 ${value}`
    throw new ParamsError(message, {
      field: 'duration',
      allowed: { min: range.min, max: range.max, step: range.step },
    })
  }
  const steps = (value - range.min) / range.step
  if (Math.abs(steps - Math.round(steps)) > 1e-6) {
    throw new ParamsError(`${labelOf(model)} 时长步长为 ${range.step} 秒，收到 ${value}`, {
      field: 'duration',
      allowed: { min: range.min, max: range.max, step: range.step },
    })
  }
}

/**
 * The single place a request becomes a legal parameter set.
 *
 * Two ways to name a size, and the order is always: a stated `resolution` tier,
 * then an exact `width`/`height` pair, then the model's official lowest tier.
 * A resolution the caller named is never replaced — not by pixels, not by a
 * saved default, not by the cheapest band. Pixels are honoured as submitted
 * (1200×1200 is not rounded up to the 2K preset) whenever no tier was named,
 * which is how a chat request for a specific size arrives. Because the panel
 * sends the tier together with the pixels it derived from it, the two always
 * agree there and this order cannot change what the workbench asked for.
 * Fixed-enum models (OpenAI Images) only know their size list and go through
 * the legacy branch.
 *
 * `resolution` is optional on purpose: when the caller says nothing — omitted,
 * blank, or a field full of spaces — the request takes the model's official
 * lowest tier (Seedream `1K`, Seedance `480p`), never the last size a session
 * used. A value the caller did submit wins, folded onto its official spelling
 * (`2k`/`2048` → `2K`, `1080P` → `1080p`); only a value that names a tier the
 * model does not have is an error.
 */
export function normalizeParams(kind, model, params = {}, { protocol } = {}) {
  const caps = capsOf(model)
  if (!caps) {
    const allowed = modelsOf(kind, protocol).map((entry) => entry.id)
    throw new ParamsError(`未知模型：${model}（可用：${allowed.join(' / ')}）`, { field: 'model', allowed })
  }
  if (caps.kind !== kind) {
    throw new ParamsError(`${labelOf(model)} 是${caps.kind === 'image' ? '图片' : '视频'}模型，不能用来生成${kind === 'image' ? '图片' : '视频'}`, {
      field: 'model',
    })
  }
  const tiers = caps.resolutions ?? []
  if (!tiers.length) {
    const sized = withDefaultSize(model, { width: params.width, height: params.height }, {})
    const next = {
      ...params,
      width: Number(sized.width),
      height: Number(sized.height),
      count: params.count === undefined ? caps.defaults.count : Number(params.count),
      watermark: params.watermark === undefined ? caps.defaults.watermark : Boolean(params.watermark),
    }
    if (caps.kind === 'image') next.format = params.format ?? caps.defaults.format
    else next.duration = params.duration === undefined ? caps.defaults.duration : Number(params.duration)
    assertParams(kind, model, next, { protocol })
    return next
  }

  // `resolution` can arrive as `''` from a form nobody filled in, or as
  // `2k` / `1080P` / `2160p` typed by a person. `tierOf` folds all of those
  // onto an official id; `stated` is what separates "said nothing" from "said
  // something this model does not have".
  const stated = filled(params.resolution)
  const statedTier = tierOf(caps, params.resolution)
  const statedRatio = filled(params.ratio)

  const hasPixels =
    Number.isFinite(Number(params.width)) &&
    Number.isFinite(Number(params.height)) &&
    Number(params.width) > 0 &&
    Number(params.height) > 0
  // A stated tier is the size authority: the plugin must use the resolution the
  // caller named. An exact pixel pair is used only when no tier was named, so a
  // request for 1200×1200 still arrives as 1200×1200.
  const explicitSize = hasPixels && !stated

  let resolution
  let ratio
  let width
  let height
  if (stated && !statedTier) {
    throw new ParamsError(`${labelOf(model)} 只支持 ${tiers.map((entry) => entry.id).join(' / ')}，收到 ${stated}`, {
      field: 'resolution',
      allowed: tiers.map((entry) => entry.id),
    })
  }
  if (explicitSize) {
    // The caller named a size: send exactly those pixels. The preset grid is a
    // suggestion, so 1200×1200 is not "illegal" for only listing 1024²/2048².
    ;[width, height] = fitPixels(model, params.width, params.height)
    const derived = ratioFromSize(width, height)
    if (caps.kind === 'video') {
      // Video has no pixel field: the provider takes an official ratio + band,
      // so a pixel pair is mapped onto the closest legal pair. The record then
      // follows what the provider will actually render — 1200×1200 becomes
      // 1080p/1:1, i.e. 1080×1080 — or the work card would claim a size no frame
      // on disk has.
      ratio = (caps.ratios ?? []).includes(derived) ? derived : statedRatio || caps.defaults.ratio
      resolution = resolutionFor(caps, width, height)
      const rendered = pixelsFor(caps, resolution, ratio)
      if (rendered) [width, height] = rendered
    } else {
      ratio = derived ?? caps.defaults.ratio
      resolution = resolutionFor(caps, width, height)
    }
  } else {
    // Unspecified (or blank) takes the official lowest tier; a submitted value
    // is used as submitted, in its official spelling.
    resolution = statedTier ?? lowestResolution(caps)
    ratio = statedRatio || caps.defaults.ratio
    if (!(caps.ratios ?? []).includes(ratio)) {
      throw new ParamsError(`${labelOf(model)} 只支持 ${(caps.ratios ?? []).join(' / ')} 画幅，收到 ${ratio}`, {
        field: 'ratio',
        allowed: caps.ratios,
      })
    }
    ;[width, height] = pixelsFor(caps, resolution, ratio)
  }

  const count = params.count === undefined ? caps.defaults.count : Number(params.count)
  const { min, max } = caps.count
  if (!Number.isInteger(count) || count < min || count > max) {
    throw new ParamsError(`数量超出范围：${min}–${max}`, { field: 'count', allowed: { min, max } })
  }
  const watermark = params.watermark === undefined ? caps.defaults.watermark : Boolean(params.watermark)
  if (watermark && !caps.watermark) {
    throw new ParamsError(`${labelOf(model)} 不支持水印`, { field: 'watermark' })
  }

  const next = { ...params, width, height, resolution, ratio, count, watermark }
  if (caps.kind === 'image') {
    const format = params.format ?? caps.defaults.format
    if (!caps.formats.includes(format)) {
      throw new ParamsError(`${labelOf(model)} 只支持 ${caps.formats.join(' / ')} 格式，收到 ${format}`, {
        field: 'format',
        allowed: caps.formats,
      })
    }
    next.format = format
    const refs = Array.isArray(params.refs) ? params.refs.filter(Boolean) : []
    if (refs.length > caps.refMax) {
      throw new ParamsError(
        caps.refMax === 0
          ? `${labelOf(model)} 不支持参考图，收到 ${refs.length} 张`
          : caps.refMax === 1
            ? `${labelOf(model)} 最多 1 张参考图，收到 ${refs.length} 张`
            : `参考图最多 ${caps.refMax} 张，收到 ${refs.length} 张`,
        { field: 'refs', allowed: caps.refMax },
      )
    }
  } else {
    const duration = params.duration === undefined ? caps.defaults.duration : Number(params.duration)
    checkDuration(caps, model, duration)
    next.duration = duration
    if (!caps.firstFrame && params.firstFrame) throw new ParamsError(`${labelOf(model)} 不支持首帧`, { field: 'firstFrame' })
    if (!caps.lastFrame && params.lastFrame) throw new ParamsError(`${labelOf(model)} 不支持尾帧`, { field: 'lastFrame' })
    if (params.seed !== undefined && params.seed !== null && params.seed !== '' && !caps.seed) {
      throw new ParamsError(`${labelOf(model)} 不支持种子`, { field: 'seed' })
    }
  }
  return next
}

export class ParamsError extends Error {
  constructor(message, { field, allowed } = {}) {
    super(message)
    this.name = 'ParamsError'
    this.code = 'invalid_params'
    this.field = field ?? null
    this.allowed = allowed ?? null
  }
}

/**
 * Default values for a model. Used when a bench session starts and when a model
 * switch leaves a value the new model cannot take (UI-SPEC §6.1).
 */
export function defaults(model) {
  const caps = capsOf(model)
  if (!caps) throw new ParamsError(`未知模型：${model}`, { field: 'model' })
  return {
    model,
    width: caps.defaults.size[0],
    height: caps.defaults.size[1],
    ...(caps.defaults.resolution ? { resolution: lowestResolution(caps) } : {}),
    ...(caps.defaults.ratio ? { ratio: caps.defaults.ratio } : {}),
    count: caps.defaults.count,
    watermark: caps.defaults.watermark,
    ...(caps.kind === 'image' ? { format: caps.defaults.format } : { duration: caps.defaults.duration }),
  }
}

/**
 * Validate a parameter set against the capability table. Throws ParamsError with
 * a Chinese, user-facing message that names the field and the allowed values;
 * the tools surface it verbatim and never reach the gateway.
 */
export function assertParams(kind, model, params = {}, { protocol } = {}) {
  const caps = capsOf(model)
  if (!caps) {
    const allowed = modelsOf(kind, protocol).map((entry) => entry.id)
    throw new ParamsError(`未知模型：${model}（可用：${allowed.join(' / ')}）`, {
      field: 'model',
      allowed,
    })
  }
  if (protocol === 'openai' && kind === 'video') {
    throw new ParamsError('OpenAI 协议只做图片；要出视频请把设置里的接口协议切回 原厂（豆包）', {
      field: 'kind',
    })
  }
  if (caps.kind !== kind) {
    throw new ParamsError(`${labelOf(model)} 是${caps.kind === 'image' ? '图片' : '视频'}模型，不能用来生成${kind === 'image' ? '图片' : '视频'}`, {
      field: 'model',
    })
  }

  const width = Number(params.width)
  const height = Number(params.height)
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    throw new ParamsError(`${labelOf(model)} 需要 width 和 height（像素），例如 ${sizeLabel(...caps.defaults.size)}`, {
      field: 'size',
      allowed: caps.sizes,
    })
  }
  if (!hasSize(caps, width, height)) {
    // Tier models take any sane pixel size (their `sizes` grid is only what the
    // panel pre-fills); a fixed-enum model really does have a closed list.
    if ((caps.resolutions ?? []).length) fitPixels(model, width, height)
    else {
      throw new ParamsError(`尺寸 ${sizeLabel(width, height)} 不在 ${labelOf(model)} 支持列表：${sizeList(caps)}`, {
        field: 'size',
        allowed: caps.sizes,
      })
    }
  }

  const count = params.count === undefined ? caps.defaults.count : Number(params.count)
  const { min, max } = caps.count
  if (!Number.isInteger(count) || count < min || count > max) {
    throw new ParamsError(`数量超出范围：${min}–${max}`, { field: 'count', allowed: { min, max } })
  }

  if (caps.kind === 'image') {
    const format = params.format ?? caps.defaults.format
    if (!caps.formats.includes(format)) {
      throw new ParamsError(`${labelOf(model)} 只支持 ${caps.formats.join(' / ')} 格式，收到 ${format}`, {
        field: 'format',
        allowed: caps.formats,
      })
    }
    const refs = Array.isArray(params.refs) ? params.refs.filter(Boolean) : []
    if (refs.length > caps.refMax) {
      throw new ParamsError(
        caps.refMax === 0
          ? `${labelOf(model)} 不支持参考图，收到 ${refs.length} 张`
          : caps.refMax === 1
            ? `${labelOf(model)} 最多 1 张参考图，收到 ${refs.length} 张`
            : `参考图最多 ${caps.refMax} 张，收到 ${refs.length} 张`,
        { field: 'refs', allowed: caps.refMax },
      )
    }
  } else {
    const duration = params.duration === undefined ? caps.defaults.duration : Number(params.duration)
    if (!caps.durations.includes(duration)) {
      throw new ParamsError(
        caps.durations.length === 1
          ? `${labelOf(model)} 只支持 ${caps.durations[0]} 秒，收到 ${params.duration}`
          : `${labelOf(model)} 只支持 ${caps.durations.join(' / ')} 秒，收到 ${params.duration}`,
        { field: 'duration', allowed: caps.durations },
      )
    }
    if (!caps.firstFrame && params.firstFrame) {
      throw new ParamsError(`${labelOf(model)} 不支持首帧`, { field: 'firstFrame' })
    }
    if (!caps.lastFrame && params.lastFrame) {
      throw new ParamsError(`${labelOf(model)} 不支持尾帧`, { field: 'lastFrame' })
    }
  }

  if (params.seed !== undefined && params.seed !== null && params.seed !== '' && !caps.seed) {
    throw new ParamsError(`${labelOf(model)} 不支持种子`, { field: 'seed' })
  }
  // Only an *enabled* watermark is a problem: `false` is the absence of one, and
  // the panel always sends the checkbox value.
  if (params.watermark === true && !caps.watermark) {
    throw new ParamsError(`${labelOf(model)} 不支持水印`, { field: 'watermark' })
  }

  return true
}

/**
 * Merge a partial parameter set for `model`, keeping every value the model still
 * supports and falling back to `defaults` for the rest. Rows the model does not
 * have (duration for images, format for one-format videos, lastFrame, seed) come
 * back absent so the UI removes the whole row instead of blanking it.
 */
export function reconcile(model, current = {}) {
  const caps = capsOf(model)
  if (!caps) throw new ParamsError(`未知模型：${model}`, { field: 'model' })
  const base = defaults(model)
  const next = { model }
  const tiers = caps.resolutions ?? []
  if (tiers.length) {
    const keepResolution = tiers.some((entry) => entry.id === current.resolution)
    next.resolution = keepResolution ? current.resolution : base.resolution
    const keepRatio = (caps.ratios ?? []).includes(current.ratio)
    next.ratio = keepRatio ? current.ratio : base.ratio
    const [width, height] = pixelsFor(caps, next.resolution, next.ratio) ?? caps.defaults.size
    next.width = width
    next.height = height
  } else {
    const keepSize = hasSize(caps, current.width, current.height)
    next.width = keepSize ? Number(current.width) : base.width
    next.height = keepSize ? Number(current.height) : base.height
  }

  const { min, max } = caps.count
  const keepCount = Number.isInteger(Number(current.count)) && Number(current.count) >= min && Number(current.count) <= max
  next.count = keepCount ? Number(current.count) : base.count
  next.watermark = typeof current.watermark === 'boolean' ? current.watermark : base.watermark

  if (caps.kind === 'image') {
    next.format = caps.formats.includes(current.format) ? current.format : base.format
    const refs = Array.isArray(current.refs) ? current.refs.filter(Boolean).slice(0, caps.refMax) : []
    next.refs = refs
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
