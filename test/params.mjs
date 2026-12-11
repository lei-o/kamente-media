/**
 * Parameter model checks: official tiers, lowest defaults, duration range and
 * the exact body the gateway receives. Runs offline with a stubbed fetch.
 */
import assert from 'node:assert/strict'
import { Gateway } from '../lib/gateway.js'
import { MODEL_CAPS, defaults, normalizeParams, pixelsFor } from '../lib/caps.js'
import { resetForModel } from '../panel/data.js'

const videoDefaults = defaults('doubao-seedance-2.5')
assert.equal(videoDefaults.resolution, '480p', 'video starts at the lowest tier')
assert.equal(videoDefaults.count, 1, 'video starts at one clip')
assert.equal(videoDefaults.duration, 5, 'video starts at the shortest duration')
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

const ten = normalizeParams('video', 'doubao-seedance-2.5', { resolution: '720p', ratio: '16:9', duration: 10, count: 1 })
assert.equal(ten.duration, 10)
assert.throws(
  () => normalizeParams('video', 'doubao-seedance-2.5', { resolution: '720p', ratio: '16:9', duration: 11, count: 1 }),
  /5–10 秒/,
)
assert.throws(
  () => normalizeParams('video', 'doubao-seedance-2.0', { resolution: '4K', ratio: '16:9', duration: 5, count: 1 }),
  /只支持 480p \/ 720p \/ 1080p/,
)
assert.throws(
  () => normalizeParams('video', 'doubao-seedance-2.0', { resolution: '720p', ratio: '16:9', duration: 10, count: 1 }),
  /只支持 5 秒/,
)

const image = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { resolution: '2K', ratio: '1:1', format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.equal(image.width, 2048)
assert.equal(image.height, 2048)
assert.equal(image.resolution, '2K')

const legacy = normalizeParams(
  'image',
  'doubao-seedream-5.5',
  { width: 1200, height: 900, format: 'png', count: 1, refs: [] },
  { protocol: 'kamente' },
)
assert.equal(legacy.width, 1200, 'legacy width/height is preserved')
assert.equal(legacy.height, 900)
assert.equal(legacy.ratio, '4:3')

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
const dalle = resetForModel('dall-e-3', { refs: [{ value: 'a' }, { value: 'b' }], resolution: '2K', ratio: '1:1' }, MODEL_CAPS)
assert.equal(dalle.resolution, undefined, 'a fixed model drops the tier')
assert.equal(dalle.ratio, undefined)
assert.deepEqual(dalle.refs, [], 'DALL·E 3 drops references it cannot take')
assert.equal(dalle.width, 1024)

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
