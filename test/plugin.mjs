/**
 * Plugin wiring test: import the real `index.js` with a fake Cordis context and
 * exercise what DSH would see — registered tools, the two web routes, and the
 * API proxy in front of the in-process service.
 *
 * `@deepseek-ai/dsh-tools` and `@deepseek-ai/schemastery` are the published
 * packages listed under devDependencies (no hand-made stub under node_modules),
 * so a clean clone only needs `npm install`. Run `node test/plugin.mjs`.
 */
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Writable } from 'node:stream'
import { finished } from 'node:stream/promises'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const stateDir = await mkdtemp(path.join(os.tmpdir(), 'kamente-plugin-'))
process.env.KAMENTE_HOME = stateDir

const { apply } = await import('../index.js')

const tools = []
const routes = []
const disposers = []
let editedConfig = null

// What the fake credential service looks like this time. Both flags are switched
// mid-test: `available: false` is a load that happened before the service
// registered, `configured: false` is a store that never saw the key.
let credentialsState = { available: true, configured: true, value: 'test-key' }

const ctx = {
  tools: {
    register(tool) {
      tools.push(tool)
      return () => {}
    },
  },
  get(name) {
    if (name === 'credentials') {
      if (!credentialsState.available) return undefined
      return {
        async describe() {
          return { configured: credentialsState.configured, writable: true, source: 'test' }
        },
        async resolve() {
          return { value: credentialsState.value }
        },
        async set() {},
        async unset() {},
      }
    }
    if (name === 'configEditor') {
      return {
        async edit(entry, produce) {
          editedConfig = produce({ baseURL: 'https://old' })
        },
      }
    }
    return undefined
  },
  fiber: { entry: { id: 'kamente-media-dev' } },
  effect(fn) {
    const disposer = fn()
    if (typeof disposer === 'function') disposers.push(disposer)
    return () => {}
  },
  inject(deps, callback) {
    const scoped = {
      webServer: {
        register(route) {
          routes.push(route)
          return () => {}
        },
      },
      effect(fn) {
        const disposer = fn()
        if (typeof disposer === 'function') disposers.push(disposer)
        return () => {}
      },
    }
    callback(scoped)
  },
}

apply(ctx, {
  baseURL: 'http://127.0.0.1:1',
  apiKeyRef: 'TEST_KEY',
  imageModel: 'doubao-seedream-5.5',
  videoModel: 'doubao-seedance-2.5',
  paramStyle: 'top',
  outputDir: path.join(stateDir, 'out'),
  ffmpegPath: '',
  maxConcurrent: 2,
  port: 0,
  defaultImageCount: 4,
  defaultVideoCount: 1,
  watermark: false,
  // The update endpoint must be dispatched by the plugin itself; this value makes
  // the check fail deterministically and without any network call.
  updateURL: 'about:blank',
  updateCheck: false,
  imageModels: [],
  videoModels: [],
})

let failures = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

function fakeRequest(url, { method = 'GET', body } = {}) {
  return {
    url,
    method,
    headers: { host: '127.0.0.1:50871', 'content-type': 'application/json' },
    async *[Symbol.asyncIterator]() {
      if (body) yield Buffer.from(body)
    },
  }
}

/** A real Writable, so handlers that `pipe()` into the response behave. */
function fakeResponse() {
  const chunks = []
  const res = new Writable({
    write(chunk, _encoding, callback) {
      chunks.push(Buffer.from(chunk))
      callback()
    },
  })
  res.status = 0
  res.headers = {}
  res.writeHead = (status, headers) => {
    res.status = status
    res.headers = headers ?? {}
  }
  Object.defineProperty(res, 'body', {
    configurable: true,
    get: () => Buffer.concat(chunks).toString('utf8'),
  })
  res.rawChunks = chunks
  return res
}

const call = async (route, url, options = {}) => {
  const res = fakeResponse()
  await route.handler(fakeRequest(url, options), res)
  if (!res.writableEnded) await finished(res).catch(() => {})
  return res
}

await check('eight tools are registered, including the update helper', () => {
  const names = tools.map((tool) => tool.name).sort()
  assert.deepEqual(names, [
    'kamente_config',
    'kamente_image',
    'kamente_render',
    'kamente_save',
    'kamente_task',
    'kamente_update',
    'kamente_video',
    'kamente_works',
  ])
  const image = tools.find((tool) => tool.name === 'kamente_image')
  // 真包的 `defineTool` 把扁平参数表编译成 JSON Schema：单个属性在 `properties`
  // 下，必填项汇总成根上的 `required` 数组（属性自己的 schema 里不再有 required）。
  const requiredOf = (tool) => tool.parameters.required ?? []
  assert.ok(requiredOf(image).includes('prompt'), 'prompt is required')
  assert.equal(image.parameters.properties.width.type, 'integer')
  // 0.2.24: 尺寸可以不传，服务端按设置里的「默认分辨率」补。
  assert.ok(!requiredOf(image).includes('width'), 'width must be optional; the service fills the default')
  assert.ok(!requiredOf(image).includes('resolution'), 'resolution must be optional; the lowest tier is the default')
  assert.equal(image.parameters.properties.resolution.type, 'string')
  assert.equal(image.parameters.properties.ratio.type, 'string')
  const video = tools.find((tool) => tool.name === 'kamente_video')
  assert.ok(!requiredOf(video).includes('height'), 'height must be optional too')
  assert.ok(!requiredOf(video).includes('resolution'), 'resolution must be optional on video too')
  assert.match(image.description, /lowest tier is the default/i)
  assert.match(video.description, /lowest tier and shortest duration/i)
  assert.ok(image.description.length > 40)
  const update = tools.find((tool) => tool.name === 'kamente_update')
  assert.ok(requiredOf(update).includes('action'), 'action is required')
  assert.match(update.description, /install_bundle/)
})

await check('exactly one web route is registered: the API proxy', () => {
  const paths = routes.map((route) => `${route.kind}:${route.path}`).sort()
  assert.deepEqual(paths, ['prefix:/kamente-media/api'])
})

await check('the API proxy answers /kamente-media/api/health', async () => {
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  const res = await call(route, '/kamente-media/api/health')
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(body.ok, true)
  assert.ok(body.port > 0)
})

await check('the API proxy forwards /api/config with the write token', async () => {
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  const res = await call(route, '/kamente-media/api/config')
  const body = JSON.parse(res.body)
  assert.equal(body.config.maxConcurrent, 2)
  assert.equal(body.key.configured, true)
  // Rewritten JSON is longer than upstream's; a stale length would truncate it.
  if (res.headers['content-length']) {
    assert.equal(Number(res.headers['content-length']), Buffer.byteLength(res.body))
  }
})

await check('saving a protocol reaches cordis.patch.yml, not just config.json', async () => {
  // 0.2.17 and earlier persisted through a whitelist that omitted `protocol`, so
  // the panel said "已保存", config.json held the dialect, and the plugin config
  // (the authoritative copy) still said Kamente. Switching back and forth then
  // looked like the setting had been ignored.
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  const saved = await call(
    route,
    '/kamente-media/api/config',
    { method: 'POST', body: JSON.stringify({ protocol: 'openai', baseURL: 'https://relay.example/v1' }) },
  )
  assert.equal(saved.status, 200)
  assert.equal(JSON.parse(saved.body).config.protocol, 'openai')
  assert.equal(editedConfig.protocol, 'openai', 'the patch must carry the dialect')
  assert.equal(editedConfig.baseURL, 'https://relay.example/v1')
  assert.equal(editedConfig.imageModel, 'doubao-seedream-5.5', 'an image id survives an OpenAI switch')

  // Put the shared service back where the other checks expect it.
  await call(
    route,
    '/kamente-media/api/config',
    { method: 'POST', body: JSON.stringify({ protocol: 'kamente', baseURL: 'https://test.kamente.com/api/v3' }) },
  )
  assert.equal(editedConfig.protocol, 'kamente')
})

