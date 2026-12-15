/**
 * Parameter model checks: official tiers, lowest defaults, the blank/case
 * fallback that keeps an unspecified resolution on the provider's minimum,
 * duration range and the exact body the gateway receives. Runs offline with a
 * stubbed fetch.
 */
import assert from 'node:assert/strict'
import { Gateway } from '../lib/gateway.js'
import { MODEL_CAPS, defaults, fitPixels, lowestResolution, normalizeParams, pixelsFor, tierOf } from '../lib/caps.js'
import { defaultPair, pixelsFor as panelPixelsFor } from '../panel/data.js'
import { applyImageParams, applyVideoParams, imagePayload, newImageState, newVideoState, videoPayload } from '../panel/workbench.js'
import { regeneratePayload, regenerateSummary } from '../panel/regenerate.js'

const videoDefaults = defaults('doubao-seedance-2.5')
assert.equal(videoDefaults.resolution, '480p', 'video starts at the lowest tier')
assert.equal(videoDefaults.count, 1, 'video starts at one clip')
assert.equal(videoDefaults.duration, 4, 'video starts at the shortest official duration')
assert.equal(videoDefaults.watermark, false)

const imageDefaults = defaults('doubao-seedream-5.5')
assert.equal(imageDefaults.resolution, '1K', 'image starts at the lowest tier')
assert.equal(imageDefaults.count, 1, 'image starts at one picture')
assert.equal(imageDefaults.ratio, '1:1')
assert.equal(imageDefaults.format, 'png')

assert.deepEqual(pixelsFor({ kind: 'video', resolutions: [{ id: '480p', height: 480 }] }, '480p', '16:9'), [854, 480])
assert.deepEqual(pixelsFor({ kind: 'video', resolutions: [{ id: '4K', height: 2160 }] }, '4K', '9:16'), [2160, 3840])
assert.deepEqual(pixelsFor({ kind: 'image', resolutions: [{ id: '2K', longEdge: 2048 }] }, '2K', '1:1'), [2048, 2048])
assert.deepEqual(pixelsFor({ kind: 'image', resolutions: [{ id: '2K', longEdge: 2048 }] }, '2K', '16:9'), [2048, 1152])

const video = normalizeParams(
  'video',
  'doubao-seedance-2.5',
  { resolution: '480p', ratio: '16:9', duration: 7, count: 1 },
  { protocol: 'kamente' },
)
assert.equal(video.width, 854)
assert.equal(video.height, 480)
assert.equal(video.resolution, '480p')
assert.equal(video.ratio, '16:9')
assert.equal(video.duration, 7)

const thirty = normalizeParams('video', 'doubao-seedance-2.5', { resolution: '720p', ratio: '16:9', duration: 30, count: 1 })
assert.equal(thirty.duration, 30)
assert.throws(
  () => normalizeParams('video', 'doubao-seedance-2.5', { resolution: '720p', ratio: '16:9', duration: 31, count: 1 }),
  /4–30 秒/,
)
assert.throws(
  () => normalizeParams('video', 'doubao-seedance-2.5', { resolution: '720p', ratio: '16:9', duration: 3, count: 1 }),
  /4–30 秒/,
)
const fifteen = normalizeParams('video', 'doubao-seedance-2.0', { resolution: '4K', ratio: '16:9', duration: 15, count: 1, lastFrame: 'w_ref' })
assert.equal(fifteen.duration, 15, 'Seedance 2.0 spans 4–15 seconds')
assert.equal(fifteen.resolution, '4K', 'Seedance 2.0 supports 4K')
assert.deepEqual([fifteen.width, fifteen.height], [3840, 2160])
assert.equal(MODEL_CAPS['doubao-seedance-2.0'].lastFrame, true, 'Seedance 2.0 supports first and last frames')
assert.throws(
  () => normalizeParams('video', 'doubao-seedance-2.0', { resolution: '720p', ratio: '16:9', duration: 16, count: 1 }),
  /4–15 秒/,
)

