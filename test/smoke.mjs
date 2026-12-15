/**
 * Offline smoke test: service + queue + works store against a fake gateway.
 * Run with `node test/smoke.mjs`. No network, no credentials, no ffmpeg needed.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, readdir, stat, writeFile } from 'node:fs/promises'
import { Service } from '../lib/server.js'
import { fileKeyAdapter } from '../lib/config.js'
import { startFakeGateway } from './fake-gateway.mjs'

// 1×1 PNG, 72 bytes: the import path sniffs real bytes, so the fixture must be
// a real image (the DSH store has no file extensions to go by).
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==',
  'base64',
)

let passed = 0
let failed = 0
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1
      console.log(`  ok   ${name}`)
    })
    .catch((error) => {
      failed += 1
      console.log(`  FAIL ${name}\n       ${error.message}`)
    })
}

async function waitForTask(service, id, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const task = service.queue.get(id)
    if (task && ['done', 'failed', 'cancelled', 'interrupted'].includes(task.phase)) return task
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`task ${id} did not finish`)
}

const stateDir = await mkdtemp(path.join(os.tmpdir(), 'kamente-smoke-'))
const gateway = await startFakeGateway()

const service = new Service({
  stateDir,
  config: {
    baseURL: `http://127.0.0.1:${gateway.port}`,
    outputDir: path.join(stateDir, 'out'),
    maxConcurrent: 4,
    port: 0,
  },
  keys: fileKeyAdapter(path.join(stateDir, 'api-key')),
  importRoot: path.join(stateDir, 'attachments'),
})
await service.start({ port: 0 })
await service.configStore.setKey('test-key')

const base = `http://127.0.0.1:${service.port}`
const token = service.token
const api = async (pathname, init = {}) => {
  const res = await fetch(`${base}${pathname}`, {
    ...init,
    headers: {
      'content-type': 'application/json',
      'x-kamente-token': token,
      ...(init.headers ?? {}),
    },
  })
  const text = await res.text()
  let body = null
  try {
    body = text ? JSON.parse(text) : null
  } catch {
    body = { raw: text }
  }
  return { status: res.status, body, headers: res.headers }
}

console.log(`service on ${base}, state ${stateDir}`)

await check('GET /health answers with the port', async () => {
  const res = await api('/health')
  assert.equal(res.status, 200)
  assert.equal(res.body.port, service.port)
})

await check('GET /api/config reports the key as configured', async () => {
  const res = await api('/api/config')
  assert.equal(res.status, 200)
  assert.equal(res.body.key.configured, true)
  assert.equal(res.body.config.maxConcurrent, 4)
})

// 0.2.44：把「本机服务」的几个失败面收窄。每条都对应一个真实可被利用的默认值。
await check('the key mask needs the write token', async () => {
  const open = await fetch(`${base}/api/config`)
  const openBody = await open.json()
  assert.equal(openBody.key.configured, true, 'still says a key exists')
  assert.equal(openBody.key.hint, '', 'but shows no preview without the token')
  const authed = await api('/api/config')
  assert.match(authed.body.key.hint, /\*/, 'the panel (proxy adds the token) keeps its mask')
})

await check('a foreign Host header is refused', async () => {
  const raw = (hostHeader) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: service.port, path: '/health', headers: { host: hostHeader } },
        (res) => {
          res.resume()
          resolve(res.statusCode)
        },
      )
      req.on('error', reject)
      req.end()
    })
  assert.equal(await raw(`127.0.0.1:80@evil.example`), 403, 'userinfo is not a hostname')
  assert.equal(await raw('evil.example:47321'), 403)
  assert.equal(await raw(`127.0.0.1:${service.port}`), 200)
})

