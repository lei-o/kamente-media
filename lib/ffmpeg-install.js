import path from 'node:path'
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { chmod, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { inflateRawSync } from 'node:zlib'
import { detectFfmpeg } from './film.js'
import { ensureDir, fileExists } from './util.js'

const WINDOWS_BUILD = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
const MAC_BUILD_TAG = 'b6.1.1'
const macBuildUrl = (arch) => `https://github.com/eugeneware/ffmpeg-static/releases/download/${MAC_BUILD_TAG}/ffmpeg-darwin-${arch === 'arm64' ? 'arm64' : 'x64'}`
const BREW_CANDIDATES = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const BREW_TIMEOUT_MS = 20 * 60 * 1000
const MIN_PLAUSIBLE_BYTES = 5 * 1024 * 1024
const SIGNATURE_EOCD = 0x06054b50
const SIGNATURE_CENTRAL = 0x02014b50
const DOWNLOAD_HOSTS = new Set([
  'www.gyan.dev', 'gyan.dev', 'github.com', 'objects.githubusercontent.com', 'github-releases.githubusercontent.com', 'evermeet.cx',
])

/** Binary downloads must be https and on an explicit allowlist (redirects included). */
export function assertDownloadURL(value) {
  const raw = String(value ?? '')
  let url
  try { url = new URL(raw) } catch { throw new Error(`下载地址不合法：${raw}`) }
  if (url.protocol !== 'https:') throw new Error(`下载地址必须走 https：${url.href}`)
  if (!DOWNLOAD_HOSTS.has(url.hostname.toLowerCase())) throw new Error(`下载地址不在允许的站点里：${url.href}`)
  return url.href
}

async function sizeOf(file) {
  try { return (await stat(file)).size } catch { return 0 }
}

function readZipIndex(buffer) {
  let eocd = -1
  for (let i = buffer.length - 22; i >= Math.max(0, buffer.length - 66000); i -= 1)
    if (buffer.readUInt32LE(i) === SIGNATURE_EOCD) { eocd = i; break }
  if (eocd < 0) return null
  const count = buffer.readUInt16LE(eocd + 10); let cursor = buffer.readUInt32LE(eocd + 16); const entries = []
  try {
    for (let i = 0; i < count; i += 1) {
      if (buffer.readUInt32LE(cursor) !== SIGNATURE_CENTRAL) return null
      const nameLength = buffer.readUInt16LE(cursor + 28)
      entries.push({ name: buffer.toString('utf8', cursor + 46, cursor + 46 + nameLength), method: buffer.readUInt16LE(cursor + 10), compressedSize: buffer.readUInt32LE(cursor + 20), localOffset: buffer.readUInt32LE(cursor + 42) })
      cursor += 46 + nameLength + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32)
    }
  } catch { return null }
  return entries
}

async function extractZip(buffer, entries, target) {
  const root = path.resolve(target)
  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, '/')
    if (!name || name.endsWith('/')) continue
    const destination = path.resolve(root, name)
    if (destination !== root && !destination.startsWith(root + path.sep)) throw new Error('压缩包里出现了越界路径')
    const local = entry.localOffset
    if (buffer.readUInt32LE(local) !== 0x04034b50) throw new Error(`压缩包条目损坏：${name}`)
    const start = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28)
    const raw = buffer.subarray(start, start + entry.compressedSize)
    const data = entry.method === 0 ? raw : entry.method === 8 ? inflateRawSync(raw) : null
    if (!data) throw new Error(`不支持的压缩方式 ${entry.method}`)
    await ensureDir(path.dirname(destination))
    await writeFile(destination, data)
  }
}

async function findExe(dir, depth = 0) {
  if (depth > 4) return ''
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) if (entry.isFile() && entry.name.toLowerCase() === 'ffmpeg.exe') return path.join(dir, entry.name)
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const found = await findExe(path.join(dir, entry.name), depth + 1)
    if (found) return found
  }
  return ''
}