// Official output frame table: resolution + ratio is not a generic short-edge calculation.
const frameTable = [
  ['doubao-seedance-2.5', '480p', '16:9', [854, 480]], ['doubao-seedance-2.0', '480p', '16:9', [864, 496]],
  ['doubao-seedance-2.5', '480p', '9:16', [480, 854]], ['doubao-seedance-2.0', '480p', '9:16', [496, 864]],
  ['doubao-seedance-2.5', '480p', '4:3', [752, 560]], ['doubao-seedance-2.5', '720p', '4:3', [1112, 834]],
  ['doubao-seedance-2.5', '720p', '21:9', [1470, 630]], ['doubao-seedance-2.5', '1080p', '1:1', [1440, 1440]],
  ['doubao-seedance-2.5', '1080p', '21:9', [2206, 946]], ['doubao-seedance-2.5', '4K', '4:3', [3326, 2494]],
  ['doubao-seedance-2.5', '4K', '21:9', [4398, 1886]], ['doubao-seedance-2.0', '4K', '9:16', [2160, 3840]],
]
for (const [model, tier, ratio, pair] of frameTable) {
  assert.deepEqual(pixelsFor(MODEL_CAPS[model], tier, ratio), pair, `${model} ${tier} ${ratio} service frame`)
  assert.deepEqual(panelPixelsFor(MODEL_CAPS[model], tier, ratio), pair, `${model} ${tier} ${ratio} panel frame`)
  assert.deepEqual(defaultPair(MODEL_CAPS[model], tier, ratio), pair, `${model} ${tier} ${ratio} default frame`)
}