await check('testing a connection cannot ship the saved key anywhere', async () => {
  const noFlag = await api('/api/test', {
    method: 'POST',
    body: JSON.stringify({ baseURL: `http://127.0.0.1:${gateway.port}` }),
  })
  assert.equal(noFlag.status, 400, 'the saved key needs an explicit useSaved')
  assert.match(noFlag.body.message, /useSaved/)

  const insecure = await api('/api/test', {
    method: 'POST',
    body: JSON.stringify({ baseURL: 'http://evil.example/v1', useSaved: true }),
  })
  assert.equal(insecure.status, 400)
  assert.match(insecure.body.message, /https/)

  const explicit = await api('/api/test', {
    method: 'POST',
    body: JSON.stringify({ baseURL: `http://127.0.0.1:${gateway.port}`, useSaved: true }),
  })
  assert.equal(explicit.status, 200, 'loopback http is still fine for a local relay')
})

await check('background music cannot smuggle an ffmpeg protocol', async () => {
  const res = await api('/api/films', {
    method: 'POST',
    body: JSON.stringify({ clips: [{ workId: 'w_a' }, { workId: 'w_b' }], audio: { music: 'concat:http://evil.example/a' } }),
  })
  assert.equal(res.status, 400)
  assert.match(res.body.message, /本地文件/)
})

await check('tool results carry paths, not signed URLs', async () => {
  const { buildTools } = await import('../lib/tools.js')
  const works = buildTools({
    api: {
      work: async () => ({
        work: {
          id: 'w1',
          files: [{ rel: 'a.png', url: '/api/file?path=a.png&t=SECRET', downloadUrl: '/api/file?t=SECRET' }],
          poster: { rel: 'p.png', url: '/api/file?t=SECRET' },
        },
      }),
      works: async () => ({ items: [{ id: 'w1', files: [{ rel: 'a.png', url: '/api/file?t=SECRET' }] }], nextCursor: null, total: 1 }),
    },
    getConfig: async () => ({}),
  }).find((tool) => tool.name === 'kamente_works')
  for (const args of [{ action: 'get', id: 'w1' }, { action: 'list' }]) {
    const value = await works.run(args)
    assert.ok(!JSON.stringify(value).includes('SECRET'), 'the write token must not travel with a tool result')
  }
})

await check('GET /api/caps lists four models', async () => {
  const res = await api('/api/caps')
  assert.equal(Object.keys(res.body.models).length, 4)
})

// 0.2.24: 默认分辨率存在 config 里，且只能落在当前模型支持的尺寸上。
await check('default sizes are clamped to what the model supports', async () => {
  const { normalizeConfig } = await import('../lib/config.js')
  assert.equal(normalizeConfig({}).defaultImageSize, '1280x720')
  assert.equal(normalizeConfig({}).defaultVideoSize, '1920x1080')
  assert.equal(normalizeConfig({ defaultImageSize: '1024x1024' }).defaultImageSize, '1024x1024')
  assert.equal(normalizeConfig({ defaultImageSize: '1280×720' }).defaultImageSize, '1280x720')
  assert.equal(normalizeConfig({ defaultImageSize: '9999x9999' }).defaultImageSize, '1280x720')
  assert.equal(normalizeConfig({ defaultVideoSize: '720x1280' }).defaultVideoSize, '720x1280')
  // Seedream 5.0 没有 2048×2048：回落到它自己的默认
  assert.equal(
    normalizeConfig({ imageModel: 'doubao-seedream-5.0', defaultImageSize: '2048x2048' }).defaultImageSize,
    '1280x720',
  )
  // OpenAI 线格式没有视频模型，视频默认尺寸跟着空
  const openai = normalizeConfig({ protocol: 'openai' })
  assert.equal(openai.videoModel, '')
  assert.equal(openai.defaultVideoSize, '')
  // 线格式换了、模型还是 Seedream（网关的 /v1 就是这样）：尺寸继续按它自己的能力表走
  assert.equal(openai.defaultImageSize, '1280x720')
  // 真换成 OpenAI 自己的图片模型时，尺寸跟着那个模型
  assert.equal(normalizeConfig({ protocol: 'openai', imageModel: 'gpt-image-1' }).defaultImageSize, '1024x1024')
})

await check('illegal size is rejected locally, without touching the gateway', async () => {
  const before = gateway.calls.length
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'doubao-seedream-5.5',
      prompt: '测试',
      width: 20000,
      height: 20000,
      count: 1,
    }),
  })
  assert.equal(res.status, 400)
  assert.equal(res.body.code, 'invalid_params')
  assert.match(res.body.message, /20000×20000/)
  assert.match(res.body.message, /64–8192/)
  assert.equal(gateway.calls.length, before, 'gateway must not be called')
})