async function download(url, file, onProgress) {
  const target = assertDownloadURL(url)
  let response
  try { response = await fetch(target, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) }) }
  catch (error) { throw new Error(`下载失败：${String(error?.message ?? error)}`) }
  if (response.url) assertDownloadURL(response.url)
  if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`)
  const total = Number(response.headers.get('content-length') ?? 0); let received = 0
  const body = Readable.fromWeb(response.body)
  body.on('data', (chunk) => { received += chunk.length; onProgress({ phase: 'downloading', received, total, message: null }) })
  await pipeline(body, createWriteStream(file))
  return (await sizeOf(file)) || received
}

export async function installWindowsFfmpeg({ stateDir, onProgress = () => {}, upgrade = false }) {
  const target = path.join(stateDir, 'tools', 'ffmpeg'); await ensureDir(target); const zip = path.join(target, 'ffmpeg.zip')
  let buffer = null, bytes = 0
  if (!upgrade) {
    bytes = await sizeOf(zip)
    if (bytes >= MIN_PLAUSIBLE_BYTES) {
      buffer = await readFile(zip)
      if (!readZipIndex(buffer)) { buffer = null; bytes = 0 }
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
  if (upgrade) await clearBuildDirs(target)
  await extractZip(buffer, entries, target)
  buffer = null
  const exe = await findExe(target)
  if (!exe) throw new Error('解压完成但没找到 ffmpeg.exe')
  await rm(zip, { force: true }); return { path: exe, bytes, via: 'zip' }
}

async function clearBuildDirs(target) {
  for (const entry of await readdir(target, { withFileTypes: true }).catch(() => [])) {
    if (entry.isDirectory()) await rm(path.join(target, entry.name), { recursive: true, force: true })
  }
}

async function findBrew() {
  const candidates = [...BREW_CANDIDATES]
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) if (dir) candidates.push(path.join(dir, 'brew'))
  for (const candidate of candidates) if (await fileExists(candidate)) return candidate
  return ''
}

function brewPrefix(brew) {
  return new Promise((resolve) => {
    let stdout = '', child
    try { child = spawn(brew, ['--prefix'], { windowsHide: true, env: process.env }) } catch { resolve(''); return }
    const done = (value) => { clearTimeout(timer); resolve(value) }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* ignore */ }
      resolve('')
    }, 5000)
    child.stdout?.on('data', (chunk) => { stdout += String(chunk); if (stdout.length > 4096) stdout = stdout.slice(-4096) })
    child.on('error', () => done(''))
    child.on('close', () => done(stdout.trim().split('\n').pop() ?? ''))
  })
}

function runBrewInstall(brew, onProgress = () => {}, subcommand = 'install') {
  return new Promise((resolve, reject) => {
    let stderr = '', settled = false
    const child = spawn(brew, [subcommand, 'ffmpeg'], {
      windowsHide: true, env: {
        ...process.env, ...(subcommand === 'upgrade' ? {} : { HOMEBREW_NO_AUTO_UPDATE: '1' }), HOMEBREW_NO_INSTALL_CLEANUP: '1', HOMEBREW_NO_ENV_HINTS: '1', NONINTERACTIVE: '1',
      },
    })
    const finish = (error) => {
      if (settled) return
      settled = true; clearTimeout(timer)
      if (error) reject(error); else resolve()
    }
    const timer = setTimeout(() => {
      if (settled) return
      try { child.kill() } catch { /* ignore */ }
      finish(new Error(`brew ${subcommand} 超时（20 分钟）`))
    }, BREW_TIMEOUT_MS)
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
      if (stderr.length > 8000) stderr = stderr.slice(-8000)
      const line = stderr.split('\n').filter(Boolean).pop()
      if (line) onProgress({ phase: 'installing', received: 0, total: 0, message: line.trim().slice(0, 120) })
    })
    child.on('error', (error) => finish(new Error(`brew 启动失败：${String(error?.message ?? error)}`)))
    child.on('close', (code) => {
      if (code === 0) return finish()
      const tail = stderr.split('\n').filter(Boolean).slice(-3).join(' ')
      finish(new Error(`brew 退出码 ${code}${tail ? `：${tail}` : ''}`))
    })
  })
}

async function installMacStatic({ stateDir, onProgress, arch }) {
  const target = path.join(stateDir, 'tools', 'ffmpeg'); await ensureDir(target)
  const file = path.join(target, `ffmpeg-darwin-${arch === 'arm64' ? 'arm64' : 'x64'}`)
  onProgress({ phase: 'downloading', received: 0, total: 0, message: null })
  const bytes = await download(macBuildUrl(arch), file, onProgress)
  if (bytes < MIN_PLAUSIBLE_BYTES) throw new Error(`下载的文件太小（${bytes} 字节），可能被网络拦截`)
  await chmod(file, 0o755)
  if (!(await detectFfmpeg(file)).found) throw new Error('下载完成但执行不起来（架构可能不对），请改用 Homebrew 装')
  return { path: file, bytes, via: 'static' }
}

async function installMac({ stateDir, onProgress, arch, upgrade = false }) {
  const reasons = [], brew = await findBrew()
  if (brew) {
    for (const subcommand of upgrade ? ['upgrade', 'install'] : ['install']) {
      try {
        onProgress({ phase: 'installing', received: 0, total: 0, message: `brew ${subcommand} ffmpeg` })
        await runBrewInstall(brew, onProgress, subcommand)
        const prefix = await brewPrefix(brew)
        const installed = prefix ? path.join(prefix, 'bin', 'ffmpeg') : ''
        if (installed && (await fileExists(installed))) return { path: installed, bytes: 0, via: 'brew' }
        const detected = await detectFfmpeg('')
        if (detected.found) return { path: detected.path, bytes: 0, via: 'brew' }
        reasons.push('Homebrew 装完了，但没找到 ffmpeg')
      } catch (error) { reasons.push(`Homebrew ${subcommand}：${String(error?.message ?? error)}`) }
    }
  } else if (upgrade) {
    reasons.push('更新要用 Homebrew（brew upgrade ffmpeg），这台机器上没有 Homebrew')
  }
  if (upgrade) throw new Error(reasons.join('；') || '更新失败：没有可用的更新路径')
  try { return await installMacStatic({ stateDir, onProgress, arch }) } catch (error) {
    reasons.push(`静态构建：${String(error?.message ?? error)}`)
    throw new Error(reasons.join('；'))
  }
}

export async function installFfmpeg({ stateDir, onProgress = () => {}, platform = process.platform, arch = process.arch, upgrade = false }) {
  if (platform === 'win32') return installWindowsFfmpeg({ stateDir, onProgress, upgrade })
  if (platform === 'darwin') return installMac({ stateDir, onProgress, arch, upgrade })
  throw new Error('一键安装支持 Windows 与 macOS；这个平台请用系统包管理器装 ffmpeg（apt / dnf / pacman），再把路径填进设置')
}
