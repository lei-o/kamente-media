/**
 * Client-half harness: loads the real `client.js` with a stand-in
 * `window.__ModuleLoader__` and renders what DSH would render —
 * the conversation view (React panel) and a `tool.call.toolview` card.
 *
 *   node test/client-harness.mjs [port]
 *   open http://127.0.0.1:<port>/?view=panel    (or ?view=card)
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
import { detectFfmpeg, extractPoster } from '../lib/film.js'
import { dayStamp } from '../lib/util.js'

const here = path.dirname(fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(here, '..')
const port = Number(process.argv[2] ?? 47341)
// The update endpoints live in the Host half, which this harness replaces.
// `KAMENTE_HARNESS_UPDATE` picks the canned answer: none | available | staged.
const updateMode = process.env.KAMENTE_HARNESS_UPDATE ?? 'available'
const shipped = JSON.parse(await readFile(path.join(pkgRoot, 'package.json'), 'utf8'))

const stateDir = process.env.KAMENTE_HOME ?? (await mkdtemp(path.join(os.tmpdir(), 'kamente-client-')))
const outputDir = path.join(stateDir, 'out')

const ffmpeg = await detectFfmpeg('')
let imageBuffer = null
if (ffmpeg.found) {
  const sample = path.join(os.tmpdir(), `kamente-client-${process.pid}.png`)
  await new Promise((resolve) => {
    spawn(ffmpeg.path, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'gradients=s=1200x900:c0=0x132033:c1=0x93502c', '-frames:v', '1', sample], { windowsHide: true }).on('close', resolve)
  })
  imageBuffer = await readFile(sample).catch(() => null)
}

const gateway = await startFakeGateway({ imageBuffer })
const service = new Service({
  stateDir,
  config: { baseURL: `http://127.0.0.1:${gateway.port}`, outputDir, port: 0 },
  keys: fileKeyAdapter(path.join(stateDir, 'api-key')),
})
await service.start({ port: 0 })
await service.configStore.setKey('client-harness-key')

async function waitTask(id) {
  const deadline = Date.now() + 120000
  while (Date.now() < deadline) {
    const task = service.queue.get(id)
    if (task && ['done', 'failed', 'cancelled', 'interrupted'].includes(task.phase)) return task
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  throw new Error('timeout')
}

const imageTask = service.queue.submit({
  kind: 'image',
  workId: 'w_c_image',
  model: 'doubao-seedream-5.5',
  prompt: '电商主图，1:1 正方形构图。整幅是一张平铺的大纸，纸色 #F4EEE2 暖白，从画框左边铺到右边、上边铺到下边，四边都不留缝；中央是一枚极简的暖金色线条图标，线条粗细一致、端点圆润，图标下方一行小字。',
  params: { width: 1200, height: 900, count: 4, format: 'png', watermark: false },
  source: 'bench',
  refs: [],
})
await waitTask(imageTask.id)

// A real clip for the video tool card.
if (ffmpeg.found) {
  const file = path.join(outputDir, dayStamp(), 'seeds', 'card.mp4')
  await mkdir(path.dirname(file), { recursive: true })
  await new Promise((resolve, reject) => {
    spawn(ffmpeg.path, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=size=1280x720:rate=30:duration=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', file], { windowsHide: true }).on('close', (code) => (code === 0 ? resolve() : reject(new Error('ffmpeg'))))
  })
  const rel = `${dayStamp()}/seeds/card.mp4`
  const posterRel = `${dayStamp()}/seeds/card-poster.jpg`
  const files = [{ rel, bytes: (await stat(service.store.abs(rel))).size, mime: 'video/mp4', role: 'main' }]
  if (await extractPoster(ffmpeg.path, service.store.abs(rel), service.store.abs(posterRel))) {
    files.push({ rel: posterRel, bytes: (await stat(service.store.abs(posterRel))).size, mime: 'image/jpeg', role: 'poster' })
  }
  await service.store.add({
    id: 'w_c_video',
    kind: 'video',
    status: 'succeeded',
    source: 'bench',
    prompt: '晨光里的咖啡杯，缓慢推近',
    model: 'doubao-seedance-2.5',
    params: { width: 1280, height: 720, count: 1, duration: 5 },
    files,
    durationSec: 5,
  })
}

/** The canned update answer the real Host half would produce. */
function updatePayload() {
  const current = shipped.version
  const latest = current.replace(/(\d+)$/, (part) => String(Number(part) + 1))
  const pending = updateMode === 'pending'
  const available = updateMode === 'available' || updateMode === 'staged'
  const installed = pending ? latest : current
  const stagedFile = path.join(stateDir, 'updates', `kamente-dsh-media-dev-${latest}.tgz`)
  return {
    ok: true,
    name: '@kamente/dsh-media-dev',
    current,
    installed,
    latest: available || pending ? latest : current,
    available,
    publishedAt: '2026-12-03T09:40:00.000Z',
    notes: available ? ['设置页输入框与按钮并成一行', '输出目录与「打开输出目录」同一行', '输入框让位给按钮'] : [],
    tarball: { url: 'https://test.kamente.com/media/update/releases/x.tgz', sha256: 'a'.repeat(64), size: 169045 },
    source: 'https://test.kamente.com/media/update/update.json',
    checkedAt: new Date().toISOString(),
    staged: updateMode === 'staged' ? { file: stagedFile, version: latest } : null,
  }
}