await check('Seedance 2.0 accepts 4–15 seconds and rejects 16', async () => {
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'video',
      model: 'doubao-seedance-2.0',
      prompt: '测试',
      width: 1280,
      height: 720,
      duration: 16,
      count: 1,
    }),
  })
  assert.equal(res.status, 400)
  assert.match(res.body.message, /4–15 秒，收到 16/)
})

await check('image generation writes 4 files and one work', async () => {
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'doubao-seedream-5.5',
      prompt: '雨夜霓虹街头',
      width: 1200,
      height: 900,
      format: 'png',
      count: 4,
    }),
  })
  assert.equal(res.status, 200)
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done')
  assert.equal(task.progress, 1)
  const work = await service.store.get(task.result.workId)
  assert.equal(work.files.length, 4)
  assert.equal(work.params.width, 1200)
  for (const file of work.files) {
    const info = await stat(service.store.abs(file.rel))
    assert.ok(info.size > 0, `${file.rel} is empty`)
  }
  const works = await api('/api/works')
  assert.equal(works.body.items.length, 1)
  assert.ok(works.body.items[0].files[0].url.includes('/api/file?path='))
})

// 0.2.24: 不传 width/height = 用设置里的默认分辨率；请求点名别的模型时按那个模型再夹一次。
await check('a request without a size starts at the lowest official tier', async () => {
  const { withDefaultSize } = await import('../lib/caps.js')
  const fitted = withDefaultSize('doubao-seedream-5.0', {}, { defaultImageSize: '2048x2048' })
  assert.deepEqual([fitted.width, fitted.height], [1280, 720], '默认尺寸该模型没有时回落到它自己的默认')
  const kept = withDefaultSize('doubao-seedream-5.5', { width: 720, height: 1280 }, { defaultImageSize: '1200x900' })
  assert.deepEqual([kept.width, kept.height], [720, 1280], '传了尺寸就不该动它')
  const half = withDefaultSize('doubao-seedream-5.5', { width: 720 }, { defaultImageSize: '1200x900' })
  assert.deepEqual([half.width, half.height], [1200, 900], '只传一半等于没传')

  await api('/api/config', { method: 'POST', body: JSON.stringify({ defaultImageSize: '1200x900' }) })
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({ kind: 'image', model: 'doubao-seedream-5.5', prompt: '不传尺寸', count: 1 }),
  })
  assert.equal(res.status, 200)
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const work = await service.store.get(task.result.workId)
  assert.equal(`${work.params.width}x${work.params.height}`, '1024x1024', '最低档 1K / 1:1')
  assert.equal(work.params.resolution, '1K')
  assert.equal(work.params.ratio, '1:1')
  await api('/api/config', { method: 'POST', body: JSON.stringify({ defaultImageSize: '1280x720' }) })
})

await check('video generation polls, downloads and records the duration', async () => {
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'video',
      model: 'doubao-seedance-2.5',
      prompt: '清晨的咖啡杯',
      width: 1920,
      height: 1080,
      duration: 5,
      count: 1,
    }),
  })
  assert.equal(res.status, 200)
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const work = await service.store.get(task.result.workId)
  assert.equal(work.kind, 'video')
  assert.equal(work.durationSec, 5)
  const info = await stat(service.store.abs(work.files[0].rel))
  assert.ok(info.size > 0)
})

await check('video resolution is a top-level field, never a prompt flag', async () => {
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'video',
      model: 'doubao-seedance-2.5',
      prompt: '参数检查',
      resolution: '480p',
      ratio: '9:16',
      duration: 7,
      count: 1,
    }),
  })
  assert.equal(res.status, 200)
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const call = gateway.calls.filter((entry) => entry.path === '/contents/generations/tasks' && entry.method === 'POST').at(-1)
  assert.equal(call.body.resolution, '480p')
  assert.equal(call.body.ratio, '9:16')
  assert.equal(call.body.duration, 7)
  assert.ok(!String(call.body.content?.[0]?.text).includes('--resolution'), 'no prompt flags')
  const work = await service.store.get(task.result.workId)
  assert.equal(work.params.resolution, '480p')
  assert.equal(work.params.width, 480)
  assert.equal(work.params.height, 854)
})

