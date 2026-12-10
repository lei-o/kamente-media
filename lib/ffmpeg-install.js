/**
 * One-click ffmpeg for Windows: download a static build, unpack it under
 * `<stateDir>/tools/ffmpeg/`, and hand back the `ffmpeg.exe` path so the caller
 * can write it into the config.
 *
 * 设置页那一行的「安装」按钮就靠这个模块。它只做 Windows：另外两个平台的静态包
 * 分发方式和路径都不一样，硬凑一个「大概能跑」的安装脚本，比让用户用包管理器装
 * 更危险（装到一半失败会留下一个半残的 tools/ 目录）。
 *
 * **解压不用 `tar.exe`。** Windows 10 1803 起自带 bsdtar，但它是外部进程：要先
 * 找到它（老系统上没有）、再等它返回，出问题时只剩一句退出码。这里自己读 zip 的
 * 中央目录、用 `zlib.inflateRawSync` 逐条展开——静态包的压缩方式只有 stored 和
 * deflate 两种，几十行就够，而且没有外部依赖、不需要控制台窗口。
 *
 * The whole download happens in the background: `onProgress` is called with
 * `{ phase, received, total, message }` so `GET /api/ffmpeg` can report it and the
 * button can show 安装中 42% instead of freezing for a minute.
 */
import path from 'node:path'
import { createWriteStream } from 'node:fs'
import { readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { inflateRawSync } from 'node:zlib'
import { ensureDir } from './util.js'

/** gyan.dev "essentials" — the smallest build that still has libx264 + aac. */
const WINDOWS_BUILD = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const MIN_PLAUSIBLE_BYTES = 5 * 1024 * 1024

const SIGNATURE_EOCD = 0x06054b50
const SIGNATURE_CENTRAL = 0x02014b50

async function sizeOf(file) {
  try {
    return (await stat(file)).size
  } catch {
    return 0
  }
}

/**
 * Every file in the zip, from the central directory.
 *
 * Returns null when the archive is not readable — a truncated download from a
 * previous attempt looks exactly like that, and the caller re-downloads instead
 * of dying on a half-written file.
 */
function readZipIndex(buffer) {
  let eocd = -1
  for (let index = buffer.length - 22; index >= Math.max(0, buffer.length - 66000); index -= 1) {
    if (buffer.readUInt32LE(index) === SIGNATURE_EOCD) {
      eocd = index
      break
    }
  }
  if (eocd < 0) return null
  const count = buffer.readUInt16LE(eocd + 10)
  let cursor = buffer.readUInt32LE(eocd + 16)
  const entries = []
  try {
    for (let index = 0; index < count; index += 1) {
      if (buffer.readUInt32LE(cursor) !== SIGNATURE_CENTRAL) return null
      const method = buffer.readUInt16LE(cursor + 10)
      const compressedSize = buffer.readUInt32LE(cursor + 20)
      const nameLength = buffer.readUInt16LE(cursor + 28)
      const extraLength = buffer.readUInt16LE(cursor + 30)
      const commentLength = buffer.readUInt16LE(cursor + 32)
      const localOffset = buffer.readUInt32LE(cursor + 42)
      const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength)
      entries.push({ name, method, compressedSize, localOffset })
      cursor += 46 + nameLength + extraLength + commentLength
    }
  } catch {
    return null
  }
  return entries
}

async function extractZip(buffer, entries, target) {
  const root = path.resolve(target)
  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, '/')
    if (!name || name.endsWith('/')) continue
    const destination = path.resolve(root, name)
    // A zip entry may name `../../something`; never write outside the target.
    if (destination !== root && !destination.startsWith(root + path.sep)) {
      throw new Error('压缩包里出现了越界路径')
    }
    // The data offset lives in the local header, whose name/extra lengths are
    // allowed to differ from the central directory's.
    const local = entry.localOffset
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`压缩包条目损坏：${name}`)
    const nameLength = buffer.readUInt16LE(local + 26)
    const extraLength = buffer.readUInt16LE(local + 28)
    const start = local + 30 + nameLength + extraLength
    const raw = buffer.subarray(start, start + entry.compressedSize)
    let data
    if (entry.method === 0) data = raw
    else if (entry.method === 8) data = inflateRawSync(raw)
    else throw new Error(`不支持的压缩方式 ${entry.method}`)
    await ensureDir(path.dirname(destination))
    await writeFile(destination, data)
  }
}

/** Depth-limited search for `ffmpeg.exe` under the extracted tree. */
async function findExe(dir, depth = 0) {
  if (depth > 4) return ''
  let entries = []
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return ''
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isFile() && entry.name.toLowerCase() === 'ffmpeg.exe') return full
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = await findExe(path.join(dir, entry.name), depth + 1)
    if (found) return found
  }
  return ''
}

async function download(url, file, onProgress) {
  let response
  try {
    response = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
  } catch (error) {
    throw new Error(`下载失败：${String(error?.message ?? error)}`)
  }
  if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`)
  const total = Number(response.headers.get('content-length') ?? 0)
  let received = 0
  const body = Readable.fromWeb(response.body)
  body.on('data', (chunk) => {
    received += chunk.length
    onProgress({ phase: 'downloading', received, total, message: null })
  })
  await pipeline(body, createWriteStream(file))
  return (await sizeOf(file)) || received
}

/**
 * @param {object} options
 * @param {string} options.stateDir                    where `<stateDir>/tools/ffmpeg` goes
 * @param {(progress: object) => void} [options.onProgress]
 * @returns {Promise<{ path: string, bytes: number }>}
 */
export async function installFfmpeg({ stateDir, onProgress = () => {} }) {
  if (process.platform !== 'win32') {
    throw new Error('一键安装目前只支持 Windows；其它平台请用包管理器装 ffmpeg，再把路径填到这一行')
  }
  const target = path.join(stateDir, 'tools', 'ffmpeg')
  await ensureDir(target)
  const zip = path.join(target, 'ffmpeg.zip')

  // 上一次下到一半就失败的包不删：它要么是完整的（直接拿来解压），要么解不开
  // （下面 readZipIndex 返回 null，重下一次）。这样「重试」不会又把 120MB 走一遍。
  let buffer = null
  let bytes = await sizeOf(zip)
  if (bytes >= MIN_PLAUSIBLE_BYTES) {
    buffer = await readFile(zip)
    if (!readZipIndex(buffer)) {
      buffer = null
      bytes = 0
    }
  }
  if (!buffer) {
    await rm(zip, { force: true })
    onProgress({ phase: 'downloading', received: 0, total: 0, message: null })
    bytes = await download(WINDOWS_BUILD, zip, onProgress)
    if (bytes < MIN_PLAUSIBLE_BYTES) throw new Error(`下载的文件太小（${bytes} 字节），可能被网络拦截`)
    buffer = await readFile(zip)
  }

  onProgress({ phase: 'extracting', received: bytes, total: bytes, message: null })
  const entries = readZipIndex(buffer)
  if (!entries) throw new Error('压缩包不完整，请再试一次')
  await extractZip(buffer, entries, target)
  buffer = null

  const exe = await findExe(target)
  if (!exe) throw new Error('解压完成但没找到 ffmpeg.exe')
  // 装好了就把安装包删掉：120MB 不应该长期留在配置目录里。
  await rm(zip, { force: true })
  return { path: exe, bytes }
}
