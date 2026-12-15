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

// The shipped browser artifact must be one self-contained script served by DSH.
await check('client.js is self-contained (no runtime dynamic import)', async () => {
  const source = await readFile(path.join(root, 'client.js'), 'utf8')
  assert.ok(!/\bimport\s*\(/.test(source), 'client.js must not call import()')
  assert.ok(!/^\s*import\s/m.test(source), 'client.js must not use static ESM imports')
  assert.match(source, /__ModuleLoader__/)
  assert.match(source, /id:\s*"@kamente\/dsh-media-dev"/)
  for (const marker of ['function App(', 'function SettingsForm(', '.kc-root', 'conversation.view', 'kamente-model-pill', '.km-pill-btn', 'showImagePill', 'showVideoPill', 'function Lightbox(', 'lb-close', 'result-images']) {
    assert.ok(source.includes(marker), `client.js is missing ${marker}`)
  }
  for (const id of ['client.src.js', 'panel/runtime.js', 'panel/data.js', 'panel/css.js', 'panel/app.js', 'panel/store.js', 'panel/ui.js', 'panel/workbench.js', 'panel/overlay.js', 'panel/works.js', 'panel/regenerate.js', 'panel/settings.js', 'panel/update.js']) {
    assert.ok(source.includes(`"${id}"`), `client.js is missing the module ${id}`)
  }
})

await check('the client ships the compact workbench modules and drops the old panel', async () => {
  for (const name of ['client.src.js', 'panel/app.js', 'panel/workbench.js', 'panel/works.js', 'panel/settings.js', 'panel/ui.js', 'panel/styles.css']) {
    assert.ok((await readFile(path.join(root, name), 'utf8')).length > 200, `${name} must exist`)
  }
  for (const removed of ['panel/bench.js', 'panel/cards.js', 'panel/cut.js', 'panel/favorites.js', 'panel/ideas.js', 'panel/theme.css', 'panel/extra.css', 'panel/settings-tab.js']) {
    assert.equal(await readFile(path.join(root, removed), 'utf8').catch(() => ''), '', `${removed} should be removed with the rewrite`)
  }
})

await check('a hot-reloaded client replaces its injected panel stylesheet', async () => {
  const source = await readFile(path.join(root, 'client.src.js'), 'utf8')
  const hook = source.slice(source.indexOf('function usePanelStyles'), source.indexOf('function Failure'))
  assert.equal((hook.match(/node\.textContent = PANEL_CSS/g) ?? []).length, 1)
  assert.ok(hook.indexOf('document.head.appendChild(node)') < hook.indexOf('node.textContent = PANEL_CSS'),
    'the existing style tag must also receive the newest embedded CSS')
})

await check('design tokens cover dark and light, visible focus and container breakpoints', async () => {
  const css = await readFile(path.join(root, 'panel/styles.css'), 'utf8')
  assert.match(css, /\.kc-root\[data-theme="light"\]\{/)
  assert.match(css, /\.kc-root :focus-visible\{outline:2px solid var\(--focus\);outline-offset:2px\}/)
  assert.match(css, /@container kc \(max-width: 1024px\)\{/)
  assert.match(css, /@container kc \(max-width: 720px\)\{/)
  assert.match(css, /\.kc-root \.btn\{[^}]*height:34px/)
  assert.match(css, /\.kc-root \.topbar\{[^}]*justify-content:flex-end/)
  assert.match(css, /\.kc-root \.nav\{[^}]*justify-content:flex-end[^}]*flex-wrap:wrap/)
  assert.ok(!css.includes('.kc-root .side{'), 'the persistent left rail is gone')
  assert.ok(!css.includes('.side-foot'), 'settings joins the same top navigation row')
  assert.ok(!/linear-gradient\(135deg,#4F6BFF|radial-gradient/.test(css), 'no template-gradient decoration')
})

await check('primary navigation is the right-aligned top bar, with settings in the same row', async () => {
  const app = await readFile(path.join(root, 'panel/app.js'), 'utf8')
  assert.match(app, /h\('header', \{ className: 'topbar' \}/)
  assert.match(app, /h\('nav', \{ className: 'nav', 'aria-label': 'Kmedia 导航' \}/)
  assert.ok(!app.includes("className: 'side'"), 'no left navigation rail')
  assert.ok(!app.includes("className: 'brand'"), 'no branding block consumes the content column')
  assert.ok(!app.includes('side-foot'), 'settings is part of the same nav, not a separate rail footer')
  assert.match(app, /h\('span', null, '设置'\)/)
})

await check('composer model pills keep the host menu material and accessible keyboard menu', async () => {
  const source = await readFile(path.join(root, 'client.src.js'), 'utf8')
  assert.match(source, /\.km-pill-btn\{[^}]*width:28px;height:28px/)
  assert.match(source, /\.km-pill-menu\{[^}]*position:fixed[^}]*width:188px/)
  assert.match(source, /\.km-pill-menu\{[^}]*--dsw-radius-lg/)
  assert.match(source, /role: 'menuitemradio'/)
  assert.match(source, /'aria-checked': String\(option\.value === current\)/)
  assert.match(source, /ReactDOM\.createPortal\(/)
  assert.match(source, /ArrowDown/)
  assert.match(source, /event\.key === 'Escape'/)
})

await check('previews use the frame-wide overlay and borrow the host image lightbox', async () => {
  const client = await readFile(path.join(root, 'client.src.js'), 'utf8')
  const overlay = await readFile(path.join(root, 'panel/overlay.js'), 'utf8')
  const ui = await readFile(path.join(root, 'panel/ui.js'), 'utf8')
  assert.match(client, /function ShotPreviewLayer\(/)
  assert.match(client, /require\('@deepseek-ai\/dsh-client-ui-primitives'\)/)
  assert.match(client, /h\(Lightbox, \{ work, files, index: at, onClose: closeShot \}\)/)
  assert.match(overlay, /export function PreviewLayer/)
  assert.match(overlay, /h\(Lightbox, \{ work: current\.work/)
  assert.match(overlay, /className: 'sheet-narrow'/)
  assert.match(ui, /export function Lightbox\(/)
  assert.match(ui, /function useDialog\(/)
  assert.match(ui, /event\.key === 'Escape'/)
  assert.match(ui, /event\.key === 'ArrowLeft'/)
})

await check('the library keeps whole thumbnails, batch delete and accessible selection', async () => {
  const works = await readFile(path.join(root, 'panel/works.js'), 'utf8')
  const store = await readFile(path.join(root, 'panel/store.js'), 'utf8')
  const css = await readFile(path.join(root, 'panel/styles.css'), 'utf8')
  const card = works.slice(works.indexOf('export function WorkCard'), works.indexOf('function ImportDialog'))
  assert.ok(!card.includes("icon: 'trash'"), 'cards do not carry per-card delete menus')
  assert.match(works, /confirmAction\(\{ title: '彻底删除'/)
  assert.match(works, /ws\.removeWorks\(picked, 'both'\)/)
  assert.match(store, /client\.deleteWorks\(ids, modeArg\)/)
  assert.match(card, /role: 'checkbox'/)
  assert.match(card, /'aria-checked': String\(selected\)/)
  assert.match(css, /\.kc-root \.work-media\{[^}]*aspect-ratio:4\/3/)
  assert.match(css, /\.kc-root \.thumb img\{[^}]*object-fit:contain/)
  assert.match(works, /从对话导入/)
  assert.match(works, /importCandidates/)
})

await check('library cards expose regenerate and review the editable prompt before submitting', async () => {
  const works = await readFile(path.join(root, 'panel/works.js'), 'utf8')
  const regenerate = await readFile(path.join(root, 'panel/regenerate.js'), 'utf8')
  const app = await readFile(path.join(root, 'panel/app.js'), 'utf8')
  const ui = await readFile(path.join(root, 'panel/ui.js'), 'utf8')
  const css = await readFile(path.join(root, 'panel/styles.css'), 'utf8')
  const card = works.slice(works.indexOf('export function WorkCard'), works.indexOf('function ImportDialog'))
  assert.match(card, /work-regen/)
  assert.match(card, /'重新生成'/)
  assert.ok(!card.includes('按原参数重新生成'), 'the card action now opens the editable prompt instead of silently replaying')
  assert.ok(!card.includes('work-time'), 'cards no longer spend a row on the created time')
  assert.ok(!card.includes('dayText'), 'cards do not render the created time')
  assert.equal((card.match(/className: 'work-row'/g) ?? []).length, 1, 'card actions collapse into one row')
  assert.match(card, /'aria-label': '做视频'/)
  assert.match(card, /'aria-label': '加入编排'/)
  assert.match(card, /title: '重新生成'/)
  assert.ok(!card.includes("}, '做视频')"), '做视频 is icon-only')
  assert.ok(!card.includes("}, '重新生成')"), '重新生成 is icon-only')
  assert.ok(!card.includes("}, '加入编排')"), '加入编排 is icon-only')
  const kinds = works.slice(works.indexOf('const KINDS'), works.indexOf('const STATE_LABEL'))
  assert.ok(!kinds.includes("value: 'film'") && !kinds.includes("'成片'"), '作品 has no 成片 filter segment')
  assert.ok(!css.includes('.work-time'), 'the unused time style is removed')
  assert.match(works, /RegenerateDialog/)
  assert.match(works, /ws\.generate\(regeneratePayload\(work, prompt\)\)/)
  assert.match(regenerate, /export function regeneratePayload/)
  assert.match(regenerate, /export function regenerateSummary/)
  assert.match(regenerate, /export function RegenerateDialog/)
  assert.match(regenerate, /value: prompt/)
  assert.match(regenerate, /onChange: \(event\) => \{ setNeed\(false\); setError\(''\); setPrompt\(event\.target\.value\) \}/)
  assert.match(regenerate, /await onSubmit\(work, text\)/)
  assert.match(regenerate, /disabled: busy, onClick: submit/)
  assert.match(css, /\.kc-root \.sheet\.sheet-regenerate\{/)
  assert.match(css, /\.kc-root \.regen-prompt\{/)
  assert.match(css, /\.kc-root \.work-regen\{/)
  assert.match(app, /label: '灵感', icon: 'bulb'/)
  assert.match(app, /label: '收藏', icon: 'star'/)
  assert.match(ui, /\n  bulb: '/)
  assert.ok(!app.includes("label: '灵感', icon: 'spark'"), 'inspiration has its own lightbulb, not the favorite star')
})

await check('settings has one reusable form with credential, model, ffmpeg and danger controls', async () => {
  const settings = await readFile(path.join(root, 'panel/settings.js'), 'utf8')
  const app = await readFile(path.join(root, 'panel/app.js'), 'utf8')
  assert.match(settings, /export function SettingsForm\(/)
  assert.match(settings, /export function SettingsTab\(/)
  assert.match(settings, /switchProtocol/)
  assert.match(settings, /onRevealKey/)
  assert.match(settings, /startInstall\(\{ upgrade: true \}\)/)
  assert.match(settings, /confirmAction\(\{/)
  assert.match(settings, /setStatus\(null\)\s*\n\s*onChange\(patch\)/)
  for (const gone of ['defaultImageSize', 'defaultVideoSize', 'defaultImageCount', 'defaultVideoCount', 'BUILD']) {
    assert.ok(!settings.includes(gone), `legacy settings detail should stay removed: ${gone}`)
  }
  assert.match(settings, /VersionChip/)
  assert.match(settings, /settings-version/)
  assert.ok(app.includes('h(SettingsTab, { ws, update })'), 'settings receives the update state for the version chip')
  assert.ok(!app.includes('VersionChip'), 'the top navigation does not carry a version chip')
})

await check('workbench keeps results above the prompt and one truthful parameter rail', async () => {
  const bench = await readFile(path.join(root, 'panel/workbench.js'), 'utf8')
  const settings = await readFile(path.join(root, 'panel/data.js'), 'utf8')
  assert.match(bench, /function ImageParams\(/)
  assert.match(bench, /function VideoParams\(/)
  assert.match(bench, /function CutWorkspace\(/)
  assert.match(bench, /className: 'stage-column'/)
  assert.match(bench, /h\(ResultStage, \{ kind: mode/)
  assert.match(bench, /h\(Composer, \{ kind: 'img'/)
  assert.match(bench, /h\(Composer, \{ kind: 'vid'/)
  assert.match(bench, /type: 'range'/)
  assert.match(bench, /durationRange\(spec\)/)
  assert.match(bench, /defaultPair\(spec, tier, ratio\)/)
  assert.match(bench, /label: '清晰度'/)
  assert.match(bench, /label: '画幅'/)
  assert.match(settings, /export function pixelsFor\(/)
  assert.match(settings, /export function servedIds\(/)
  assert.match(bench, /ws\.cancelTask\(task\?\.id\)/)
})

await check('reference slots open the OS file dialog and enforce the 10 MB inline limit', async () => {
  const local = await readFile(path.join(root, 'panel/local-file.js'), 'utf8')
  const bench = await readFile(path.join(root, 'panel/workbench.js'), 'utf8')
  const css = await readFile(path.join(root, 'panel/styles.css'), 'utf8')
  assert.match(local, /export const LOCAL_LIMIT_MB = 10/)
  assert.match(local, /input\.type = 'file'/)
  assert.match(local, /readAsDataURL/)
  assert.match(local, /input\.click\(\)/)
  assert.match(bench, /function RefSlot\(/)
  assert.match(bench, /const picked = await pickLocalImage\(\)/)
  assert.match(bench, /role: 'alert'/)
  assert.match(css, /\.kc-root \.ref-slot\{[^}]*width:64px;height:64px/)
  assert.match(css, /\.kc-root \.ref-slot\.empty\{[^}]*border:1px dashed/)
})

await check('handwritten source volume is at most half of the frozen baseline', async () => {
  const { readdir } = await import('node:fs/promises')
  const baseline = JSON.parse(await readFile(path.join(root, 'docs/source-baseline.json'), 'utf8'))
  const files = ['client.src.js', 'index.js', 'bin/kamente.js']
  for (const dir of ['lib', 'panel', 'scripts']) {
    for (const name of await readdir(path.join(root, dir))) {
      if (/\.(js|mjs|css)$/.test(name) && name !== 'client.js') files.push(`${dir}/${name}`)
    }
  }
  let total = 0
  for (const name of [...new Set(files)]) {
    const text = (await readFile(path.join(root, name), 'utf8')).replace(/\r\n/g, '\n')
    const lines = text.split('\n')
    if (lines.at(-1) === '') lines.pop()
    total += lines.length
  }
  const budget = Math.floor(baseline.totalLines * 0.5)
  console.log(`       source: ${total} lines vs ${baseline.totalLines} baseline (${(100 - (total / baseline.totalLines) * 100).toFixed(1)}% smaller; budget ${budget})`)
  assert.ok(total <= budget, `source grew to ${total} lines; budget is ${budget}`)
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