const page = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>Kmedia · client harness</title>
<style>html,body{margin:0;height:100%;background:#0c0e11;color:#e9ebee;font:13px/1.5 "Segoe UI","Microsoft YaHei",sans-serif}
#root{height:100%;display:flex;flex-direction:column}
#card{padding:16px;display:grid;gap:12px;max-width:640px}
.host-stage{position:relative;height:100%;display:flex;align-items:center;justify-content:center;padding:40px;box-sizing:border-box}
h4{margin:0;font-size:12px;color:#8a929d;font-weight:600}
</style></head><body>
<div id="root"></div>
<script src="/vendor/react.js"></script>
<script src="/vendor/react-dom.js"></script>
<script>
  const captured = []
  let applied = null
  // 宿主的共享模块里有 @deepseek-ai/dsh-client-ui-primitives（消息图片的灯箱
  // 就是它）。这里给一个同形替身：backdrop > stage > (mask, img, close)，portal 到
  // body、z-index 1000、Esc / 点遮罩关闭、只画一张 img。?native=0 时不提供它，
  // 用来验证「宿主没这个模块」的退路。
  const params0 = new URLSearchParams(location.search)
  if (params0.get('native') !== '0') {
    const R = window.React
    const D = window.ReactDOM
    function ImageLightbox({ src, alt, labels, onClose }) {
      R.useEffect(() => {
        const onKey = (event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          onClose()
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
      }, [onClose])
      return D.createPortal(
        R.createElement('div',
          { 'data-host-lightbox': '1', role: 'dialog', 'aria-modal': 'true', 'aria-label': labels && labels.dialog, style: { position: 'fixed', inset: 0, zIndex: 1000 } },
          // 内边距写在类里而不是 inline style：宿主也是这样，inline 会盖过我们给说明条让位的规则。
          R.createElement('div', { 'data-host-stage': '1', className: 'host-stage' },
            R.createElement('div', { 'data-host-mask': '1', onMouseDown: onClose, style: { position: 'absolute', inset: 0, background: 'rgba(4,6,9,.72)', backdropFilter: 'blur(6px)' } }),
            R.createElement('img', { className: 'host-lightbox-image', src, alt, style: { maxWidth: 'min(100%,1600px)', maxHeight: '100%', objectFit: 'contain', borderRadius: 16, boxShadow: '0 24px 60px rgba(0,0,0,.5)', position: 'relative' } }),
            R.createElement('button', { type: 'button', 'data-host-close': '1', 'aria-label': labels && labels.close, onClick: onClose, style: { position: 'absolute', top: 20, right: 20, width: 36, height: 36, borderRadius: 999, border: '.5px solid rgba(255,255,255,.24)', background: '#1b1f24', color: '#eef2f7', cursor: 'pointer' } }, '×'))),
        document.body,
      )
    }
    window.__primitives__ = { ImageLightbox }
  }
  window.__ModuleLoader__ = {
    load({ factory }) {
      applied = factory((name) => {
        if (name === 'react') return window.React
        if (name === 'react-dom') return window.ReactDOM
        if (name === '@deepseek-ai/dsh-client-ui-primitives') return window.__primitives__
        return undefined
      })
    },
  }
  window.__captured = captured
  window.__applyClient = () => {
    const ctx = {
      slots: {
        inject(owner, callback) { callback() },
        register(spec, component) { captured.push({ spec, component }); return () => {} },
      },
      locale: {
        register() {},
        bind() { return (key) => key },
      },
    }
    applied.apply(ctx)
    return captured
  }
</script>
<script src="/kamente-media/client.js"></script>
<script type="module">
  const params = new URLSearchParams(location.search)
  const view = params.get('view') || 'panel'
  const html = (text) => window.React.createElement('div', null, text)
  try {
    const regs = window.__applyClient()
    const rootEl = document.getElementById('root')
    const ReactDOM = window.ReactDOM
    if (view === 'card') {
      const card = regs.find((r) => r.spec.name === 'tool.call.toolview' && r.spec.key === 'kamente_video')
      const worksCard = regs.find((r) => r.spec.name === 'tool.call.toolview' && r.spec.key === 'kamente_works')
      // 卡片和整窗浮层一起挂：DSH 里 shell.overlay 一直是在的，聊天卡片点开的
      // 大图就住在那层里（client.src.js 的 ShotPreviewLayer）。
      const overlay = regs.find((r) => r.spec.name === 'shell.overlay')
      ReactDOM.createRoot(rootEl).render(window.React.createElement(window.React.Fragment, null,
      window.React.createElement('div', { id: 'card' },
        window.React.createElement('h4', null, 'kamente_image · 完成（点缩略图应弹出大图）'),
        window.React.createElement(card.component, {
          phase: 'result', toolName: 'kamente_image', callId: 'c0',
          block: { args: { prompt: '电商主图，1:1 正方形构图' }, result: { ok: true, workId: 'w_c_image', width: 1200, height: 900 } },
          useDisclosure: () => ({ open: true, setOpen() {}, toggle() {} }),
        }),
        window.React.createElement('h4', null, 'kamente_video · 完成'),
        window.React.createElement(card.component, {
          phase: 'result', toolName: 'kamente_video', callId: 'c1',
          block: { args: { prompt: '晨光里的咖啡杯，缓慢推近', width: 1280, height: 720 }, result: { ok: true, workId: 'w_c_video', openUrl: 'http://127.0.0.1:47321/?tab=work&work=w_c_video', width: 1280, height: 720, durationSec: 5 } },
          useDisclosure: () => ({ open: true, setOpen() {}, toggle() {} }),
        }),
        window.React.createElement('h4', null, 'kamente_video · 生成中'),
        window.React.createElement(card.component, {
          phase: 'start', toolName: 'kamente_video', callId: 'c2',
          block: { args: { prompt: '海浪拍岸，慢动作特写', width: 1280, height: 720 } },
          useDisclosure: () => ({ open: false, setOpen() {}, toggle() {} }),
        }),
        window.React.createElement('h4', null, 'kamente_works · 列表'),
        window.React.createElement(worksCard.component, {
          phase: 'result', toolName: 'kamente_works', callId: 'c3',
          block: { result: { ok: true, items: [{ id: 'w_c_image', prompt: '雨夜霓虹街头', openUrl: 'http://x' }], total: 2 } },
          useDisclosure: () => ({ open: false, setOpen() {}, toggle() {} }),
        }),
      ),
      overlay ? window.React.createElement(overlay.component, {}) : null,
      ))
    } else if (view === 'pill') {
      // 输入框右侧的模型胶囊：用真的 client.js（含真实样式与 /config 读写）在
      // 一个模拟的 composer 条里渲染。view=pill&w=640 收窄容器，验证 <700px
      // 时压成图标的容器查询；on=0 全关，on=image / on=video 只留一颗。
      const slot = regs.find((r) => r.spec.name === 'conversation.input.right')
      const params2 = new URLSearchParams(location.search)
      const on = params2.get('on') ?? 'both'
      await fetch('/kamente-media/api/config', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          showImagePill: on === 'both' || on === 'image',
          showVideoPill: on === 'both' || on === 'video',
        }),
      })
      const width = Number(params2.get('w') || 880)
      const Composer = () =>
        window.React.createElement(
          'div',
          { style: { padding: '28px', boxSizing: 'border-box', background: '#f6f7f9', minHeight: '100vh', display: 'flex', justifyContent: 'center', alignItems: 'center' } },
          window.React.createElement(
            'div',
            {
              style: {
                width: 'min(' + width + 'px, 100%)',
                containerType: 'inline-size',
                border: '1px solid #e6e8ec',
                borderRadius: '22px',
                background: '#fff',
                boxShadow: '0 1px 2px rgba(16,24,40,.04)',
                padding: '14px 14px 10px',
              },
            },
            window.React.createElement(
              'div',
              { style: { padding: '2px 6px 26px', color: '#9aa1ab', fontSize: '13px', whiteSpace: 'nowrap', overflow: 'hidden' } },
              '发消息或创建任务，/ 调用指令，@ 文件或对话',
            ),
            window.React.createElement(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '8px', minHeight: '32px' } },
              window.React.createElement('span', { style: { width: '28px', height: '28px', border: '1px solid #e6e8ec', borderRadius: '14px', color: '#4b5563', fontSize: '13px', display: 'grid', placeItems: 'center' } }, '+'),
              window.React.createElement('span', { style: { fontSize: '12.5px', color: '#4b5563' } }, '工作区内修改'),
              window.React.createElement('span', { style: { flex: '1 1 auto' } }),
              slot ? window.React.createElement(slot.component, {}) : null,
              window.React.createElement('span', { style: { fontSize: '12.5px', color: '#4b5563' } }, 'glm-5.3-flash'),
              window.React.createElement('span', { style: { width: '28px', height: '28px', borderRadius: '50%', background: '#c7d4f7' } }),
            ),
          ),
        )
      ReactDOM.createRoot(rootEl).render(window.React.createElement(Composer, {}))
    } else if (view === 'settings') {
      // 设置页：渲染真的 plugins.row.config 那一行（真实的 SettingsForm + 真实样式），
      // 用来核对「默认模型」两行里各自的对话显示开关。
      const settings = regs.find((r) => r.spec.name === 'plugins.row.config')
      ReactDOM.createRoot(rootEl).render(
        window.React.createElement(
          'div',
          { style: { padding: '24px', background: '#f6f7f9', minHeight: '100vh', boxSizing: 'border-box' } },
          settings ? window.React.createElement(settings.component, {}) : 'no settings form',
        ),
      )
    } else {
      const media = regs.find((r) => r.spec.name === 'conversation.view')
      // 0.2.22: the enlarged view is registered in the host's frame-wide overlay
      // slot, so the harness has to render that occupant next to the panel — the
      // same relationship as the shell.overlay slot in DSH.
      const overlay = regs.find((r) => r.spec.name === 'shell.overlay')
      ReactDOM.createRoot(rootEl).render(
        window.React.createElement(
          window.React.Fragment,
          null,
          window.React.createElement(media.component, {}),
          overlay ? window.React.createElement(overlay.component, {}) : null,
        ),
      )
    }
    window.__rendered = true
  } catch (error) {
    document.getElementById('root').textContent = 'HARNESS ERROR: ' + (error && error.stack || error)
    window.__rendered = false
  }