await check('image resolution is mapped to an official pixel size', async () => {
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'doubao-seedream-5.5',
      prompt: '参数检查',
      resolution: '2K',
      ratio: '1:1',
      format: 'png',
      count: 1,
    }),
  })
  assert.equal(res.status, 200)
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const call = gateway.calls.filter((entry) => entry.path === '/images/generations' && entry.method === 'POST').at(-1)
  assert.equal(call.body.size, '2048x2048')
  const work = await service.store.get(task.result.workId)
  assert.equal(work.params.resolution, '2K')
  assert.equal(work.params.width, 2048)
})

// 0.2.60: 用户点名像素尺寸时按原值发，不再被 1K/2K 预设顶掉（要 1200×1200 就给 1200×1200）。
await check('an exact pixel size is used as submitted', async () => {
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'doubao-seedream-5.5',
      prompt: '方图，正中一只白瓷杯',
      width: 1200,
      height: 1200,
      format: 'png',
      count: 1,
    }),
  })
  assert.equal(res.status, 200)
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const call = gateway.calls.filter((entry) => entry.path === '/images/generations' && entry.method === 'POST').at(-1)
  assert.equal(call.body.size, '1200x1200', 'the provider gets the requested pixels, not the 2K preset')
  const work = await service.store.get(task.result.workId)
  assert.equal(`${work.params.width}x${work.params.height}`, '1200x1200')
  assert.equal(work.params.ratio, '1:1', 'the aspect is read off the pixels')
})

await check('a gateway failure leaves a failed work and a readable message', async () => {
  const broken = await startFakeGateway({ failImage: true })
  await service.configStore.patch({ baseURL: `http://127.0.0.1:${broken.port}` })
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'doubao-seedream-5.5',
      prompt: '失败用例',
      width: 1024,
      height: 1024,
      count: 1,
    }),
  })
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'failed')
  assert.match(task.error, /图片生成失败/)
  await broken.close()
  await service.configStore.patch({ baseURL: `http://127.0.0.1:${gateway.port}` })
})

await check('/api/file refuses path traversal', async () => {
  const res = await fetch(`${base}/api/file?path=${encodeURIComponent('../../etc/passwd')}&t=${token}`)
  assert.equal(res.status, 403)
})

await check('/api/file without the token is refused', async () => {
  const works = await api('/api/works')
  const url = works.body.items[0].files[0].url.replace(/&t=[^&]+/, '')
  const res = await fetch(`${base}${url}`)
  assert.equal(res.status, 403)
})

await check('/api/file serves bytes with Range support', async () => {
  const works = await api('/api/works')
  const url = works.body.items[0].files[0].url
  const res = await fetch(`${base}${url}`, { headers: { range: 'bytes=0-3' } })
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-range').startsWith('bytes 0-3/'), true)
})