await check('the two composer pill switches are independent and reach the host mirror', async () => {
  // 输入框右侧的图片、视频胶囊各有一颗「对话显示」开关；这些字段必须和 protocol
  // 一样走白名单，否则面板说已保存、config.json 记住了、cordis.patch.yml 里却没有。
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  const before = JSON.parse((await call(route, '/kamente-media/api/config')).body)
  assert.equal(before.config.showImagePill, false, 'a fresh profile must not get pills it never asked for')
  assert.equal(before.config.showVideoPill, false)

  const on = await call(route, '/kamente-media/api/config', {
    method: 'POST',
    body: JSON.stringify({ showImagePill: true, showVideoPill: true }),
  })
  assert.equal(on.status, 200)
  assert.equal(JSON.parse(on.body).config.showImagePill, true)
  assert.equal(JSON.parse(on.body).config.showVideoPill, true)
  assert.equal(editedConfig.showImagePill, true, 'the patch must carry both switches')
  assert.equal(editedConfig.showVideoPill, true)

  // One off, one on: the pair is not a single boolean in disguise.
  const split = await call(route, '/kamente-media/api/config', {
    method: 'POST',
    body: JSON.stringify({ showVideoPill: false }),
  })
  assert.equal(JSON.parse(split.body).config.showImagePill, true)
  assert.equal(JSON.parse(split.body).config.showVideoPill, false)
  assert.equal(editedConfig.showImagePill, true)
  assert.equal(editedConfig.showVideoPill, false)

  const listed = JSON.parse((await call(route, '/kamente-media/api/config')).body)
  assert.equal(listed.config.showImagePill, true, 'the read path shows the same values the pills render from')
  assert.equal(listed.config.showVideoPill, false)

  await call(route, '/kamente-media/api/config', {
    method: 'POST',
    body: JSON.stringify({ showImagePill: false, showVideoPill: false }),
  })
  assert.equal(editedConfig.showImagePill, false)
})

await check('tools execute against the running service', async () => {
  const config = tools.find((tool) => tool.name === 'kamente_config')
  const value = await config.execute({ action: 'get' })
  assert.equal(value.ok, true)
  assert.equal(value.config.imageModel, 'doubao-seedream-5.5')

  const works = tools.find((tool) => tool.name === 'kamente_works')
  const listed = await works.execute({ action: 'list' })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.items, [])
})

await check('the update endpoint is answered by the plugin, not proxied to the service', async () => {
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  const res = await call(route, '/kamente-media/api/update/check')
  assert.equal(res.status, 200, 'the plugin answers; the service would have 404ed /api/update/check')
  const body = JSON.parse(res.body)
  const shipped = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
  assert.equal(body.current, shipped.version)
  assert.equal(body.ok, false)
  assert.equal(body.code, 'offline')
})

await check('an invalid model is refused with a readable message', async () => {
  const video = tools.find((tool) => tool.name === 'kamente_video')
  const value = await video.execute({ prompt: 'x', model: 'doubao-seedance-9.9', width: 1280, height: 720 })
  assert.equal(value.ok, false)
  assert.match(value.message, /未知模型/)
})

// 参考图是「本机任意路径」这个能力唯一的口子：它读文件、转 base64、交给上游。
// 两条底线：状态目录（有 api-key / token）不许读，非图片内容不许当图发。
await check('a reference cannot read the state directory or a non-image file', async () => {
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  const post = (body) =>
    call(route, '/kamente-media/api/generate', { method: 'POST', body: JSON.stringify(body) })

  const stateDirRef = await post({ kind: 'image', prompt: 'x', refs: [path.join(stateDir, 'api-key')] })
  assert.equal(stateDirRef.status, 400, '自己把钥匙寄出去是必须挡住的')
  assert.match(stateDirRef.body, /状态目录/)

  const note = path.join(os.tmpdir(), `kamente-not-an-image-${process.pid}.txt`)
  await writeFile(note, 'this is not an image')
  const notImage = await post({ kind: 'image', prompt: 'x', refs: [note] })
  assert.equal(notImage.status, 400)
  assert.match(notImage.body, /不是支持的图片格式/)
})

await check('saving settings answers with the resolved output directory', async () => {
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  const res = await call(route, '/kamente-media/api/config', {
    method: 'POST',
    body: JSON.stringify({ watermark: false }),
  })
  assert.equal(res.status, 200)
  const body = JSON.parse(res.body)
  assert.equal(typeof body.outputDir, 'string', 'the panel reads body.outputDir after a save')
  assert.ok(path.isAbsolute(body.outputDir), '打开目录 needs an absolute path')
})

await check('file URLs are rewritten to the proxy prefix', async () => {
  const { rewriteFileUrls } = await import('../lib/server.js')
  const body = JSON.stringify({
    items: [{ files: [{ url: '/api/file?path=x&t=1', downloadUrl: '/api/file?path=x&t=1&download=1' }] }],
  })
  const out = rewriteFileUrls(body, '/kamente-media/api')
  assert.ok(!out.includes('"/api/file?'), 'raw service prefix must not survive')
  assert.equal(out.split('"/kamente-media/api/file?').length - 1, 2)
  assert.deepEqual(JSON.parse(out).items[0].files[0].url, '/kamente-media/api/file?path=x&t=1')
})

await check('a 401 from a restarted service is healed instead of reaching the panel', async () => {
  const { forwardWithHeal } = await import('../lib/proxy.js')
  let target = { baseUrl: 'http://127.0.0.1:1', token: 'stale' }
  let resets = 0
  const send = async (resolved) =>
    new Response(resolved.token === 'fresh' ? '{"ok":true}' : '{"ok":false}', { status: resolved.token === 'fresh' ? 200 : 401 })
  const res = await forwardWithHeal({
    resolve: async () => target,
    reset: () => {
      resets += 1
      target = { baseUrl: 'http://127.0.0.1:2', token: 'fresh' }
    },
    send,
  })
  assert.equal(res.status, 200)
  assert.equal(resets, 1, 'exactly one re-resolve')
  assert.equal(await res.text(), '{"ok":true}')
})

await check('a dead port is retried, but a timeout is not (no duplicate generation)', async () => {
  const { forwardWithHeal } = await import('../lib/proxy.js')
  let calls = 0
  const healed = await forwardWithHeal({
    resolve: async () => ({ token: 'x' }),
    reset: () => {},
    send: async () => {
      calls += 1
      if (calls === 1) {
        const error = new TypeError('fetch failed')
        error.cause = { code: 'ECONNREFUSED' }
        throw error
      }
      return new Response('{"ok":true}', { status: 200 })
    },
  })
  assert.equal(healed.status, 200)
  assert.equal(calls, 2)

  let timeouts = 0
  await assert.rejects(
    forwardWithHeal({
      resolve: async () => ({}),
      reset: () => {},
      send: async () => {
        timeouts += 1
        throw new Error('timed out')
      },
    }),
    /timed out/,
  )
  assert.equal(timeouts, 1, 'a timeout may already have produced work; it must not be repeated')
})

await check('a key saved before the credential service appeared is not lost', async () => {
  const route = routes.find((entry) => entry.path === '/kamente-media/api')
  // The load that answered the save had no credential service, so the key went
  // to the file. The reloaded plugin (the save itself reloads it) does have one,
  // and that store has never seen this ref — the old code answered "还没有配置".
  credentialsState = { available: false, configured: false, value: '' }
  await writeFile(path.join(stateDir, 'api-key'), 'sk-from-the-file\n', 'utf8')
  credentialsState = { available: true, configured: false, value: '' }
  const res = await call(route, '/kamente-media/api/config')
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).key.configured, true, 'the file key must still count')

  // Clearing has to reach both homes, or the next load resurrects the old key.
  const cleared = await call(route, '/kamente-media/api/config', {
    method: 'POST',
    body: JSON.stringify({ clearApiKey: true }),
  })
  assert.equal(cleared.status, 200)
  assert.equal(JSON.parse(cleared.body).key.configured, false)
})

