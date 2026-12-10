/**
 * 「从对话导入」— pull images the chat generated outside this plugin into the
 * works index.
 *
 * DSH keeps every conversation image in a content-addressed store
 * (`~/.dsh/attachments/v1/objects/<aa>/<sha256>`); the built-in `generate_image`
 * tool never writes `works.json`, so those files are invisible in 作品. This
 * module reads that store (never moves or deletes from it), sniffs real image
 * bytes instead of trusting extensions — the store has no extensions at all —
 * and reports size/type so the panel can show what would be imported.
 *
 * Nothing here knows about HTTP; `lib/server.js` owns the routes.
 */
import os from 'node:os'
import path from 'node:path'
import { readdir, readFile, stat } from 'node:fs/promises'

const SHA_RE = /^[a-f0-9]{64}$/i
const DEFAULT_HOURS = 72
const DEFAULT_LIMIT = 120

/** Where DSH keeps its attachment objects; override with KAMENTE_IMPORT_DIR. */
export function resolveImportRoot() {
  const fromEnv = String(process.env.KAMENTE_IMPORT_DIR ?? '').trim()
  return fromEnv || path.join(os.homedir(), '.dsh', 'attachments', 'v1', 'objects')
}

export function isAttachmentSha(name) {
  return SHA_RE.test(String(name ?? ''))
}

/** Absolute path of one stored object — refuses anything that is not a sha. */
export function attachmentPath(root, sha) {
  const value = String(sha ?? '').toLowerCase()
  if (!SHA_RE.test(value)) return null
  return path.join(root, value.slice(0, 2), value)
}

function pngSize(buf) {
  if (buf.length < 24) return null
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

function gifSize(buf) {
  if (buf.length < 10) return null
  return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
}

function jpegSize(buf) {
  let i = 2
  while (i + 9 < buf.length) {
    if (buf[i] !== 0xff) {
      i += 1
      continue
    }
    const marker = buf[i + 1]
    if (marker === 0xff) {
      i += 1
      continue
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      i += 2
      continue
    }
    if (marker === 0xd9 || marker === 0xda) return null
    const length = buf.readUInt16BE(i + 2)
    if (length < 2) return null
    // SOF0…SOF15 minus the three that are not frame headers (DHT/JPG/DAC).
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
    }
    i += 2 + length
  }
  return null
}

function webpSize(buf) {
  if (buf.length < 30) return null
  const chunk = buf.toString('latin1', 12, 16)
  if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
  if (chunk === 'VP8L') {
    const bits = buf.readUInt32LE(21)
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }
  }
  if (chunk === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 }
  return null
}

/**
 * Identify an image from its magic bytes. Returns `null` for anything else —
 * screenshots are images too, but a PDF or a text attachment must not slip in.
 */
export function sniffImage(buf) {
  if (!buf || buf.length < 16) return null
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg', ...(jpegSize(buf) ?? { width: 0, height: 0 }) }
  }
  if (buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') {
    return { mime: 'image/png', ext: 'png', ...(pngSize(buf) ?? { width: 0, height: 0 }) }
  }
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    return { mime: 'image/webp', ext: 'webp', ...(webpSize(buf) ?? { width: 0, height: 0 }) }
  }
  if (buf.toString('latin1', 0, 3) === 'GIF') {
    return { mime: 'image/gif', ext: 'gif', ...(gifSize(buf) ?? { width: 0, height: 0 }) }
  }
  return null
}

/**
 * Images written to the DSH attachment store within `hours`, newest first.
 * A missing root is not an error: the plugin never assumes image-gen is used.
 */
export async function scanAttachments({ root, hours = DEFAULT_HOURS, limit = DEFAULT_LIMIT, now = Date.now() } = {}) {
  const windowHours = Math.min(24 * 30, Math.max(1, Number(hours) || DEFAULT_HOURS))
  const cap = Math.min(200, Math.max(1, Number(limit) || DEFAULT_LIMIT))
  const since = now - windowHours * 3600 * 1000
  const dir = root || resolveImportRoot()
  const items = []

  let shards = []
  try {
    shards = await readdir(dir, { withFileTypes: true })
  } catch {
    return { root: dir, since: new Date(since).toISOString(), hours: windowHours, items }
  }

  for (const shard of shards) {
    if (!shard.isDirectory()) continue
    let names = []
    try {
      names = await readdir(path.join(dir, shard.name))
    } catch {
      continue
    }
    for (const name of names) {
      if (!isAttachmentSha(name)) continue
      const file = path.join(dir, shard.name, name)
      let info
      try {
        info = await stat(file)
      } catch {
        continue
      }
      if (info.mtimeMs < since || info.size < 64) continue
      let buf
      try {
        buf = await readFile(file)
      } catch {
        continue
      }
      const sniff = sniffImage(buf)
      if (!sniff) continue
      items.push({
        sha: name.toLowerCase(),
        at: new Date(info.mtimeMs).toISOString(),
        bytes: info.size,
        mime: sniff.mime,
        ext: sniff.ext,
        width: sniff.width,
        height: sniff.height,
      })
    }
  }

  items.sort((a, b) => b.at.localeCompare(a.at))
  return { root: dir, since: new Date(since).toISOString(), hours: windowHours, items: items.slice(0, cap) }
}

/** Read one stored object, or `null` when it is gone/unreadable. */
export async function readAttachment(root, sha) {
  const file = attachmentPath(root, sha)
  if (!file) return null
  try {
    const [buf, info] = await Promise.all([readFile(file), stat(file)])
    return { file, buf, mtime: info.mtime }
  } catch {
    return null
  }
}