await check('writes without the token are refused', async () => {
  const res = await fetch(`${base}/api/generate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ kind: 'image', model: 'doubao-seedream-5.5', prompt: 'x', width: 1024, height: 1024, count: 1 }),
  })
  assert.equal(res.status, 401)
})

await check('record delete keeps the file, file delete keeps the record', async () => {
  const works = await api('/api/works')
  const first = works.body.items[0]
  const removed = await api(`/api/works/${first.id}?mode=record`, { method: 'DELETE' })
  assert.equal(removed.status, 200)
  await assert.doesNotReject(stat(service.store.abs(first.files[0].rel)))

  const rest = await api('/api/works')
  const second = rest.body.items[0]
  const filesGone = await api(`/api/works/${second.id}?mode=files`, { method: 'DELETE' })
  assert.equal(filesGone.body.work.status, 'missing')
  await assert.rejects(stat(service.store.abs(second.files[0].rel)))
  const still = await api(`/api/works/${second.id}`)
  assert.equal(still.body.work.status, 'missing')
})

await check('batch delete removes files and records in one call', async () => {
  const made = []
  for (const prompt of ['批量删除 A', '批量删除 B']) {
    const res = await api('/api/generate', {
      method: 'POST',
      body: JSON.stringify({ kind: 'image', model: 'doubao-seedream-5.5', prompt, width: 1024, height: 1024, count: 1 }),
    })
    assert.equal(res.status, 200)
    const task = await waitForTask(service, res.body.task.id)
    assert.equal(task.phase, 'done', task.error ?? '')
    made.push(await service.store.get(task.result.workId))
  }
  const before = (await api('/api/works')).body.items.length
  const gone = await api('/api/works/delete', {
    method: 'POST',
    body: JSON.stringify({ ids: made.map((work) => work.id) }),
  })
  assert.equal(gone.status, 200)
  assert.equal(gone.body.mode, 'both', 'batch delete defaults to 彻底删除')
  assert.deepEqual([...gone.body.removed].sort(), made.map((work) => work.id).sort())
  assert.ok(gone.body.bytes > 0, 'the answer has to report what was freed')
  for (const work of made) {
    await assert.rejects(stat(service.store.abs(work.files[0].rel)), 'the file has to be gone from disk')
    assert.equal((await api(`/api/works/${work.id}`)).status, 404)
  }
  assert.equal((await api('/api/works')).body.items.length, before - 2)
})

await check('batch delete refuses an empty list and names ids it never had', async () => {
  const empty = await api('/api/works/delete', { method: 'POST', body: JSON.stringify({ ids: [] }) })
  assert.equal(empty.status, 400)
  const odd = await api('/api/works/delete', {
    method: 'POST',
    body: JSON.stringify({ ids: ['w_nope', 'w_nope_2'], mode: 'both' }),
  })
  assert.equal(odd.status, 200)
  assert.deepEqual(odd.body.removed, [])
  assert.deepEqual(odd.body.unknown, ['w_nope', 'w_nope_2'])
})

await check('startup marks records whose files vanished as missing', async () => {
  await service.store.reconcile()
  const items = await service.store.all()
  assert.ok(items.some((item) => item.status === 'missing'))
})

await check('ideas.json ships 40 entries', async () => {
  const res = await api('/api/ideas')
  assert.equal(res.body.items.length, 40)
  const counts = res.body.items.reduce((acc, item) => {
    acc[item.category] = (acc[item.category] ?? 0) + 1
    return acc
  }, {})
  assert.deepEqual(counts, { camera: 12, shot: 10, tempo: 8, style: 10 })
})

await check('favorites and folders survive a round trip', async () => {
  const works = await api('/api/works')
  const target = works.body.items[0]
  await api(`/api/works/${target.id}/favorite`, {
    method: 'POST',
    body: JSON.stringify({ favorite: true, folder: '客户 A 提案' }),
  })
  const favorites = await api('/api/favorites?folder=' + encodeURIComponent('客户 A 提案'))
  assert.equal(favorites.body.items.length, 1)
  assert.ok(favorites.body.folders.includes('客户 A 提案'))
})

await check('the service is an API: / probes and unknown paths 404', async () => {
  const root = await fetch(`${base}/`)
  assert.equal(root.status, 200)
  const doc = await root.json()
  assert.equal(doc.ok, true)
  assert.match(doc.version, /^\d+\.\d+\.\d+$/)
  assert.ok(doc.hint.includes('Kmedia'))

  const nothing = await fetch(`${base}/app.js`)
  assert.equal(nothing.status, 404)
})

await check('a film trim window is validated before any ffmpeg work', async () => {
  const clips = await api('/api/works?kind=video')
  const first = clips.body.items[0]?.id
  if (!first) {
    console.log('       (needs a video work — skipped)')
    return
  }
  // The same clip twice is a legal two-clip film, so one video is enough here.
  const other = clips.body.items[1]?.id ?? first
  const bad = await api('/api/films', {
    method: 'POST',
    body: JSON.stringify({ clips: [{ workId: first, in: 3, out: 1 }, { workId: other }] }),
  })
  assert.equal(bad.status, 400)
  assert.match(bad.body.message, /终点必须大于起点/)

  const negative = await api('/api/films', {
    method: 'POST',
    body: JSON.stringify({ clips: [{ workId: first, in: -1 }, { workId: other }] }),
  })
  assert.equal(negative.status, 400)
  assert.match(negative.body.message, /不能是负数/)
})

await check('the write token survives a service restart', async () => {
  // A settings save re-instantiates the plugin, which restarts the service. The
  // token used to be generated per instance, so the panel's next POST answered
  // `401 缺少或错误的 X-Kamente-Token` right after the user had saved the key.
  const restarted = new Service({
    stateDir,
    config: {
      baseURL: `http://127.0.0.1:${gateway.port}`,
      outputDir: path.join(stateDir, 'out'),
      maxConcurrent: 4,
      port: 0,
    },
    keys: fileKeyAdapter(path.join(stateDir, 'api-key')),
  })
  await restarted.start({ port: 0 })
  try {
    assert.equal(restarted.token, token, 'a restart must reuse the token from the state directory')
    const res = await fetch(`http://127.0.0.1:${restarted.port}/api/config`, { headers: { 'x-kamente-token': token } })
    assert.equal(res.status, 200, 'the token the panel already holds must still be accepted')
  } finally {
    await restarted.stop()
  }
})