// The shipped browser artifact must be one self-contained script: DSH serves the
// page from its own origin and never hands a plugin route back as an ES module,
// so any runtime `import()` of panel files is the failure the bundle removes.
await check('client.js is self-contained (no runtime dynamic import)', async () => {
  const source = await readFile(path.join(root, 'client.js'), 'utf8')
  assert.ok(!/\bimport\s*\(/.test(source), 'client.js must not call import()')
  assert.ok(!/^\s*import\s/m.test(source), 'client.js must not use static ESM imports')
  assert.match(source, /__ModuleLoader__/)
  assert.match(source, /id:\s*"@kamente\/dsh-media-dev"/)
  for (const marker of ['function App(', 'function SettingsForm(', '.kc-root', 'conversation.view']) {
    assert.ok(source.includes(marker), `client.js is missing ${marker}`)
  }
  // 0.2.45: 输入框右侧的模型胶囊注册在官方槽位上，样式随 artifact 一起发。
  for (const marker of ['conversation.input.right', 'kamente-model-pill', '.kcp-btn', 'showImagePill', 'showVideoPill']) {
    assert.ok(source.includes(marker), `client.js is missing ${marker}`)
  }
  // 0.2.9: clicking a work opens the enlarged view (image, or a video with controls).
  for (const marker of ['function Lightbox(', 'k-lb-stage', 'k-thumb-open', 'k-pic-open']) {
    assert.ok(source.includes(marker), `client.js is missing ${marker}`)
  }
  // Every panel module and both stylesheets are inlined in the one artifact.
  for (const id of ['panel/runtime.js', 'panel/ui.js', 'panel/bench.js', 'panel/css.js']) {
    assert.ok(source.includes(`"${id}"`), `client.js is missing the module ${id}`)
  }
})

// 0.2.50: 弹层不再自己发明一套材料，照宿主的模型菜单（ModelSelect.module.css）来。
// 圆角、内边距、行高、选中态任何一处回潮，这条就红 —— 否则「和宿主菜单一样」只是一句愿望。
await check('the pill menu wears the host model-menu material', async () => {
  const source = await readFile(path.join(root, 'client.src.js'), 'utf8')
  const rule = (selector) => {
    const at = source.indexOf(`${selector}{`)
    if (at < 0) throw new Error(`missing rule ${selector}`)
    return source.slice(at, source.indexOf('}', at))
  }
  const menu = rule('.kcp-menu')
  assert.match(menu, /border-radius:var\(--dsw-radius-lg,16px\)/, 'card radius = --dsw-radius-lg (16), like the host menu')
  assert.match(menu, /padding:4px/, 'the host menu card uses 4px of padding')
  assert.match(menu, /box-shadow:var\(--dsw-elevation-prominent/, 'elevation comes from the host token, not a bespoke shadow')
  assert.match(
    menu,
    /--dsw-elevation-stroke-color:var\(--dsw-alias-border-l1/,
    'the stroke colour is the host l1 border — without it the light theme draws no hairline',
  )
  const opt = rule('.kcp-opt')
  assert.match(opt, /min-height:34px/, 'rows are 34px tall, like the host menu')
  assert.match(opt, /font-size:13px;line-height:18px/, 'rows use the host 13/18 type')
  assert.match(opt, /border-radius:var\(--dsw-radius-md,12px\)/, 'row radius is --dsw-radius-md (12)')
  assert.match(source, /\.kcp-opt\.is-on\{background:transparent\}/, 'the selected row is marked by the trailing check, not a brand fill')
  assert.match(source, /\.kcp-tick\{[^}]*width:14px;height:14px/, 'the check is 14px, like the host')
})

// 0.2.51: 胶囊收成一颗图标 —— 没有模型名、没有箭头、没有描边，弹层 200 宽。
// 文字回潮或宽度长回 248，这条会红。
await check('the composer pill is a bare 28px icon with a 170px menu', async () => {
  const source = await readFile(path.join(root, 'client.src.js'), 'utf8')
  const rule = (selector) => {
    const at = source.indexOf(`${selector}{`)
    if (at < 0) throw new Error(`missing rule ${selector}`)
    return source.slice(at, source.indexOf('}', at))
  }
  const button = rule('.kcp-btn')
  assert.match(button, /width:28px;height:28px/, 'the pill is a 28px square')
  assert.match(button, /border:0/, 'no outline at rest — hover/open draws the plate')
  assert.match(button, /border-radius:var\(--dsw-radius-sm,8px\)/, 'radius follows the host chip (--dsw-radius-sm)')
  assert.match(button, /background:transparent/, 'transparent until hover/open')
  assert.match(rule('.kcp-btn.is-open'), /interactive-bg-hover/, 'the open state keeps the hover plate')
  assert.ok(!source.includes("className: 'kcp-label'"), 'the model name is no longer printed in the pill')
  assert.ok(!source.includes("className: 'kcp-caret'"), 'the chevron is gone')
  assert.ok(!/\.kcp-label\{/.test(source) && !/\.kcp-caret\{/.test(source), 'and their rules went with them')
  assert.match(rule('.kcp-menu'), /width:170px/, 'the menu is 170px wide — the caption still fits in one line, 152 was too narrow')
  assert.match(rule('.kcp-menu'), /box-sizing:border-box/, 'padding must not add to the 200px')
  assert.ok(
    source.includes('useLayoutEffect(() => {\n    if (!open || menuStyle === null) return') ||
      /useLayoutEffect\(\(\) => \{\s*if \(!open \|\| menuStyle === null\) return/.test(source),
    'an open menu is measured once and shifted left instead of being clipped by the window',
  )
})

/** WCAG relative luminance helpers: the close button has to survive any photo. */
const sRGB = (value) => {
  const level = value / 255
  return level <= 0.03928 ? level / 12.92 : ((level + 0.055) / 1.055) ** 2.4
}
const relLum = ([red, green, blue]) => 0.2126 * sRGB(red) + 0.7152 * sRGB(green) + 0.0722 * sRGB(blue)
const hexRgb = (hex) => [0, 2, 4].map((at) => Number.parseInt(hex.slice(at, at + 2), 16))

// 0.2.20: the preview's close button was styled by a bare `.k-lb-x` selector, and
// `.kc-root button{color:inherit}` (0,1,1) outranks it (0,1,0) — so the icon took
// `--text` instead of #e9ebee. In the light theme `--text` is near-black on a dark
// scrim, i.e. an invisible button; the deep theme hid the bug because --text was
// #e9ebee there too. The colour has to be declared *and* the selector has to win.
await check('the preview close button outranks .kc-root button and stays legible', async () => {
  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const close = rules.filter((rule) => /\.k-lb-x(?![\w-])/.test(rule.sel))
  assert.ok(close.length >= 2, 'extra.css must style .k-lb-x for the base and the hover state')
  for (const rule of close) {
    for (const part of rule.sel.split(',').map((value) => value.trim()).filter(Boolean)) {
      assert.match(part, /^\.kc-root\s/, `${part} must carry .kc-root, or .kc-root button wins`)
    }
  }
  const base = close.find((rule) => !/:hover|:focus/.test(rule.sel))
  const ink = /(?:^|[;\s])color:\s*#([0-9a-f]{6})\b/i.exec(base.body)
  assert.ok(ink, 'the close button must declare its own colour instead of inheriting --text')
  const scrim = /(?:^|[;\s])background:\s*rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*(\d*\.?\d+)\s*\)/i.exec(base.body)
  assert.ok(scrim, 'the close button needs an explicit rgba scrim under the icon')
  const inkLum = relLum(hexRgb(ink[1]))
  const [red, green, blue, alpha] = scrim.slice(1).map(Number)
  // Worst case is the brightest and the darkest photo the preview can put behind it.
  for (const under of [255, 0]) {
    const fill = [red, green, blue].map((value) => alpha * value + (1 - alpha) * under)
    const ratio = (Math.max(inkLum, relLum(fill)) + 0.05) / (Math.min(inkLum, relLum(fill)) + 0.05)
    assert.ok(ratio >= 3, `close-button contrast is ${ratio.toFixed(2)}:1 over ${under ? 'white' : 'black'} (need 3:1)`)
  }
})

// 0.2.20: the works card used to give its actions a second line under a text
// button ("用这张做视频"). They are icons now and sit on the timestamp's line, so
// the only things worth pinning are the two layout facts that make it one row.
await check('the work card keeps its actions on the timestamp line', async () => {
  const css = [await readFile(path.join(root, 'panel/theme.css'), 'utf8'), await readFile(path.join(root, 'panel/extra.css'), 'utf8')]
    .map((text) => text.replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const declaration = (selector, property) => {
    const hits = rules
      .filter((rule) => rule.sel.split(',').some((part) => part.trim() === selector))
      .flatMap((rule) => [...rule.body.matchAll(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`, 'g'))])
      .map((hit) => hit[1].trim())
    return hits
  }
  assert.ok(
    declaration('.kc-root .card .m', 'display').includes('flex'),
    'the meta line must be a flex row, or the actions fall back to their own line',
  )
  const row = declaration('.kc-root .card .m .acts', 'margin').at(-1) ?? ''
  assert.match(row, /auto$/, 'the action cluster must be pushed to the right edge of the meta line')
})

// 0.2.22: the preview has to be an application-level modal, and in DSH the only
// layer that is reliably above every column is the host's own `shell.overlay`
// (the shipped context menus and dialogs live there). Rendering it inside the
// panel — even as a body portal — left the host toolbar painting above the scrim
// and taking the clicks.
await check('the enlarged view is hosted by the frame-wide overlay', async () => {
  const client = await readFile(path.join(root, 'client.src.js'), 'utf8')
  assert.match(client, /'shell\.overlay'/, 'the preview must be registered in the host overlay slot')
  assert.match(client, /kamente-media-preview/, 'give the overlay occupant an id of our own, beside the shipped ones')

  const overlay = await readFile(path.join(root, 'panel/overlay.js'), 'utf8')
  assert.match(overlay, /export function PreviewLayer/, 'overlay.js must render the layer')
  assert.match(overlay, /export function PreviewPortal/, 'overlay.js must publish the viewing state')
  for (const file of ['panel/works.js', 'panel/favorites.js', 'panel/bench.js']) {
    const source = await readFile(path.join(root, file), 'utf8')
    assert.match(source, /PreviewPortal/, `${file} must publish the preview instead of drawing it in place`)
  }

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (selector) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((rule) => rule[1].split(',').some((part) => part.trim() === selector))
      .map((rule) => rule[2])
      .join(';')
  const scrim = block('.k-lb')
  assert.match(scrim, /position:\s*fixed/, 'the scrim has to be fixed to the window')
  assert.match(scrim, /pointer-events:\s*auto/, 'the overlay layer is click-through, so the scrim has to opt back in')
  const zIndex = Number(/(?:^|[;\s])z-index:\s*(\d+)/.exec(scrim)?.[1] ?? 0)
  assert.ok(zIndex >= 1_000_000, `the preview scrim must outrank every host column (z-index is ${zIndex})`)

  const cards = await readFile(path.join(root, 'panel/cards.js'), 'utf8')
  assert.match(cards, /event\.key !== 'Tab'/, 'the preview must keep Tab inside the dialog')
})

// 聊天里的工具卡也要能放大：缩略图是一枚真按钮，点开的是同一盏 Lightbox，住在
// 同一层整框浮层里。它是一个常见的「看着像图、点下去什么都不发生」的地方——
// 卡片上画的只是 workId，文件的 URL 要等 `/works/:id` 回来，所以点击必须等那
// 一次请求，不能自己在原地空转。
await check('a chat card opens the enlarged view in the same frame-wide layer', async () => {
  const client = await readFile(path.join(root, 'client.src.js'), 'utf8')
  assert.match(client, /import \{ Lightbox, isPlayable \} from '\.\/panel\/cards\.js'/, 'the fallback and the video path reuse the panel lightbox')
  assert.match(client, /function ShotPreviewLayer/, 'the chat preview needs its own occupant in the layer')
  assert.match(client, /h\(ShotPreviewLayer, \{\}\)/, 'and that occupant has to be rendered inside shell.overlay')
  assert.match(client, /import \{ IconSprite \} from '\.\/panel\/ui\.js'/, 'a chat-only page draws its own icon sprite')
  assert.match(client, /h\(IconSprite\)/, 'without the sprite the fallback lightbox icons render empty')
  assert.match(client, /className: 'kc-tool-thumb'/, 'the thumbnail itself has to be the click target')
  assert.match(client, /onClick: previewable \? preview : undefined/, 'the thumbnail is disabled only when there is nothing to show')
  assert.match(client, /onClick: \(event\) => event\.stopPropagation\(\)/, 'the download link must not open the preview')
  assert.match(client, /function loadWork\(workId\)/, 'a click that beats the card has to join the same /works request')
})

// 0.2.55: 聊天里点开的图片预览换成宿主自己的 `ImageLightbox`
// （@deepseek-ai/dsh-client-ui-primitives，消息图片用的那一盏），而不是在对话里
// 另画一盏「作品查看器」。宿主没有这个共享模块时必须退回自己的灯箱，视频也仍然
// 走自己的（宿主那盏只画 <img>，mp4 塞进去是一片空白）。
await check('the chat preview borrows the host image lightbox, with a fallback', async () => {
  const client = await readFile(path.join(root, 'client.src.js'), 'utf8')
  assert.match(client, /require\('@deepseek-ai\/dsh-client-ui-primitives'\)/, 'the host shared module is the first choice')
  assert.match(client, /typeof primitives\?\.ImageLightbox === 'function'/, 'probe the export instead of trusting the module')
  assert.match(client, /function hostLightbox\(\)/, 'resolve it once, lazily')
  assert.match(client, /if \(native !== null && !playable\)/, 'videos keep the lightbox that can play them')
  assert.match(client, /h\(native, \{/, 'and the host component renders image previews')
  assert.match(client, /event\.key === 'ArrowRight'/, 'the host lightbox has no navigation, so the arrows are ours')
  assert.match(client, /previewDialog|previewClose/, 'the dialog and close labels stay localized')
  // 提示词与分辨率：宿主那盏不画这两行，所以由我们补一条底部说明。
  assert.match(client, /function ShotCaption/, 'the prompt and size line is ours to draw')
  assert.match(client, /function workSize\(work\)/, 'size comes from the work params, not from the file name')
  assert.match(client, /className: 'kc-shot-caption'/, 'and it has to be a class the stylesheet can target')
  assert.match(client, /pointer-events:none/, 'clicking the caption must still fall through to the mask')
  assert.match(client, /-webkit-line-clamp:2/, 'the prompt may take two lines, and no more')
  assert.match(client, /padding-bottom:96px/, 'the host stage reserves the room, so the image shrinks above the caption')
  assert.match(client, /h\(ShotCaption, \{ prompt, meta \}\)/, 'the native path renders the caption beside the image')
})

// 0.2.23: 删除从卡片上搬到了"选择 + 确认"。一张卡不再有自己的删除入口（⋯ 菜单
// 里那两个近似的选项），多选之后一次批量请求把文件和记录一起删掉，删之前有一
// 个确认框——而且它就住在同一个整框浮层里，所以盖得住宿主。
await check('deletion is one batch action with a confirmation, not a card menu', async () => {
  const cards = await readFile(path.join(root, 'panel/cards.js'), 'utf8')
  for (const gone of ["'移出作品库'", "'删除文件'", "role: 'menuitem'", 'onDelete']) {
    assert.ok(!cards.includes(gone), `the card menu must be gone; cards.js still mentions ${gone}`)
  }
  assert.match(cards, /k-pickable/, 'the card needs a selection state')
  assert.match(cards, /aria-checked/, 'a selectable card is a checkbox for assistive tech')

  const works = await readFile(path.join(root, 'panel/works.js'), 'utf8')
  assert.match(works, /confirmAction/, 'the batch delete has to ask before it deletes')
  assert.match(works, /removeWorks/, 'the batch delete goes through one call, not one per file')
  assert.match(works, /彻底删除/, 'the button must say what it does')
  assert.match(works, /setSelecting\(true\)/, 'deletion starts by entering selection mode')

  const store = await readFile(path.join(root, 'panel/store.js'), 'utf8')
  assert.match(store, /const removeWorks = useCallback/, 'the panel store exposes the batch action')
  assert.ok(!/\bremoveWork\b/.test(store), 'the per-card delete is gone with the card menu')

  const overlay = await readFile(path.join(root, 'panel/overlay.js'), 'utf8')
  assert.match(overlay, /export function confirmAction/, 'the confirmation lives in the frame-wide layer')

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const sheet = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter((rule) => rule[1].split(',').some((part) => part.trim() === '.k-sheet-bg'))
    .map((rule) => rule[2])
    .join(';')
  assert.match(sheet, /pointer-events:\s*auto/, 'the sheet sits in the click-through layer and must opt back in')
})

// 0.2.24: 设置页重新排过版。0.2.59: 页头的版本号也去掉了——更新/版本只由标题栏
// 左侧那颗胶囊承担，设置页不再重复报一遍。
// 0.2.26: 默认分辨率/默认数量的设置整块删除（尺寸与数量是生成时按模型能力选的事），
// 接口协议换成「原厂 / OPENAI」单选卡片，模型自动匹配协议。
await check('settings page no longer repeats the version in its header', async () => {
  const tab = await readFile(path.join(root, 'panel/settings-tab.js'), 'utf8')
  assert.ok(!tab.includes("'k-build'"), 'the build line is gone from the settings page')
  assert.match(tab, /heading: '设置'/, 'the settings page keeps its own header')
  assert.ok(!tab.includes('version: ws.version'), 'the form is not handed a version to render')
  assert.ok(!tab.includes('BUILD'), 'the build number no longer rides on the settings header')

  const form = await readFile(path.join(root, 'panel/settings.js'), 'utf8')
  assert.ok(!form.includes('defaultImageSize'), 'the image default size setting is removed')
  assert.ok(!form.includes('defaultVideoSize'), 'the video default size setting is removed')
  assert.ok(!form.includes('defaultImageCount'), 'the image default count setting is removed')
  assert.ok(!form.includes('defaultVideoCount'), 'the video default count setting is removed')
  assert.ok(!form.includes('SizeChoice'), 'the size picker component is gone with the setting')
  assert.ok(!form.includes('恢复默认'), 'reset-to-defaults belonged to the removed default rows')
  assert.ok(!form.includes('kset-ver'), 'the header renders no version chip')

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (selector) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((rule) => rule[1].split(',').some((part) => part.trim() === selector))
      .map((rule) => rule[2])
      .join(';')
  assert.match(block('.kc-root .kset-hd'), /display:\s*flex/, 'the header stays a row')
  assert.ok(!/\.kset-ver/.test(css), 'the version chip styles are gone with the chip')
  assert.ok(!/\.k-build/.test(css), 'the build-line styles are gone with the line')
})

// 0.2.59: 卸载清掉整个状态目录，但作品目录只在面板里确认后才删；删除按钮必须先弹确认。
await check('uninstall clears the state dir but only a confirmed action deletes works', async () => {
  const form = await readFile(path.join(root, 'panel/settings.js'), 'utf8')
  assert.match(form, /本机数据/, 'the danger section has a name')
  assert.match(form, /删除作品目录/, 'the destructive action is named')
  assert.match(form, /confirmAction\(/, 'it goes through the confirmation dialog')
  assert.match(form, /danger:\s*true/, 'the confirmation is marked dangerous')
  assert.match(form, /onDeleteWorks/, 'the action is wired to the host')

  const tab = await readFile(path.join(root, 'panel/settings-tab.js'), 'utf8')
  assert.match(tab, /onDeleteWorks:\s*async \(\) => client\.deleteOutputDir\(\)/, 'the settings tab calls the delete endpoint')

  const data = await readFile(path.join(root, 'panel/data.js'), 'utf8')
  assert.match(data, /deleteOutputDir:\s*\(\) => send\('\/output\/delete'/, 'the panel has a delete endpoint')
  assert.match(data, /deleteWorks:\s*\(ids, mode/, 'the works batch delete keeps its own name')

  const server = await readFile(path.join(root, 'lib/server.js'), 'utf8')
  assert.match(server, /postDeleteOutput/, 'the service owns the deletion')
  assert.match(server, /rest\[0\] === 'delete'/, 'and routes it under /output')

  const index = await readFile(path.join(root, 'index.js'), 'utf8')
  assert.match(index, /cleanupHome\(stateDir, config\.outputDir\)/, 'uninstall clears the state dir')
  assert.match(index, /keys\.unset\(\)/, 'the API key goes with it')
  assert.match(index, /shouldCleanupAfterUnload|PACKAGE_DIR/, 'reload and uninstall are told apart')
})

// 0.2.56: 更新入口从标题栏右侧挪到左侧，并且常驻——没有更新时显示当前版本，
// 有更新时显示「有新版本」，点开更新卡；更新装完后自动回到新版本号。
await check('the version chip sits on the left and always shows a state', async () => {
  const app = await readFile(path.join(root, 'panel/app.js'), 'utf8')
  assert.match(app, /import \{[^}]*VersionChip[^}]*\} from '\.\/update\.js'/, 'the header imports the chip')
  const chipAt = app.indexOf('h(VersionChip')
  const tabsAt = app.indexOf("class: 'tabs'")
  assert.ok(chipAt > -1 && tabsAt > -1 && chipAt < tabsAt, 'the chip renders before the tabs, on the left')

  const updateJs = await readFile(path.join(root, 'panel/update.js'), 'utf8')
  assert.match(updateJs, /'有新版本'/, 'an available update is announced as 有新版本')
  assert.match(updateJs, /`v\$\{current\}`/, 'without an update the chip shows the running version')
  assert.match(updateJs, /is-current/, 'the idle state has its own class')
  assert.match(updateJs, /待重启/, 'a staged-but-not-restarted install says 待重启 instead of 有新版本')
  assert.ok(
    !updateJs.includes('版本号还没变'),
    'install no longer waits for a version change that only a restart can produce',
  )
  assert.match(
    updateJs,
    /update\.available && !pending/,
    'once the package is installed the upgrade buttons are hidden',
  )
  assert.match(
    updateJs,
    /update\.data\?\.current \?\? update\.service/,
    'the chip falls back to the service version when the check has not answered',
  )

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1].includes('.panel-head > .k-ver'))
  assert.ok(rule, 'the header rule exists')
  assert.match(rule[2], /margin-right:\s*auto/, 'the chip is pushed to the left edge')
  assert.match(
    css,
    /@media \(max-width: 560px\)[\s\S]*?\.panel-head\s*\{[^}]*flex-wrap:\s*wrap/,
    'narrow headers wrap instead of clipping the chip',
  )
})

// 0.2.26 定的是「选完协议模型自动匹配到新协议列表的第一个」。0.2.37 把那一行从
// 两张带说明的单选卡压成一对胶囊（参数表一行只有 36px，放不下卡片），**行为不变**：
// 自动匹配、地址跟着默认值走、OpenAI 下没有视频模型。两种协议的解释没有丢，挪到了
// 这一组的 title 上 —— 行内没有第二行文字可用。
await check('protocol picker stays a 原厂/OpenAI pair with model auto-matching', async () => {
  const form = await readFile(path.join(root, 'panel/settings.js'), 'utf8')
  assert.match(form, /h\(Pills, \{[\s\S]{0,220}label: '接口协议'/, 'the protocol row is one labelled pill pair')
  assert.match(form, /label: '原厂'/, 'the native option is labeled 原厂')
  assert.match(form, /label: 'OpenAI'/, 'the openai option is spelled OpenAI, not OPENAI')
  assert.ok(!form.includes('RadioCards'), 'a 36px table row cannot host the radio cards any more')

  // 行为：换协议 → 模型跟着换；只在地址还是默认值时才改地址。
  assert.match(form, /const switchProtocol = \(next\) =>/, 'switching protocol is still one handler')
  assert.match(form, /patch\.imageModel = nextImage\.id/, 'the image model follows the new protocol')
  assert.match(form, /patch\.videoModel = ''/, 'OpenAI has no video model, so that row is cleared')
  assert.match(form, /from\.baseURL && value\.baseURL === from\.baseURL/, 'only an untouched default address is moved')

  // 说明：原厂/OpenAI 各一句，仍然挂在那一组上（title），没有变成独立的一行字。
  assert.match(form, /const PROTOCOL_TITLE/, 'the two protocol explanations still exist')
  assert.match(form, /豆包 Seedream \/ Seedance 原厂协议/, 'the native explanation survives')
  assert.match(form, /gpt-image-1 \/ DALL·E/, 'the OpenAI explanation survives')
  assert.match(form, /title: PROTOCOL_TITLE/, 'and rides on the group as a tooltip')
})

// 0.2.43: ffmpeg 那一行只说现状、只给该给的动作。装了 → 占位符就是检测到的路径；
// 没装 → 「未检测到ffmpeg」，主按钮也是「安装」而不是「检测」。有没有新版由服务端
// 问上游决定，没有就灰着 —— 灰是状态，不是坏了。
await check('the ffmpeg row puts the detected path in the placeholder and greys 更新 without one', async () => {
  const form = await readFile(path.join(root, 'panel/settings.js'), 'utf8')
  assert.match(form, /ffmpegFound \? ffmpegView\.path : '未检测到ffmpeg'/, 'placeholder = the detected path, or 未检测到ffmpeg')
  assert.ok(!form.includes('ffmpegStatus'), 'the separate 已找到/找不到 status span is gone')
  assert.match(form, /disabled: busy !== null \|\| !ffmpegNewer/, '更新 is disabled unless upstream is newer')
  assert.match(form, /children: '更新'/, 'the label is 更新')
  assert.match(form, /startInstall\(\{ upgrade: true \}\)/, '更新 asks the server for an upgrade, not a plain install')
  assert.match(form, /children: '重新检测'/, 'with an ffmpeg on disk the primary action is 重新检测')
  assert.match(form, /children: '安装'/, 'without one the primary action is 安装')
  assert.match(form, /ffmpegUpdate\?\.pending/, 'while the check is in flight the button says so instead of lying')

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const block = (selector) =>
    [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
      .filter((rule) => rule[1].split(',').some((part) => part.trim() === selector))
      .map((rule) => rule[2])
      .join(';')
  assert.match(block('.kc-root .kset-act .btn:disabled'), /opacity/, 'a disabled rail button has to look grey')
})

// 0.2.27: 素材网格的三件事 —— 图不许被裁、卡片上不再有提示词、网格画框换成 4:3。
// 起因是「素材显示的不整齐，有的图片显示不全」：缩略图用 cover 把每张 1:1 的方图
// 切掉两侧；卡片又带一行截断的提示词，行高被这行文字拉出差异。
await check('the works grid shows whole pictures and no prompt line', async () => {
  const cards = await readFile(path.join(root, 'panel/cards.js'), 'utf8')
  // 只看 WorkCard：放大查看里那行提示词是有用的（看大图时要认得出是哪次生成），
  // 该消失的是网格卡片上的截断句。
  const card = cards.slice(cards.indexOf('export function WorkCard'), cards.indexOf('export function sizeLine'))
  assert.ok(!card.includes("title: work.prompt"), 'the prompt line is gone from the work card')
  assert.ok(!card.includes('（无提示词）'), 'and so is the no-prompt placeholder it used to print')
  assert.match(cards, /k-thumb-fg/, 'the thumbnail image carries a class the css can target')

  const css = [await readFile(path.join(root, 'panel/theme.css'), 'utf8'), await readFile(path.join(root, 'panel/extra.css'), 'utf8')]
    .map((text) => text.replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const declaration = (selector, property) =>
    rules
      .filter((rule) => rule.sel.split(',').some((part) => part.trim() === selector))
      .flatMap((rule) => [...rule.body.matchAll(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`, 'g'))])
      .map((hit) => hit[1].trim())
      .at(-1) ?? ''
  assert.match(
    declaration('.kc-root .thumb .k-thumb-fg', 'object-fit'),
    /^contain$/,
    'cover crops every picture that is not 16:9, which is the whole complaint',
  )
  assert.match(declaration('.kc-root .grid .thumb', 'aspect-ratio'), /^4 \/ 3$/, 'a 4:3 frame leaves both 1:1 and 16:9 material intact')
})

// 0.2.52: 所有结果统一落在「保存」左边；重新检测当场回话；保存按钮和重新检测同宽。
await check('every result lands left of 保存, which is as wide as 重新检测', async () => {
  const form = await readFile(path.join(root, 'panel/settings.js'), 'utf8')
  assert.match(form, /resultText\(status, 'status'\)/, 'the footer renders whatever status is current')
  for (const where of ["resultAt('models')", "resultAt('test')", "resultAt('ffmpeg')", "resultAt('save')"]) {
    assert.ok(!form.includes(where), `${where} must not be painted inside a row any more`)
  }
  assert.match(form, /: '保存',/, 'the button reads 保存, not 保存设置')
  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  assert.match(css, /\.kc-root \.kset-foot \.save \{[^}]*min-width: 76px/, 'same width as 重新检测, which measures 76px')
  // 「点重新检测没有反馈」：先给一句进行中的，再给这次真探测的结果。
  assert.match(form, /正在重新检测…/, '重新检测 answers before the probe returns')
  assert.match(form, /已检测到 ffmpeg/, 'and then says what it found')
  assert.match(form, /仍未检测到 ffmpeg/, 'or says it is still missing')
})

// 0.2.27 定的规矩是「表单不许拉满整窗」；0.2.37 换成一行一项的参数表，规矩不变、
// 形态变了：整张表还是收在一个定宽列里居中，行是三列（标签 / 控件 / 右轨道），
// 说明只跟标题同一行 —— 用户反复要求的就是这条。
await check('the settings form is a capped table with one setting per row', async () => {
  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const declaration = (selector, property) =>
    rules
      .filter((rule) => rule.sel.split(',').some((part) => part.trim() === selector))
      .flatMap((rule) => [...rule.body.matchAll(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`, 'g'))])
      .map((hit) => hit[1].trim())
      .at(-1) ?? ''
  assert.match(declaration('.kc-root .kset', 'max-width'), /^\d+px$/, 'the form is capped, not stretched across the window')
  assert.match(declaration('.kc-root .kset', 'margin'), /auto/, 'and the leftover width becomes symmetric breathing room')
  // 窄屏那条媒体查询里也有 `.kset-row`，所以直接盯桌面那一条声明。
  assert.match(
    css,
    /\.kc-root \.kset-row \{[^}]*grid-template-columns:\s*104px minmax\(0, 1fr\) 156px/,
    'one row = label / control / right rail, in three fixed columns',
  )
  assert.match(declaration('.kc-root .kset-sec-hd', 'display'), /^flex$/, 'a section head is a single line')
  assert.ok(!/\.kc-root \.setgrid/.test(css), 'the card grid is gone with the cards')
  const form = await readFile(path.join(root, 'panel/settings.js'), 'utf8')
  assert.match(form, /function Row\(\{/, 'rows are one component, not per-field markup')
  assert.match(form, /class: 'kset-sec'/, 'sections are hairline-separated blocks')

  // 0.2.49: 图片行换成「水印 → 对话显示」，两颗开关整组贴表单右沿；视频行也排成满宽行，
  // 于是两颗「对话显示」上下对齐成一列，右沿和通道 / 输出两节的动作按钮落在同一条竖线上。
  const imageRow = form.slice(form.indexOf("label: '图片模型'"), form.indexOf("label: '视频模型'"))
  const videoRow = form.slice(form.indexOf("label: '视频模型'"), form.indexOf("label: '输出目录'"))
  assert.match(imageRow, /wide: true/, 'the image row gives up its right rail so the switch group can reach the form edge')
  assert.match(videoRow, /wide: true/, 'the video row does too — its switch ends on the same edge')
  assert.ok(
    imageRow.indexOf('watermarkSwitch') < imageRow.indexOf('showPillSwitch('),
    '水印 sits left of 对话显示, so both 对话显示 switches stack in one column',
  )
  assert.ok(!/\baction:/.test(imageRow), 'no switch is parked in the right rail any more')
  assert.match(
    css,
    /\.kc-root \.kset-row\.wide \.kset-cv > \.sel \+ \.kset-pillsw,[^{]*\{[^}]*margin-left:\s*auto/,
    'the switch group hugs the form right edge',
  )
  assert.match(
    css,
    /\.kc-root \.kset-row\.wide \.kset-cv > \.btn \{\s*margin-left:\s*auto/,
    'and so does 打开 on the output row',
  )
})

// 0.2.30: 输入框挪进左侧主栏、贴在结果下方——结果只占上面一段，剩下的是提示词的位置。
// 参数（模型/画面/生成）留在右边一窄列；参考图、提示词、生成按钮仍在同一个 composer 里。
await check('the bench uses official tiers, ratios and a duration slider', async () => {
  const bench = await readFile(path.join(root, 'panel/bench.js'), 'utf8')
  const css = await readFile(path.join(root, 'panel/extra.css'), 'utf8')
  for (const token of ['k-res-grid', 'k-ratio-grid', 'k-range', 'k-param-preview', 'resetForModel']) {
    assert.match(bench, new RegExp(token), `bench.js must render ${token}`)
  }
  assert.match(css, /\.k-res-grid/)
  assert.match(css, /\.k-range\b/)
  assert.match(css, /\.k-param-preview/)
})

await check('the bench keeps the composer in the main column, under the result', async () => {
  const bench = await readFile(path.join(root, 'panel/bench.js'), 'utf8')
  const form = (name) => bench.slice(bench.indexOf(`function ${name}(`), bench.indexOf('\nfunction ', bench.indexOf(`function ${name}(`) + 10))
  for (const name of ['ImageForm', 'VideoForm']) {
    const body = form(name)
    assert.ok(body, `${name} must exist`)
    // 表单只剩参数：输入框不在里面了
    assert.ok(!body.includes('h(Composer,'), `${name} no longer owns the composer`)
    assert.ok(!body.includes('promptbox'), `${name} no longer renders the prompt`)
    // 0.2.31: 「画面」「生成」两条分组标题（和右侧横线）去掉了，分组改由间距表达
    assert.ok(!body.includes('SectionHead'), `${name} drops the 画面/生成 group labels`)
    assert.match(body, /className: 'k-group'/, `${name} marks the group break with spacing instead`)
    assert.match(body, /'pform k-flat'/, `${name} opts into the tighter label-free rhythm`)
  }
  // composer 落在主栏，紧跟在结果之后（同一个 .k-stage 里，结果在前）
  const resultAt = bench.indexOf('h(ResultColumn, resultProps(activeMode')
  const composerAt = bench.indexOf("activeMode === 'img' ? imageComposer")
  assert.ok(resultAt > -1, 'the main column renders the result')
  assert.ok(composerAt > resultAt, 'and the composer comes after it, in the same column')
  assert.ok(bench.indexOf("class: 'k-stage'") < composerAt, 'both live inside .k-stage')
  // 两个模式的 gate 都提到这一层：输入框不在表单里，空提示词的焦点逻辑也得跟着上来
  assert.match(bench, /usePromptGate\(img,/, 'the image gate lives in the bench')
  assert.match(bench, /usePromptGate\(vid,/, 'the video gate lives in the bench')
  assert.match(bench, /先写一句描述/, 'the gate still names what is missing')

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const declaration = (selector, property) =>
    rules
      .filter((rule) => rule.sel.split(',').some((part) => part.trim() === selector))
      .flatMap((rule) => [...rule.body.matchAll(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`, 'g'))])
      .map((hit) => hit[1].trim())
      .at(-1) ?? ''
  assert.match(declaration('.kc-root .k-stage', 'display'), /^flex$/, 'the main column stacks result and composer')
  assert.match(declaration('.kc-root .k-flat .prow.k-group', 'margin-top'), /^18px$/, 'the group break is spacing, not a label')
  assert.match(declaration('.kc-root .k-flat .prow + .prow', 'margin-top'), /^5px$/, 'rows inside a group stay tight')
  assert.match(declaration('.kc-root .k-compose-foot .gen', 'width'), /^auto$/, 'the key hugs its label inside the box')
  assert.match(declaration('.kc-root .k-compose-foot .gen', 'margin'), /auto$/, 'and sits at the right end of the action row')
  // 0.2.34: 主栏合成一个框，功能之间只用发丝线分开
  assert.match(css, /\.kc-root \.k-stage \{[^}]*border: 1px solid var\(--border\)/, 'the result and the composer share one frame')
  assert.match(css, /\.kc-root \.k-stage \{[^}]*overflow: hidden/, 'and the frame clips what leans out of it')
  assert.equal(declaration('.kc-root .k-result', 'max-height'), '', 'the frame sets the height, the result no longer caps itself')
  assert.match(
    declaration('.kc-root .k-result', 'flex'),
    /^1 1 0$/,
    'and takes the leftover height instead of its content height — a tall video must not push the page open',
  )
  assert.match(declaration('.kc-root .k-result .col-h', 'background'), /--surface-2/, 'the 结果 strip carries a tint')
  assert.match(declaration('.kc-root .k-result .result-empty', 'border'), /^0$/, 'the canvas inside the frame draws no second border')
  assert.match(declaration('.kc-root .k-compose', 'border-top'), /^1px solid/, 'the composer is the last band, divided by one hairline')
  assert.equal(declaration('.kc-root .k-compose', 'border'), '0', 'the composer no longer owns a full border')
  // 0.2.34: 右栏参数表拉成和左框等高 —— 六行均分、行间发丝线、短控件撑满列宽
  const rail = css.slice(css.indexOf('@media (min-width: 861px)'), css.indexOf('.kc-root .result-empty'))
  assert.ok(rail.includes('.kc-root .pform.k-flat {'), 'the parameter list becomes one framed table')
  assert.match(rail, /border-radius: var\(--r-lg\)/, 'and shares the frame radius of the main column')
  assert.match(rail, /flex: 1 1 0/, 'the rows split the height evenly')
  assert.match(rail, /border-top: 1px solid var\(--border-soft\)/, 'rows are divided by the same hairlines')
  assert.match(rail, /\.prow:first-child \{[^}]*background: var\(--surface-2\)/, 'the model row matches the 结果 strip')
  assert.match(rail, /\.pills button \{[^}]*flex: 1 1 0/, 'short controls fill the column instead of floating')
  assert.match(css, /@media \(min-width: 861px\)/, 'the table only stretches while the two columns sit side by side')

  const app = await readFile(path.join(root, 'panel/app.js'), 'utf8')
  assert.match(app, /view-bench/, 'the bench view opts into the full-height layout')
})

// 0.2.32: 参考图槽位挪到输入框左边并排（3:4 的方块），说明文字搬进占位文案；
// 占位里那个 `@` 画成一枚键帽 —— textarea 的 placeholder 没法只给一个字符上样式。
await check('the composer seats the ref slot beside the prompt and draws the @ key', async () => {
  const bench = await readFile(path.join(root, 'panel/bench.js'), 'utf8')
  const start = bench.indexOf('function Composer(')
  assert.ok(start > -1, 'Composer must exist')
  const composer = bench.slice(start, bench.indexOf('\nfunction ', start + 10))
  assert.match(composer, /class: 'k-compose-main'/, 'the slot and the prompt share one row')
  assert.match(composer, /class: 'k-compose-refs'/, 'the slots keep their own column')
  assert.match(composer, /'k-compose-input'/, 'the prompt owns the drawn hint')
  assert.match(composer, /h\('kbd'/, 'the @ in the hint is a keycap, not punctuation')
  assert.ok(!composer.includes("class: 'k-compose-top'"), 'the stacked slot row above the prompt is gone')
  assert.ok(!composer.includes('placeholder:'), 'the browser placeholder gives way to the drawn hint')
  // 说明文字搬到了占位里：两种模式各说各的那件事
  // 0.2.54：`@主体` 从占位里删掉了 —— 那个写法从来没实现过，占位不该给两种入口。
  assert.match(bench, /选择参考图、输入文字，/, 'image hint keeps refs + text, minus the fake @ 主体')
  assert.match(bench, /选择首帧、输入文字，/, 'video names the first frame instead')
  assert.ok(!/或 @ 主体/.test(bench), 'the placeholder does not advertise an unimplemented @ 主体')

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const declaration = (selector, property) =>
    rules
      .filter((rule) => rule.sel.split(',').some((part) => part.trim() === selector))
      .flatMap((rule) => [...rule.body.matchAll(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`, 'g'))])
      .map((hit) => hit[1].trim())
      .at(-1) ?? ''
  assert.match(declaration('.kc-root .k-compose-main', 'display'), /^flex$/, 'slot and prompt are laid side by side')
  assert.match(declaration('.kc-root .k-compose-main', 'align-items'), /^flex-start$/, 'the prompt starts at the slot top')
  // 0.2.34: 提示词块自己带底色 —— 它是「输入框」，用户得一眼看出来
  // 0.2.35: 输入框比底栏亮一档，亮/暗两套主题里关系一致，所以底色走自己的 token
  assert.match(declaration('.kc-root', '--field'), /var\(--surface\)$/, 'light: the field is the brightest layer')
  assert.match(declaration('.kc-root', '--field-band'), /var\(--surface-2\)$/, 'light: the band around it steps back')
  assert.match(
    css,
    /\[data-theme='dark'\] \{[^}]*--field: var\(--surface-2\)[^}]*--field-band: var\(--surface\)/,
    'dark: the same relationship, with surface-2 as the raised layer',
  )
  assert.match(declaration('.kc-root .k-compose', 'background'), /--field-band/, 'the composer band is the recessed layer')
  assert.match(declaration('.kc-root .k-compose-main', 'background'), /--field/, 'the prompt sits in its own brighter field')
  assert.match(declaration('.kc-root .k-compose-main', 'border-radius'), /px$/, 'the field is a rounded block')
  assert.match(
    css,
    /\.kc-root \.k-compose:focus-within \.k-compose-main \{[^}]*box-shadow/,
    'focus lights the field, not the whole band',
  )
  assert.match(
    css,
    /\.kc-root \.k-compose\.is-req \.k-compose-main \{[^}]*--warn/,
    'the missing-prompt state also rings the field',
  )
  assert.match(declaration('.kc-root .k-ref', 'width'), /^56px$/, 'the slot is a square card, not a pill')
  assert.match(declaration('.kc-root .k-ref', 'height'), /^56px$/, 'as tall as it is wide — one tidy grid')
  assert.match(declaration('.kc-root .k-ref', 'border-radius'), /px$/, 'and it has rounded corners')
  assert.match(declaration('.kc-root .k-compose-ph', 'position'), /^absolute$/, 'the hint floats over the prompt')
  assert.match(declaration('.kc-root .k-compose-ph', 'pointer-events'), /^none$/, 'clicks fall through to the prompt')
  assert.match(declaration('.kc-root .k-compose-box', 'min-height'), /^64px$/, 'the box is taller than one line')
  // 0.2.34: 「生成」不再单独占一行，跟「换个写法」并排
  assert.match(declaration('.kc-root .k-compose-foot', 'flex-wrap'), /^nowrap$/, 'chips and 生成 share one line')
  assert.match(declaration('.kc-root .k-compose-foot .chipsrow', 'flex'), /^1 1 auto$/, 'the chips take the free width')
})

// 0.2.40：参考图 / 首帧 / 尾帧 点下去直接开操作系统的文件对话框（隐藏的 file input），
// 不再先弹面板内的作品网格。缩略图回到一排等大方格——0.2.33 的「相片摞」（旋转 +
// 负边距 + 悬停放大）随之删掉。
await check('reference slots open the OS file dialog and sit as tidy squares', async () => {
  const bench = await readFile(path.join(root, 'panel/bench.js'), 'utf8')
  const local = await readFile(path.join(root, 'panel/local-file.js'), 'utf8')
  assert.match(path.join(root, 'panel/local-file.js'), /local-file\.js$/, 'the dialog helper lives on its own')
  assert.match(bench, /import \{ pickLocalImage \} from '\.\/local-file\.js'/, 'the bench imports the dialog helper')
  assert.match(local, /input\.type = 'file'/, 'a file input is what calls the OS dialog')
  assert.match(local, /input\.click\(\)/, 'and it is clicked as the user clicks the slot')
  assert.match(local, /LOCAL_LIMIT_MB = 10/, 'one careless 40 MB photo is refused before it becomes a request')
  assert.ok(!/is-pile/.test(bench), 'the photo pile is gone')
  assert.ok(!/TILTS|LIFTS|--tilt|--lift/.test(bench), 'so is the fan of angles')
  assert.ok(!/variant: 'badge'/.test(bench), 'and the round add button riding on the pile')
  // 三处入口都走同一个 helper：图片参考图、首帧、尾帧
  assert.match(bench, /pickInto\(\(asset\) => setRefAt\(index, asset\)\)/, 'clicking a filled slot replaces that one')
  assert.match(bench, /pickInto\(\(asset\) => setRefAt\(undefined, asset\)\)/, 'the ＋ appends the next one')
  assert.match(bench, /firstFrame: asset/, 'the first frame comes from the dialog too')
  assert.match(bench, /lastFrame: asset/, 'and so does the last frame')
  // 作品网格只剩「编排挑片段」一处
  assert.match(bench, /onPickClip: \(\) => setPicker\(true\)/, 'the picker survives only for 编排 clips')
  assert.ok(!/setPicker\(\{ type: 'ref'/.test(bench), 'reference images no longer open the in-panel grid')
  const picker = await readFile(path.join(root, 'panel/picker.js'), 'utf8')
  assert.ok(!/type: 'file'/.test(picker), 'the in-panel picker no longer carries a local-file button')
  assert.ok(!/allowLocal/.test(picker), 'nor the flag that used to show it')
  // 选不了的时候用输入框里那一行说，不弹 alert
  assert.match(bench, /role: 'alert'/, 'a refused file reports inline')
  assert.match(bench, /note: refNote/, 'both composers show it')

  const css = (await readFile(path.join(root, 'panel/extra.css'), 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].trim(), body: m[2] }))
  const declaration = (selector, property) =>
    rules
      .filter((rule) => rule.sel.split(',').some((part) => part.trim() === selector))
      .flatMap((rule) => [...rule.body.matchAll(new RegExp(`(?:^|[;\\s])${property}:\\s*([^;]+)`, 'g'))])
      .map((hit) => hit[1].trim())
      .at(-1) ?? ''
  assert.match(declaration('.kc-root .k-ref.filled', 'width'), /^56px$/, 'a filled thumb is the same square as the empty slot')
  assert.match(declaration('.kc-root .k-compose-refs', 'gap'), /^8px$/, 'squares are spaced, never overlapped')
  assert.match(declaration('.kc-root .k-ref', 'border'), /^1px dashed/, 'the empty slot reads as a place to put something')
  assert.equal(declaration('.kc-root .k-compose-refs.is-pile', 'gap'), '', 'the overlap rules are deleted, not dormant')
  // × 在格子里面：探出去会顶到下一张的边
  assert.match(declaration('.kc-root .k-ref-x', 'top'), /^3px$/, 'the remove key sits inside the square')
  assert.match(declaration('.kc-root .k-ref-x', 'right'), /^3px$/, 'in its own corner')
  assert.match(declaration('.kc-root .k-compose-note.is-err', 'color'), /--err/, 'a refused file is an error, not a to-do hint')
})

// 0.2.17: people paste the endpoint, not the base. trimBase has to keep the
// part the plugin appends to, and leave a real base untouched.
{
  const { trimBase } = await import('../lib/config.js')
  const cases = [
    ['https://test.kamente.com/v1/images/generations', 'https://test.kamente.com/v1'],
    ['https://test.kamente.com/v1/images/edits/', 'https://test.kamente.com/v1'],
    ['  https://test.kamente.com/v1/images/generations?x=1#y  ', 'https://test.kamente.com/v1'],
    ['https://test.kamente.com/v1/models', 'https://test.kamente.com/v1'],
    ['https://api.openai.com/v1', 'https://api.openai.com/v1'],
    ['https://test.kamente.com/api/v3', 'https://test.kamente.com/api/v3'],
  ]
  for (const [input, want] of cases) {
    assert.equal(trimBase(input), want, `trimBase(${JSON.stringify(input)})`)
  }
}

for (const disposer of disposers) {
  try {
    await disposer()
  } catch {
    /* ignore */
  }
}

console.log(`\n${failures ? `${failures} failed` : 'all plugin checks passed'}`)
process.exit(failures ? 1 : 0)
