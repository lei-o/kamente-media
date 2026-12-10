/**
 * Browser harness for the React panel.
 *
 * Serves the panel modules, React (vendored for tests only), a token-injecting
 * page and an API proxy in front of a local service with fake-gateway content —
 * the same shape the DSH plugin uses (`/kamente-media/api`). Run:
 *
 *   node test/panel-harness.mjs [port]
 *
 * then open http://127.0.0.1:<port>/?tab=bench&mode=vid
 */
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, readFile, stat } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { Service } from '../lib/server.js'
import { serveStatic } from './serve-static.mjs'
import { fileKeyAdapter } from '../lib/config.js'
import { startFakeGateway } from './fake-gateway.mjs'
import { detectFfmpeg } from '../lib/film.js'
import { dayStamp } from '../lib/util.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')
const panelRoot = path.join(pkgRoot, 'panel')
const vendorRoot = path.join(here, 'vendor')
const port = Number(process.argv[2] ?? 47331)
const pkg = JSON.parse(await readFile(path.join(pkgRoot, 'package.json'), 'utf8'))

const stateDir = process.env.KAMENTE_HOME ?? (await mkdtemp(path.join(os.tmpdir(), 'kamente-harness-')))
const outputDir = path.join(stateDir, 'kamente-output')
// Live mode: talk to the real gateway instead of the fake one, and skip the
// seeded works (they would cost real generations).
const live = process.env.KAMENTE_HARNESS_LIVE === '1'
const liveBase = process.env.KAMENTE_HARNESS_BASE ?? 'https://test.kamente.com/v1'
const liveProtocol = process.env.KAMENTE_HARNESS_PROTOCOL === 'kamente' ? 'kamente' : 'openai'

const ffmpeg = await detectFfmpeg('')
let imageBuffer = null
if (ffmpeg.found) {
  const sample = path.join(os.tmpdir(), `kamente-harness-${process.pid}.png`)
  await new Promise((resolve) => {
    const child = spawn(
      ffmpeg.path,
      ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'gradients=s=1200x900:c0=0x14243a:c1=0x9a5230', '-frames:v', '1', sample],
      { windowsHide: true },
    )
    child.on('close', resolve)
  })
  imageBuffer = await readFile(sample).catch(() => null)
}

const gateway = live ? { port: 0, close: async () => {} } : await startFakeGateway({ imageBuffer })
const service = new Service({
  stateDir,
  config: {
    baseURL: live ? liveBase : `http://127.0.0.1:${gateway.port}`,
    protocol: live ? liveProtocol : 'kamente',
    outputDir,
    port: 0,
    maxConcurrent: 4,
  },
  keys: fileKeyAdapter(path.join(stateDir, 'api-key')),
})
await service.start({ port: 0 })
await service.configStore.setKey(
  // 假的也是一把像 key 的 key：设置页现在显示真实 key 的头尾各 4 位，
  // 用一个 `harness-key` 那样的短串会把掩码画成看不出来的样子。
  live ? (await readFile(path.join(os.homedir(), '.kamente', 'api-key'), 'utf8')).trim() : 'sk-harness0123456789abcdef',
)
if (live) console.log(`live      ${liveProtocol} -> ${liveBase}`)

async function waitTask(id, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const task = service.queue.get(id)
    if (task && ['done', 'failed', 'cancelled', 'interrupted'].includes(task.phase)) return task
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('timed out')
}

async function generate(job) {
  // Live mode must not spend real generations on seed data; the bench still
  // calls the real gateway through POST /api/generate.
  if (live) return { id: job.workId ?? 'live-seed', phase: 'done' }
  const task = service.queue.submit(job)
  return waitTask(task.id)
}

// --- seed: images, one chat image, two real clips, favorites -----------------
await generate({
  kind: 'image',
  workId: 'w_h_image_1',
  model: 'doubao-seedream-5.5',
  prompt: '雨夜霓虹街头，招牌倒影，电影感',
  params: { width: 1200, height: 900, count: 4, format: 'png', watermark: false },
  source: 'bench',
  refs: [],
})
await generate({
  kind: 'image',
  workId: 'w_h_image_2',
  model: 'doubao-seedream-5.0',
  prompt: '小猫，低角度棚拍，白底',
  params: { width: 1024, height: 1024, count: 2, format: 'png', watermark: false },
  source: 'chat',
  refs: [],
})

