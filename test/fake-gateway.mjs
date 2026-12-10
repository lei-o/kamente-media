/**
 * A gateway stand-in for offline tests: speaks just enough of the Ark surface
 * (POST /images/generations, POST|GET /contents/generations/tasks) to let the
 * service, the queue and the film module be exercised without a real relay.
 */
import http from 'node:http'
import { randomBytes } from 'node:crypto'

export const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

/** @returns {Promise<{server:import('node:http').Server, port:number, calls:object[], close:()=>Promise<void>}>} */
export function startFakeGateway({ imageDelayMs = 0, videoMs = 600, failImage = false, imageBuffer = null } = {}) {
  const calls = []
  const tasks = new Map()
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake')
    let body = ''
    for await (const chunk of req) body += chunk
    let json = null
    try {
      json = body ? JSON.parse(body) : null
    } catch {
      json = null
    }
    calls.push({ method: req.method, path: url.pathname, body: json, ...(json === null && body ? { raw: body.slice(0, 4000) } : {}) })

    const send = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }

    if (url.pathname === '/models') {
      return send(200, { data: [{ id: 'doubao-seedream-5.5' }, { id: 'doubao-seedance-2.5' }] })
    }

    if (url.pathname === '/images/generations' && req.method === 'POST') {
      if (failImage) return send(500, { error: { message: '图片生成失败（测试）' } })
      if (imageDelayMs) await new Promise((resolve) => setTimeout(resolve, imageDelayMs))
      const n = json?.n ?? 1
      return send(200, {
        data: Array.from({ length: n }, () => ({ url: `http://127.0.0.1:${server.address().port}/files/img.png` })),
      })
    }

    if (url.pathname === '/images/edits' && req.method === 'POST') {
      // OpenAI's edits endpoint is multipart: answer base64 like gpt-image-1.
      if (failImage) return send(500, { error: { message: '图片编辑失败（测试）' } })
      const n = Number((/name="n"\r\n\r\n(\d+)/.exec(body) ?? [])[1]) || 1
      return send(200, { data: Array.from({ length: n }, () => ({ b64_json: PNG_1X1.toString('base64') })) })
    }

    if (url.pathname === '/contents/generations/tasks' && req.method === 'POST') {
      const id = `task_${randomBytes(4).toString('hex')}`
      tasks.set(id, { createdAt: Date.now(), prompt: json?.content?.[0]?.text ?? '', body: json })
      return send(200, { id, status: 'queued' })
    }

    if (url.pathname.startsWith('/contents/generations/tasks/') && req.method === 'GET') {
      const id = url.pathname.split('/')[4]
      const task = tasks.get(id)
      if (!task) return send(404, { error: { message: 'no such task' } })
      const done = Date.now() - task.createdAt >= videoMs
      return send(200, {
        id,
        status: done ? 'succeeded' : 'running',
        content: done ? { video_url: `http://127.0.0.1:${server.address().port}/files/clip.mp4`, duration: 5 } : undefined,
      })
    }

    if (url.pathname.startsWith('/contents/generations/tasks/') && (req.method === 'POST' || req.method === 'DELETE')) {
      const id = url.pathname.split('/')[4]
      return send(200, { id, status: 'cancelled' })
    }

    if (url.pathname === '/files/img.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(imageBuffer ?? PNG_1X1)
    }

    if (url.pathname === '/files/clip.mp4') {
      res.writeHead(200, { 'content-type': 'video/mp4' })
      return res.end(Buffer.from('fake-mp4-bytes'))
    }

    return send(404, { error: { message: 'not found' } })
  })
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({
        server,
        calls,
        port: server.address().port,
        close: () => new Promise((done) => server.close(() => done())),
      })
    })
  })
}
