import { mkdir, readFile, rename, stat, writeFile, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'

export const nowIso = () => new Date().toISOString()
const pad2 = (value) => String(value).padStart(2, '0')

export const dayStamp = (date = new Date()) => `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}`
export const timeStamp = (date = new Date()) => `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
export const newId = (prefix, date = new Date()) =>
  `${prefix}_${dayStamp(date)}_${timeStamp(date)}_${randomBytes(2).toString('hex')}`
export const shortToken = () => randomBytes(18).toString('base64url')

const MIME_TYPES = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp',
  mp4: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', m4a: 'audio/mp4', mp3: 'audio/mpeg', wav: 'audio/wav',
  srt: 'text/plain; charset=utf-8', json: 'application/json; charset=utf-8', svg: 'image/svg+xml',
  html: 'text/html; charset=utf-8', css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8', ico: 'image/x-icon',
}
export const MIME = Object.fromEntries(Object.entries(MIME_TYPES).map(([ext, type]) => [`.${ext}`, type]))
export const mimeOf = (name) => MIME[path.extname(String(name)).toLowerCase()] ?? 'application/octet-stream'

export async function ensureDir(dir) { await mkdir(dir, { recursive: true }); return dir }

export async function readJsonFile(file, fallback) {
  try {
    const raw = await readFile(file, 'utf8')
    return raw.trim() ? JSON.parse(raw) : fallback
  } catch (error) {
    if (error?.code === 'ENOENT') return fallback
    if (error instanceof SyntaxError) { await rename(file, `${file}.broken-${Date.now()}`).catch(() => {}); return fallback }
    throw error
  }
}

export async function writeJsonAtomic(file, value, { mode } = {}) {
  await ensureDir(path.dirname(file))
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, mode === undefined ? 'utf8' : { encoding: 'utf8', mode })
  await rename(tmp, file)
}

export async function fileExists(file) { return stat(file).then((info) => info.isFile(), () => false) }
export async function removeFile(file) { return rm(file, { force: true }).then(() => true, () => false) }
export const clamp = (value, min, max) => Math.min(max, Math.max(min, value))

/** Serialize async work so two writers never interleave on one file. */
export function createLock() {
  let tail = Promise.resolve()
  return (task) => { const run = tail.then(task, task); tail = run.catch(() => {}); return run }
}

export function humanBytes(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
}

export function defaultStateDir() {
  if (process.env.KAMENTE_HOME) return path.resolve(process.env.KAMENTE_HOME)
  return path.join(process.env.USERPROFILE || process.env.HOME || process.cwd(), '.kamente')
}
export const exists = (file) => existsSync(file)
