import { mkdir, readFile, rename, stat, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export function nowIso() {
  return new Date().toISOString()
}

export function dayStamp(date = new Date()) {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}${m}${d}`
}

export function timeStamp(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  const ss = String(date.getSeconds()).padStart(2, '0')
  return `${hh}${mm}${ss}`
}

/** `w_20261202_140204_ab12` */
export function newId(prefix, date = new Date()) {
  return `${prefix}_${dayStamp(date)}_${timeStamp(date)}_${randomBytes(2).toString('hex')}`
}

export function shortToken() {
  return randomBytes(18).toString('base64url')
}

export const MIME = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.m4a': 'audio/mp4',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.srt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ico': 'image/x-icon',
}

export function mimeOf(name) {
  return MIME[path.extname(String(name)).toLowerCase()] ?? 'application/octet-stream'
}

export async function ensureDir(dir) {
  await mkdir(dir, { recursive: true })
  return dir
}

export async function readJsonFile(file, fallback) {
  try {
    const raw = await readFile(file, 'utf8')
    return raw.trim() ? JSON.parse(raw) : fallback
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    if (error instanceof SyntaxError) {
      // A half-written index must not take the service down; keep the broken
      // copy aside so the user can inspect it, then start from the fallback.
      try {
        await rename(file, `${file}.broken-${Date.now()}`)
      } catch {
        /* ignore */
      }
      return fallback
    }
    throw error
  }
}

/**
 * Write a JSON file by rename, so a crash never leaves half a document behind.
 *
 * `mode` is for the files that carry a secret: `instance.json` holds the write
 * token, and the default 0644 lets every other account on the machine read it.
 */
export async function writeJsonAtomic(file, value, { mode } = {}) {
  await ensureDir(path.dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, mode === undefined ? 'utf8' : { encoding: 'utf8', mode })
  await rename(tmp, file)
}

export async function fileExists(file) {
  try {
    const info = await stat(file)
    return info.isFile()
  } catch {
    return false
  }
}

export async function removeFile(file) {
  try {
    await rm(file, { force: true })
    return true
  } catch {
    return false
  }
}

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value))
}

/** Serialize async work so two writers never interleave on one file. */
export function createLock() {
  let tail = Promise.resolve()
  return function withLock(task) {
    const run = tail.then(task, task)
    tail = run.catch(() => {})
    return run
  }
}

export function humanBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

/** `state dir` — one place for config, the instance state file and the key file. */
export function defaultStateDir() {
  if (process.env.KAMENTE_HOME) return path.resolve(process.env.KAMENTE_HOME)
  const home = process.env.USERPROFILE || process.env.HOME || process.cwd()
  return path.join(home, '.kamente')
}

export function exists(file) {
  return existsSync(file)
}