async function makeClip(name, size, seconds, withAudio) {
  if (!ffmpeg.found) return false
  const file = path.join(outputDir, dayStamp(), 'seeds', name)
  await mkdir(path.dirname(file), { recursive: true })
  const args = ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=${size}:rate=30:duration=${seconds}`]
  if (withAudio) args.push('-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`)
  args.push('-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast')
  if (withAudio) args.push('-c:a', 'aac', '-shortest')
  args.push(file)
  await new Promise((resolve, reject) => {
    const child = spawn(ffmpeg.path, args, { windowsHide: true })
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg ${code}`))))
  })
  return true
}

const { extractPoster } = await import('../lib/film.js')
const clips = [
  { id: 'w_h_clip_a', name: 'a', file: 'a.mp4', prompt: '晨光里的咖啡杯', width: 1280, height: 720, audio: true },
  { id: 'w_h_clip_b', name: 'b', file: 'b.mp4', prompt: '雨夜霓虹街头', width: 720, height: 1280, audio: false },
  { id: 'w_h_clip_c', name: 'c', file: 'c.mp4', prompt: '海浪拍岸', width: 1280, height: 720, audio: false },
]
for (const clip of clips) {
  const ok = await makeClip(clip.file, `${clip.width}x${clip.height}`, 5, clip.audio)
  if (!ok) continue
  const rel = `${dayStamp()}/seeds/${clip.file}`
  const posterRel = `${dayStamp()}/seeds/${clip.name}-poster.jpg`
  const files = [{ rel, bytes: (await stat(service.store.abs(rel))).size, mime: 'video/mp4', role: 'main' }]
  if (ffmpeg.found && (await extractPoster(ffmpeg.path, service.store.abs(rel), service.store.abs(posterRel)))) {
    files.push({ rel: posterRel, bytes: (await stat(service.store.abs(posterRel))).size, mime: 'image/jpeg', role: 'poster' })
  }
  await service.store.add({
    id: clip.id,
    kind: 'video',
    status: 'succeeded',
    source: 'bench',
    prompt: clip.prompt,
    model: 'doubao-seedance-2.5',
    params: { width: clip.width, height: clip.height, count: 1, duration: 5 },
    files,
    durationSec: 5,
  })
}

await service.store.favorite('w_h_clip_a', { favorite: true, folder: '客户 A 提案' })
await service.store.favorite('w_h_image_2', { favorite: true, folder: '未分组' })

// --- web: harness page + panel modules + React vendor + API proxy ----------
const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function page() {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Kmedia · React panel harness</title>
<link rel="stylesheet" href="/panel/theme.css"/>
<link rel="stylesheet" href="/panel/extra.css"/>
<style>html,body{margin:0;height:100%;background:#0c0e11;} #root{height:100%;}
/* ?chrome=1 fakes the host: a toolbar above the panel, and a pane that is a
   containing block (transform) — which is what stops a fixed overlay rendered
   inside the pane from covering the window. */
.host-bar{position:fixed;top:0;left:0;right:0;height:48px;z-index:5;display:flex;align-items:center;gap:8px;padding:0 12px;background:#f7f8fa;color:#111;font:13px/1.4 "Segoe UI","Microsoft YaHei",sans-serif}
.host-bar button{font:inherit;padding:4px 10px;border:1px solid #d0d7de;border-radius:6px;background:#fff;cursor:pointer}
.host-pane{position:fixed;inset:48px 0 0 0;transform:translateZ(0);overflow:hidden}
</style>
</head><body>
<div id="root"></div>
<div id="overlay"></div>
<script>window.__KAMENTE_TOKEN__=${JSON.stringify(service.token)};</script>
<script src="/vendor/react.js"></script>
<script src="/vendor/react-dom.js"></script>
<script type="module">
  import { setRuntime } from '/panel/runtime.js'
  import { createApi } from '/panel/data.js'
  import { App } from '/panel/app.js'
  import { PreviewLayer } from '/panel/overlay.js'
  const params = new URLSearchParams(location.search)
  const runtime = {
    React: window.React,
    ReactDOM: window.ReactDOM,
    api: createApi({ baseUrl: '/api', token: window.__KAMENTE_TOKEN__ }),
    embed: params.get('embed') === 'dsh',
  }
  setRuntime(runtime)
  window.__KAMENTE_RUNTIME__ = runtime
  const theme = params.get('theme') === 'light' ? 'light' : 'dark'
  const rootEl = document.getElementById('root')

  // Pretend to be the host: a toolbar above the panel, and the panel inside a
  // pane that establishes a containing block. Both are what kept "应用 / 编辑"
  // above a preview rendered in place; a portalled layer has to beat them.
  if (params.get('chrome') === '1') {
    document.body.insertAdjacentHTML(
      'afterbegin',
      '<div class="host-bar"><strong>DSH</strong><button type="button" data-host="apply">应用</button><button type="button" data-host="edit">编辑</button><span data-host="hits" style="margin-left:8px;color:#6b7280">clicks 0</span></div>',
    )
    const pane = document.createElement('div')
    pane.className = 'host-pane'
    rootEl.replaceWith(pane)
    pane.appendChild(rootEl)
    let hits = 0
    const label = document.querySelector('[data-host="hits"]')
    for (const button of document.querySelectorAll('.host-bar button')) {
      button.addEventListener('click', () => {
        hits += 1
        label.textContent = \`clicks \${hits}\`
      })
    }
    window.__hostClicks = () => hits
  }

  // 宿主那一半：DSH 把 preview 这类「整框浮层」放在自己的 shell.overlay 里，
  // 它是 app 根的一级兄弟，不在面板那个（可能带 transform 的）容器内。
  // harness 用第二个 root 复现这层关系。
  window.ReactDOM.createRoot(document.getElementById('overlay')).render(window.React.createElement(PreviewLayer, { theme }))

  window.ReactDOM.createRoot(rootEl).render(
    window.React.createElement(App, {
      initialTab: params.get('tab') || 'work',
      initialMode: params.get('mode') || 'vid',
      theme,
    }),
  )
</script>
<script>
  addEventListener('message', (event) => {
    if (event.data?.type === 'kamente:theme') document.documentElement.dataset.hostTheme = event.data.theme
  })
</script>
</body></html>`
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url ?? '/', 'http://harness')
  const pathname = url.pathname

  if (pathname === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
    res.end(page())
    return
  }

  if (pathname === '/favicon.ico') {
    res.writeHead(204)
    res.end()
    return
  }

  // `panel/build.js` is virtual in the shipped bundle (scripts/build-client.mjs
  // generates it from package.json), so the harness has to synthesise it too.
  if (pathname === '/panel/build.js') {
    const body = `export const BUILD = ${JSON.stringify(String(pkg.version))}`
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' })
    res.end(body)
    return
  }

  if (pathname.startsWith('/panel/')) {
    await serveStatic(req, res, {
      root: panelRoot,
      pathname: pathname.slice('/panel'.length),
    })
    return
  }

  if (pathname.startsWith('/vendor/')) {
    await serveStatic(req, res, { root: vendorRoot, pathname: pathname.slice('/vendor'.length) })
    return
  }

  if (pathname === '/api/health' || pathname.startsWith('/api/')) {
    try {
      const target = `${service.origin}${pathname === '/api/health' ? '/health' : pathname}${url.search}`
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const headers = { 'x-kamente-token': service.token }
      if (chunks.length) headers['content-type'] = req.headers['content-type'] ?? 'application/json'
      if (req.headers.range) headers.range = String(req.headers.range)
      const upstream = await fetch(target, {
        method: req.method,
        headers,
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      })
      const buffer = Buffer.from(await upstream.arrayBuffer())
      const contentType = upstream.headers.get('content-type') ?? JSON_HEADERS['content-type']
      const passthrough = {}
      for (const name of ['content-type', 'content-range', 'accept-ranges', 'content-disposition', 'cache-control']) {
        const value = upstream.headers.get(name)
        if (value) passthrough[name] = value
      }
      res.writeHead(upstream.status, { ...passthrough, 'content-type': contentType, 'content-length': String(buffer.length) })
      res.end(buffer)
    } catch (error) {
      res.writeHead(503, JSON_HEADERS)
      res.end(JSON.stringify({ ok: false, message: String(error?.message ?? error) }))
    }
    return
  }

  res.writeHead(404, JSON_HEADERS)
  res.end(JSON.stringify({ ok: false, message: 'not found' }))
})

server.listen(port, '127.0.0.1', () => {
  console.log(`harness   http://127.0.0.1:${port}/`)
  console.log(`service   ${service.origin}`)
  console.log(`state     ${stateDir}`)
})

const shutdown = async () => {
  await service.stop()
  await gateway.close()
  server.close(() => process.exit(0))
}
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