const image = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { resolution: '2K', ratio: '1:1', format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.equal(image.width, 2048)
assert.equal(image.height, 2048)
assert.equal(image.resolution, '2K')

// ------------------------------- unspecified / blank → official lowest tier
// A form nobody filled in sends '', '   ' or null, and a person types `1k`,
// `2048`, `1080P`. None of that may fail: blank means "not specified" and takes
// the provider's minimum, while a stated value is used as submitted.
assert.equal(lowestResolution(MODEL_CAPS['doubao-seedream-5.5']), '1K', 'image minimum is 1K')
assert.equal(lowestResolution(MODEL_CAPS['doubao-seedance-2.5']), '480p', 'video minimum is 480p')
assert.equal(lowestResolution(MODEL_CAPS['doubao-seedance-2.0']), '480p')
assert.equal(tierOf(MODEL_CAPS['doubao-seedream-5.5'], '2k'), '2K', 'case folds onto the official id')
assert.equal(tierOf(MODEL_CAPS['doubao-seedream-5.5'], '2048'), '2K', 'a bare pixel figure names its band')
assert.equal(tierOf(MODEL_CAPS['doubao-seedance-2.5'], '1080P'), '1080p')
assert.equal(tierOf(MODEL_CAPS['doubao-seedance-2.5'], '2160p'), '4K')
assert.equal(tierOf(MODEL_CAPS['doubao-seedream-5.5'], '3k'), null, 'an unknown band stays unknown')
assert.equal(tierOf(MODEL_CAPS['doubao-seedream-5.5'], ''), null, 'blank is not a band')

const blankImage = (resolution) =>
  normalizeParams('image', 'doubao-seedream-5.5', { resolution, format: 'png', count: 1, refs: [] }, { protocol: 'kamente' })
for (const blank of [undefined, null, '', '   ']) {
  const out = blankImage(blank)
  assert.equal(out.resolution, '1K', `image resolution ${JSON.stringify(blank)} takes the lowest tier`)
  assert.deepEqual([out.width, out.height], [1024, 1024], `image ${JSON.stringify(blank)} pixels follow 1K/1:1`)
}
assert.deepEqual([blankImage('2k').width, blankImage('2k').height], [2048, 2048], 'a stated 2K still wins')
assert.equal(blankImage(' 4K ').resolution, '4K', 'surrounding spaces are not a rejection')
assert.throws(() => blankImage('3K'), /只支持 1K \/ 2K \/ 4K/, 'an impossible band is still an error')

const blankRatio = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { resolution: '2K', ratio: '', format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.equal(blankRatio.ratio, '1:1', 'a blank ratio falls back to the default aspect')

const legacyBlankTier = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { resolution: '', width: 1200, height: 900, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.deepEqual([legacyBlankTier.width, legacyBlankTier.height], [1200, 900], 'a blank tier keeps legacy pixels')
assert.equal(legacyBlankTier.ratio, '4:3')

const blankVideo = (resolution, model = 'doubao-seedance-2.5') =>
  normalizeParams('video', model, { resolution, ratio: '16:9', duration: 5, count: 1 }, { protocol: 'kamente' })
assert.equal(blankVideo(undefined).resolution, '480p')
assert.equal(blankVideo('').resolution, '480p')
assert.equal(blankVideo('   ').resolution, '480p')
assert.equal(blankVideo('480P').resolution, '480p')
assert.deepEqual([blankVideo('1080P').width, blankVideo('1080P').height], [1920, 1080], 'a stated 1080P is honoured')
assert.equal(blankVideo('2160p').resolution, '4K')
assert.equal(blankVideo('', 'doubao-seedance-2.0').resolution, '480p', '2.0 has the same minimum')
assert.equal(blankVideo('4K', 'doubao-seedance-2.0').resolution, '4K', '2.0 accepts 4K too')

const legacy = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { width: 1200, height: 900, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.equal(legacy.width, 1200, 'legacy width/height is preserved')
assert.equal(legacy.height, 900)
assert.equal(legacy.ratio, '4:3')

// ------------------------------- an exact pixel size is honoured as submitted
// The preset grid only lists 1024² / 2048²; a request for 1200×1200 used to be
// refused, so the caller fell back to 2K and the user got 2048×2048.
const square = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { width: 1200, height: 1200, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.deepEqual([square.width, square.height], [1200, 1200], '1200×1200 survives normalization')
assert.equal(square.ratio, '1:1', 'the aspect is read off the pixels')
assert.equal(square.resolution, '1K', 'the tier is only an annotation for the record')

const wide = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { width: 1600, height: 900, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.deepEqual([wide.width, wide.height], [1600, 900], 'a size outside the preset grid is still sent')
assert.equal(wide.ratio, '16:9')

const oddPixels = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { width: 1201, height: 901, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.deepEqual([oddPixels.width, oddPixels.height], [1202, 902], 'odd sides round to the nearest even pixel')

// Pixels beat a bare ratio (the ratio is derived from them) …
const withRatio = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { width: 1200, height: 1200, ratio: '16:9', format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.deepEqual([withRatio.width, withRatio.height], [1200, 1200])
assert.equal(withRatio.ratio, '1:1')

// A named tier is never replaced by pixels: whoever says 2K gets 2K, even when it
// also sent a pixel pair that disagrees. This is the rule for both kinds.
const tierBeatsPixels = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { resolution: '2K', ratio: '1:1', width: 1200, height: 1200, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.deepEqual([tierBeatsPixels.width, tierBeatsPixels.height], [2048, 2048], 'the named tier is the size authority')
assert.equal(tierBeatsPixels.resolution, '2K')

const videoTierBeatsPixels = normalizeParams(
  'video',
  'doubao-seedance-2.5',
  { resolution: '720p', width: 1920, height: 1080, duration: 5, count: 1 },
  { protocol: 'kamente' },
)
assert.equal(videoTierBeatsPixels.resolution, '720p', 'video follows the same order')
assert.deepEqual([videoTierBeatsPixels.width, videoTierBeatsPixels.height], [1280, 720])

// …and when they agree (what the workbench always sends) nothing moves.
const coherent = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { resolution: '2K', ratio: '1:1', width: 2048, height: 2048, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.deepEqual([coherent.width, coherent.height], [2048, 2048], 'the workbench payload is unchanged')
assert.equal(coherent.resolution, '2K')

assert.deepEqual(fitPixels('doubao-seedream-5.5', 1200, 1200), [1200, 1200])
assert.throws(() => fitPixels('doubao-seedream-5.5', 20, 20), /64–8192/, 'impossible pixels stay refused')
assert.throws(() => fitPixels('doubao-seedream-5.5', 20000, 20000), /64–8192/)

// ------------------------------- the workbench is pixels-only
// 工作台的尺寸只有一套：`width`/`height`。档位按钮只是往输入框里填一组数字，
// 请求里不再出现 `resolution`，所以 1:1 的 1200×1200 和 2048×2048 走的是同一条路。
assert.equal(MODEL_CAPS['doubao-seedream-5.5'].customSize, true, 'image models take free pixels')
assert.equal(MODEL_CAPS['doubao-seedance-2.5'].customSize, undefined, 'video maps pixels, so no custom mode')

const panelImage = imagePayload({
  model: 'doubao-seedream-5.5',
  prompt: '白底产品图',
  width: 1200,
  height: 1200,
  ratio: '1:1',
  format: 'png',
  count: 1,
  watermark: false,
  seed: '',
  refs: [],
})
assert.equal('resolution' in panelImage, false, '工作台的图片请求不带 resolution')
assert.deepEqual([panelImage.width, panelImage.height], [1200, 1200], '要多少像素就发多少像素')
const normalizedPanelImage = normalizeParams('image', 'doubao-seedream-5.5', panelImage, { protocol: 'kamente' })
assert.deepEqual([normalizedPanelImage.width, normalizedPanelImage.height], [1200, 1200])
assert.equal(normalizedPanelImage.ratio, '1:1', '画幅从像素读出来')

const panelVideo = videoPayload({
  model: 'doubao-seedance-2.5',
  prompt: '镜头缓推',
  width: 1280,
  height: 720,
  ratio: '16:9',
  tier: '720p',
  duration: 5,
  count: 1,
  watermark: false,
  seed: '',
  firstFrame: null,
  lastFrame: null,
})
assert.equal(panelVideo.resolution, '720p', '视频仍然按官方档位发——它没有像素字段')

// Re-sending an existing work must keep its pixels instead of falling back to a tier preset.
const imageSpec = MODEL_CAPS['doubao-seedream-5.5']
const replayed = applyImageParams(imageSpec, newImageState(imageSpec, 'doubao-seedream-5.5'), {
  resolution: '1K', ratio: '1:1', width: 1200, height: 1200, count: 1, format: 'png', watermark: false,
})
assert.deepEqual([replayed.width, replayed.height], [1200, 1200], 'a 1200×1200 work stays 1200×1200')
assert.equal(replayed.tier, '1K')
assert.equal(replayed.custom, true, 'a non-preset pixel pair is shown as custom, not as the 1K preset')
const presetRun = applyImageParams(imageSpec, newImageState(imageSpec, 'doubao-seedream-5.5'), {
  resolution: '2K', ratio: '16:9', width: 2048, height: 1152, count: 1, format: 'png',
})
assert.deepEqual([presetRun.width, presetRun.height], [2048, 1152], 'a preset run keeps its pixels too')
assert.equal(presetRun.custom, false, 'an official tier + ratio pair stays in tier mode')

const videoSpec = MODEL_CAPS['doubao-seedance-2.5']
const videoRun = applyVideoParams(videoSpec, newVideoState(videoSpec, 'doubao-seedance-2.5'), {
  resolution: '720p', ratio: '16:9', width: 1280, height: 720, duration: 5, count: 1, watermark: false,
})
assert.equal(videoRun.tier, '720p', 'video keeps its official band')
assert.deepEqual([videoRun.width, videoRun.height], [1280, 720])
assert.deepEqual(defaultPair(imageSpec, '2K', '16:9'), [2048, 1152], 'panel pixels mirror the service calculation')
assert.deepEqual(defaultPair(MODEL_CAPS['gpt-image-1']), [1024, 1024], 'fixed-enum models use their own default size')
const dalleState = newImageState(MODEL_CAPS['dall-e-3'], 'dall-e-3')
assert.equal(dalleState.tier, null, 'a fixed model has no resolution tier')
assert.equal(dalleState.ratio, null)
assert.deepEqual(dalleState.refs, [], 'a fresh state starts without references')

// Video has no pixel field: a pixel pair is mapped onto the nearest official pair.
const videoPixels = normalizeParams('video', 'doubao-seedance-2.5', { width: 1920, height: 1080, duration: 5, count: 1 })
assert.equal(videoPixels.resolution, '1080p')
assert.equal(videoPixels.ratio, '16:9')
assert.deepEqual([videoPixels.width, videoPixels.height], [1920, 1080])

// …and the record follows that mapped pair, because no frame on disk is 1200×1200.
const videoSquare = normalizeParams('video', 'doubao-seedance-2.5', { width: 1200, height: 1200, duration: 5, count: 1 })
assert.equal(videoSquare.resolution, '1080p', 'the nearest band is 1080p')
assert.equal(videoSquare.ratio, '1:1')
assert.deepEqual([videoSquare.width, videoSquare.height], [1440, 1440], 'the record matches the official 1080p 1:1 frame')

const videoFourK = normalizeParams('video', 'doubao-seedance-2.5', { width: 3840, height: 2160, duration: 5, count: 1 })
assert.equal(videoFourK.resolution, '4K')
assert.deepEqual([videoFourK.width, videoFourK.height], [3840, 2160])

// Fixed-enum models keep their own size grid and never grow a tier/ratio field.
const fixed = normalizeParams(
  'image',
  'gpt-image-1',
  { width: 1024, height: 1024, format: 'png', count: 1, refs: [] },
  { protocol: 'openai' },
)
assert.equal(fixed.resolution, undefined)
assert.equal(fixed.ratio, undefined)
assert.equal(fixed.width, 1024)
assert.throws(
  () =>
    normalizeParams(
      'image',
      'gpt-image-1',
      { width: 1200, height: 1200, format: 'png', count: 1, refs: [] },
      { protocol: 'openai' },
    ),
  /不在 GPT Image 1 支持列表/,
  'a fixed-enum model keeps refusing sizes outside its list',
)
assert.equal(dalleState.width, 1024)

// ---------------------------------------------------------------- gateway
let captured = null
globalThis.fetch = async (url, options) => {
  captured = { url: String(url), body: JSON.parse(options.body) }
  const payload = String(url).includes('/images/generations')
    ? { data: [{ url: 'http://fake.local/i.png' }] }
    : { id: 'task_1', status: 'queued' }
  return { ok: true, status: 200, text: async () => JSON.stringify(payload) }
}
const gateway = new Gateway({
  config: () => ({ baseURL: 'http://fake.local/api/v3', protocol: 'kamente' }),
  key: async () => 'test-key',
})

await gateway.createVideo({
  model: 'doubao-seedance-2.5',
  prompt: '镜头缓慢推近',
  resolution: video.resolution,
  ratio: video.ratio,
  width: video.width,
  height: video.height,
  duration: video.duration,
})
assert.equal(captured.body.resolution, '480p', 'resolution is a top-level field')
assert.equal(captured.body.ratio, '16:9')
assert.equal(captured.body.duration, 7)
assert.ok(!String(captured.body.content[0].text).includes('--resolution'), 'no prompt flags')

// Re-generating preserves the original model and generation settings while replacing the prompt.
const imageWork = { id: 'w_img', kind: 'image', model: 'doubao-seedream-5.5', prompt: '  原图  ', params: { width: 1200, height: 900, resolution: '1K', ratio: '4:3', count: 4, format: 'png', watermark: false, seed: 17 } }
const regenImage = regeneratePayload(imageWork, '  新图片提示词  ')
assert.equal(regenImage.kind, 'image')
assert.equal(regenImage.prompt, '新图片提示词')
assert.deepEqual([regenImage.width, regenImage.height], [1200, 900], 'image pixels survive re-generation')
assert.equal('resolution' in regenImage, false, 'the old tier cannot override the original pixels')
assert.equal(regenImage.count, 4)
assert.equal(regenImage.format, 'png')
assert.equal(regenImage.seed, 17)
assert.deepEqual(regenImage.refs, [], 'a fresh image request has no leaked reference list')
assert.equal(imageWork.prompt, '  原图  ', 'the original work is not mutated')
const videoWork = { id: 'w_vid', kind: 'video', model: 'doubao-seedance-2.5', prompt: '原视频', params: { width: 1280, height: 720, resolution: '720p', ratio: '16:9', duration: 30, count: 2, watermark: false, seed: 9 } }
const regenVideo = regeneratePayload(videoWork)
assert.equal(regenVideo.kind, 'video')
assert.equal(regenVideo.prompt, '原视频')
assert.equal(regenVideo.model, 'doubao-seedance-2.5')
assert.equal(regenVideo.resolution, '720p')
assert.equal(regenVideo.ratio, '16:9')
assert.equal(regenVideo.duration, 30)
assert.equal(regenVideo.count, 2)
assert.equal(regeneratePayload({ kind: 'film', model: null }, 'x'), null, 'films are not regenerated as a model call')
assert.equal(regenerateSummary(videoWork, { models: MODEL_CAPS }), 'Seedance 2.5 · 720p · 16:9 · 30 秒 · 2 条')
assert.equal(regenerateSummary(imageWork, { models: MODEL_CAPS }), 'Seedream 5.5 · 1200×900 · PNG · 4 张')
assert.equal(regenerateSummary({ kind: 'video', model: 'doubao-seedance-2.5', params: { width: 1280, height: 720, duration: 5, count: 1 } }, { models: MODEL_CAPS }), 'Seedance 2.5 · 1280×720 · 5 秒 · 1 条')

await gateway.generateImages({
  model: 'doubao-seedream-5.5',
  prompt: '白底产品图',
  width: image.width,
  height: image.height,
  format: 'png',
  count: 1,
})
assert.equal(captured.body.size, '2048x2048')
assert.equal(captured.body.n, 1)

console.log('params ok')