</script>
</body></html>`

server()
function server() {
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://harness')
    const pathname = url.pathname
    if (pathname === '/') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' })
      res.end(page)
      return
    }
    if (pathname === '/favicon.ico') {
      res.writeHead(204)
      res.end()
      return
    }
    if (pathname.startsWith('/kamente-media/panel/')) {
      await serveStatic(req, res, { root: path.join(pkgRoot, 'panel'), pathname: pathname.slice('/kamente-media/panel'.length) })
      return
    }
    if (pathname === '/kamente-media/client.js') {
      await serveStatic(req, res, { root: pkgRoot, pathname: '/client.js' })
      return
    }
    if (pathname.startsWith('/vendor/')) {
      await serveStatic(req, res, { root: path.join(here, 'vendor'), pathname: pathname.slice('/vendor'.length) })
      return
    }
    if (pathname === '/kamente-media/api/update/check') {
      const payload = JSON.stringify(updatePayload())
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(payload)), 'cache-control': 'no-store' })
      res.end(payload)
      return
    }
    if (pathname === '/kamente-media/api/update/download') {
      const state = updatePayload()
      const payload = JSON.stringify({
        ok: true,
        version: state.latest,
        file: path.join(stateDir, 'updates', `kamente-dsh-media-dev-${state.latest}.tgz`),
        sha256: state.tarball.sha256,
        size: state.tarball.size,
        installCommand: `plugin_manager install_bundle target=file:${path.join(stateDir, 'updates', `kamente-dsh-media-dev-${state.latest}.tgz`)}`,
      })
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(payload)) })
      res.end(payload)
      return
    }
    if (pathname === '/kamente-media/api/update/install') {
      // The Host answers immediately and applies the bundle in the background;
      // the panel must not wait for `current` to change (that needs a restart).
      const payload = JSON.stringify({ ok: true, started: true, version: updatePayload().latest })
      res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-length': String(Buffer.byteLength(payload)) })
      res.end(payload)
      return
    }
    if (pathname === '/kamente-media/api/health' || pathname.startsWith('/kamente-media/api/')) {
      const apiPath = pathname.slice('/kamente-media/api'.length)
      const target = `${service.origin}${apiPath === '/health' ? '/health' : `/api${apiPath}`}${url.search}`
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const headers = { 'x-kamente-token': service.token }
      if (chunks.length) headers['content-type'] = req.headers['content-type'] ?? 'application/json'
      if (req.headers.range) headers.range = String(req.headers.range)
      const upstream = await fetch(target, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined })
      const buffer = Buffer.from(await upstream.arrayBuffer())
      const contentType = upstream.headers.get('content-type') ?? 'application/json; charset=utf-8'
      const passthrough = {}
      for (const name of ['content-length', 'content-range', 'accept-ranges', 'content-disposition']) {
        const value = upstream.headers.get(name)
        if (value) passthrough[name] = value
      }
      const payload = contentType.includes('json') ? Buffer.from(buffer.toString('utf8').replaceAll('"/api/file?', '"/kamente-media/api/file?'), 'utf8') : buffer
      res.writeHead(upstream.status, { ...passthrough, 'content-type': contentType, 'content-length': String(payload.length) })
      res.end(payload)
      return
    }
    res.writeHead(404, { 'content-type': 'text/plain' })
    res.end('not found')
  })
  srv.listen(port, '127.0.0.1', () => {
    console.log(`client harness ${`http://127.0.0.1:${port}/?view=panel`}`)
    console.log(`service        ${service.origin}`)
  })
  process.on('SIGINT', async () => {
    await service.stop()
    await gateway.close()
    srv.close(() => process.exit(0))
  })
}
