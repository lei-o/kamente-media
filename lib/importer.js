import os from 'node:os'
import path from 'node:path'
import { readdir, readFile, stat } from 'node:fs/promises'

const SHA_RE = /^[a-f0-9]{64}$/i
const DEFAULT_HOURS = 72
const DEFAULT_LIMIT = 120

export function resolveImportRoot() {
  const fromEnv = String(process.env.KAMENTE_IMPORT_DIR ?? '').trim()
  return fromEnv || path.join(os.homedir(), '.dsh', 'attachments', 'v1', 'objects')
}

export const isAttachmentSha = (name) => SHA_RE.test(String(name ?? ''))

export function attachmentPath(root, sha) {
  const value = String(sha ?? '').toLowerCase()
  return SHA_RE.test(value) ? path.join(root, value.slice(0, 2), value) : null
}

function imageSize(buf) {
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let i = 2
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i += 1; continue }
      const marker = buf[i + 1]
      if (marker === 0xff) { i += 1; continue }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue }
      if (marker === 0xd9 || marker === 0xda) return null
      const length = buf.readUInt16BE(i + 2)
      if (length < 2) return null
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) }
      i += 2 + length
    }
    return null
  }
  if (buf.length >= 24 && buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG') return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
  if (buf.length >= 10 && buf.toString('latin1', 0, 3) === 'GIF') return { width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) }
  if (buf.length >= 30 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    const chunk = buf.toString('latin1', 12, 16)
    if (chunk === 'VP8 ') return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff }
    if (chunk === 'VP8L') { const bits = buf.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 } }
    if (chunk === 'VP8X') return { width: buf.readUIntLE(24, 3) + 1, height: buf.readUIntLE(27, 3) + 1 }
  }
  return null
}

/** Identify an image from magic bytes; returns null for anything else. */
export function sniffImage(buf) {
  if (!buf || buf.length < 16) return null
  const type =
    buf[0] === 0x89 && buf.toString('latin1', 1, 4) === 'PNG' ? ['image/png', 'png']
      : buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff ? ['image/jpeg', 'jpg']
        : buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP' ? ['image/webp', 'webp']
          : buf.toString('latin1', 0, 3) === 'GIF' ? ['image/gif', 'gif'] : null
  if (!type) return null
  return { mime: type[0], ext: type[1], ...(imageSize(buf) ?? { width: 0, height: 0 }) }
}

export async function scanAttachments({ root, hours = DEFAULT_HOURS, limit = DEFAULT_LIMIT, now = Date.now() } = {}) {
  const windowHours = Math.min(24 * 30, Math.max(1, Number(hours) || DEFAULT_HOURS))
  const cap = Math.min(200, Math.max(1, Number(limit) || DEFAULT_LIMIT))
  const since = now - windowHours * 3600 * 1000
  const dir = root || resolveImportRoot()
  const items = []
  const shards = await readdir(dir, { withFileTypes: true }).catch(() => null)
  if (!shards) return { root: dir, since: new Date(since).toISOString(), hours: windowHours, items }
  for (const shard of shards) {
    if (!shard.isDirectory()) continue
    const names = await readdir(path.join(dir, shard.name)).catch(() => [])
    for (const name of names) {
      if (!isAttachmentSha(name)) continue
      const file = path.join(dir, shard.name, name)
      const info = await stat(file).catch(() => null)
      if (!info || info.mtimeMs < since || info.size < 64) continue
      const buf = await readFile(file).catch(() => null)
      const sniff = buf && sniffImage(buf)
      if (!sniff) continue
      items.push({
        sha: name.toLowerCase(), at: new Date(info.mtimeMs).toISOString(), bytes: info.size,
        mime: sniff.mime, ext: sniff.ext, width: sniff.width, height: sniff.height,
      })
    }
  }
  items.sort((a, b) => b.at.localeCompare(a.at))
  return { root: dir, since: new Date(since).toISOString(), hours: windowHours, items: items.slice(0, cap) }
}

export async function readAttachment(root, sha) {
  const file = attachmentPath(root, sha)
  if (!file) return null
  const [buf, info] = await Promise.all([readFile(file), stat(file)]).catch(() => [null, null])
  return buf && info ? { file, buf, mtime: info.mtime } : null
}