await check('a refused host mirror does not fail the save (HMR nesting)', async () => {
  // DSH runs an HMR transaction when a bundle is installed in place. The plugin's
  // own HTTP server is created inside that transaction, so every later
  // `configEditor.edit()` inherits the context and is refused with
  // "HMR transactions cannot be nested" — the save must not become a 500.
  const refused = new Service({
    stateDir,
    config: {
      baseURL: `http://127.0.0.1:${gateway.port}`,
      outputDir: path.join(stateDir, 'out'),
      maxConcurrent: 4,
      port: 0,
    },
    keys: fileKeyAdapter(path.join(stateDir, 'api-key')),
    persist: async () => {
      throw new Error('HMR transactions cannot be nested')
    },
  })
  await refused.start({ port: 0 })
  try {
    const res = await fetch(`http://127.0.0.1:${refused.port}/api/config`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-kamente-token': token },
      body: JSON.stringify({ protocol: 'openai' }),
    })
    assert.equal(res.status, 200, 'the local write must still succeed')
    const body = await res.json()
    assert.equal(body.config.protocol, 'openai')
    assert.equal(body.patch.ok, false, 'the panel needs to know the mirror is stale')
    assert.match(body.patch.message, /nested/)
    assert.equal(refused.configStore.get().protocol, 'openai', 'the service must honour it anyway')
  } finally {
    await refused.stop()
  }
})

