/**
 * Tiny static-file responder for the browser harnesses only.
 *
 * The product no longer ships a web UI (the React panel is bundled into
 * `client.js`), so serving files is a test concern: both harnesses need to hand
 * the browser the panel sources, `client.js`, and the vendored React.
 *
 * Security boundary: `root` must be a directory this plugin owns; the resolved
 * target is checked against it before anything is read.
 */
import path from 'node:path'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { mimeOf } from '../lib/util.js'

export async function serveStatic(req, res, { root, pathname }) {
  const clean = decodeURIComponent(String(pathname)).replace(/^\/+/, '')
  const base = path.resolve(root)
  const target = path.resolve(base, clean || 'index.html')
  if (target !== base && !target.startsWith(base + path.sep)) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('forbidden')
    return
  }
  let info = null
  try {
    info = await stat(target)
  } catch {
    info = null
  }
  if (!info?.isFile()) {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('not found')
    return
  }
  res.writeHead(200, {
    'content-type': mimeOf(target),
    'content-length': info.size,
    'cache-control': 'no-store',
  })
  createReadStream(target).pipe(res)
}