await check('OpenAI Images 协议：模型面、文生图、参考图（edits）都对', async () => {
  const off = await api('/api/config', {
    method: 'POST',
    body: JSON.stringify({ protocol: 'openai', baseURL: `http://127.0.0.1:${gateway.port}` }),
  })
  assert.equal(off.status, 200)
  assert.equal(off.body.config.protocol, 'openai')
  // Seedream stays selectable: a relay can serve it over the OpenAI shape.
  assert.equal(off.body.config.imageModel, 'doubao-seedream-5.5')
  assert.equal(off.body.config.videoModel, '', 'OpenAI has no video model in this plugin')

  const caps = await api('/api/caps')
  assert.equal(caps.body.protocol, 'openai', '设置 needs to know which dialect these caps describe')
  assert.deepEqual(Object.keys(caps.body.models), [
    'doubao-seedream-5.5',
    'doubao-seedream-5.0',
    'gpt-image-1',
    'gpt-image-1-mini',
    'dall-e-3',
  ])
  assert.deepEqual(caps.body.available.video, [])
  assert.equal(caps.body.models['gpt-image-1'].protocol, 'openai')
  assert.equal(caps.body.models['gpt-image-1'].watermark, false, 'native OpenAI models have no watermark switch')
  // A Seedream model served over the OpenAI shape keeps its watermark switch.
  assert.equal(caps.body.models['doubao-seedream-5.5'].watermark, true)
  assert.equal(caps.body.models['doubao-seedream-5.5'].seed, false, 'the OpenAI wire drops seed')

  const before = gateway.calls.length
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'gpt-image-1',
      prompt: '纯白背景的小猫',
      width: 1024,
      height: 1024,
      count: 1,
      format: 'png',
    }),
  })
  assert.equal(res.status, 200)
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const work = await service.store.get(task.result.workId)
  assert.equal(work.files.length, 1)
  assert.equal(work.files[0].mime, 'image/png')

  const sent = gateway.calls.slice(before).find((call) => call.path === '/images/generations')
  assert.ok(sent, 'must POST /images/generations')
  assert.equal(sent.body.model, 'gpt-image-1')
  assert.equal(sent.body.size, '1024x1024')
  assert.equal(sent.body.n, 1)
  assert.equal(sent.body.output_format, 'png')
  assert.equal(sent.body.response_format, undefined, 'gpt-image-1 rejects response_format')
  assert.equal(sent.body.watermark, undefined, 'the OpenAI body has no watermark field')

  // The case that actually broke: a Seedream model served through the OpenAI
  // shape (the Kamente gateway's own /v1). Its body must stay minimal — no
  // output_format, no response_format, no watermark, and its own pixel sizes.
  const beforeSeedream = gateway.calls.length
  const seedream = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'doubao-seedream-5.5',
      prompt: '蓝色渐变方块',
      width: 1200,
      height: 900,
      count: 1,
      format: 'png',
    }),
  })
  assert.equal(seedream.status, 200)
  const seedreamTask = await waitForTask(service, seedream.body.task.id)
  assert.equal(seedreamTask.phase, 'done', seedreamTask.error ?? '')
  const seedreamCall = gateway.calls.slice(beforeSeedream).find((call) => call.path === '/images/generations')
  assert.ok(seedreamCall, 'a Seedream id must still go to /images/generations')
  assert.equal(seedreamCall.body.model, 'doubao-seedream-5.5')
  assert.equal(seedreamCall.body.size, '1200x900')
  assert.equal(seedreamCall.body.output_format, undefined)
  assert.equal(seedreamCall.body.response_format, undefined)
  // The gateway's /v1 honours the Seedream watermark flag, so the plugin still
  // asks for it to be off (config.watermark defaults to false).
  assert.equal(seedreamCall.body.watermark, false)

  const beforeEdit = gateway.calls.length
  const edit = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'image',
      model: 'gpt-image-1',
      prompt: '把背景换成纯白',
      width: 1024,
      height: 1024,
      count: 1,
      format: 'png',
      refs: [`data:image/png;base64,${PNG_1X1.toString('base64')}`],
    }),
  })
  assert.equal(edit.status, 200)
  const editTask = await waitForTask(service, edit.body.task.id)
  assert.equal(editTask.phase, 'done', editTask.error ?? '')
  const editWork = await service.store.get(editTask.result.workId)
  assert.equal(editWork.files.length, 1)
  const editCall = gateway.calls.slice(beforeEdit).find((call) => call.path === '/images/edits')
  assert.ok(editCall, 'reference images must go to /images/edits')
  assert.match(editCall.raw ?? '', /name="image"/)
  assert.match(editCall.raw ?? '', /name="size"\r\n\r\n1024x1024/)

  const video = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({ kind: 'video', model: 'doubao-seedance-2.5', prompt: 'x', width: 1280, height: 720 }),
  })
  assert.equal(video.status, 400)
  assert.match(video.body.message, /OpenAI/)

  // Back to the default dialect so the remaining checks run as before.
  const back = await api('/api/config', {
    method: 'POST',
    body: JSON.stringify({ protocol: 'kamente', baseURL: `http://127.0.0.1:${gateway.port}` }),
  })
  assert.equal(back.body.config.imageModel, 'doubao-seedream-5.5')
  assert.equal(back.body.config.videoModel, 'doubao-seedance-2.5')
})

await check('粘贴完整端点地址会被规范成 base，出图照常', async () => {
  // What people actually paste into 网关地址: the endpoint they were handed.
  const pasted = await api('/api/config', {
    method: 'POST',
    body: JSON.stringify({ protocol: 'openai', baseURL: `http://127.0.0.1:${gateway.port}/images/generations/?probe=1` }),
  })
  assert.equal(pasted.status, 200)
  assert.equal(pasted.body.config.baseURL, `http://127.0.0.1:${gateway.port}`)
  const before = gateway.calls.length
  const res = await api('/api/generate', {
    method: 'POST',
    body: JSON.stringify({ kind: 'image', model: 'doubao-seedream-5.5', prompt: '粘贴端点', width: 1200, height: 900, count: 1 }),
  })
  const task = await waitForTask(service, res.body.task.id)
  assert.equal(task.phase, 'done', task.error ?? '')
  const call = gateway.calls.slice(before).find((entry) => entry.path === '/images/generations')
  assert.ok(call, 'the endpoint must be appended once, not twice')
  await api('/api/config', {
    method: 'POST',
    body: JSON.stringify({ protocol: 'kamente', baseURL: `http://127.0.0.1:${gateway.port}` }),
  })
})

await check('从对话导入 lists real images and imports the picked ones', async () => {
  const shaA = 'a'.repeat(64)
  const shaB = 'b'.repeat(64)
  const importRoot = path.join(stateDir, 'attachments')
  await mkdir(path.join(importRoot, shaA.slice(0, 2)), { recursive: true })
  await writeFile(path.join(importRoot, shaA.slice(0, 2), shaA), PNG_1X1)
  // A sha-named attachment that is not an image must never be offered.
  await writeFile(path.join(importRoot, shaA.slice(0, 2), shaB), 'this is not an image, just text')

  const candidates = await api('/api/import/candidates?hours=24')
  assert.equal(candidates.status, 200)
  const png = candidates.body.items.find((item) => item.sha === shaA)
  assert.ok(png, 'the PNG attachment must be listed')
  assert.equal(png.imported, false)
  assert.equal(png.mime, 'image/png')
  assert.equal(png.width, 1)
  assert.equal(png.height, 1)
  assert.ok(png.url.includes('/api/import/thumb?sha='))
  assert.equal(
    candidates.body.items.some((item) => item.sha === shaB),
    false,
    'a non-image attachment must not be listed',
  )

  const thumb = await fetch(`${base}${png.url}`)
  assert.equal(thumb.status, 200)
  assert.equal(thumb.headers.get('content-type'), 'image/png')

  const nothing = await api('/api/import', { method: 'POST', body: JSON.stringify({ shas: [] }) })
  assert.equal(nothing.status, 400)

  const res = await api('/api/import', { method: 'POST', body: JSON.stringify({ shas: [shaA, shaB] }) })
  assert.equal(res.status, 200)
  assert.equal(res.body.imported.length, 1)
  assert.equal(res.body.skipped.length, 1)
  const work = await service.store.get(res.body.imported[0].id)
  assert.equal(work.source, 'import')
  assert.equal(work.importRef, shaA)
  assert.equal(work.params.width, 1)
  assert.equal(work.params.height, 1)
  const copied = await stat(service.store.abs(work.files[0].rel))
  assert.ok(copied.size > 0, 'the image must be copied into the output directory')

  const listed = await api('/api/works')
  assert.ok(listed.body.items.some((item) => item.id === work.id))

  // Pressing 导入 twice must not duplicate the card.
  const again = await api('/api/import', { method: 'POST', body: JSON.stringify({ shas: [shaA] }) })
  assert.equal(again.body.imported.length, 0)
  assert.equal(again.body.skipped[0].reason, 'already')
  const marked = await api('/api/import/candidates?hours=24')
  assert.equal(marked.body.items.find((item) => item.sha === shaA).imported, true)
})

const outDir = service.configStore.outputDir()
const days = await readdir(outDir)
console.log(`\noutput dir: ${outDir}`)
console.log(`day folders: ${days.filter((name) => /^\d{8}$/.test(name)).join(', ') || '(none)'}`)

await service.stop()
await gateway.close()
console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
