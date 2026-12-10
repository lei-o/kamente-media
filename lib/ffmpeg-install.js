/**
 * One-click ffmpeg, per platform.
 *
 * - **Windows**：下载 gyan.dev 的 essentials 静态包，解到 `<stateDir>/tools/ffmpeg/`，
 *   把 `ffmpeg.exe` 的路径交回调用方写进配置。
 * - **macOS**：优先 `brew install ffmpeg`（架构、依赖、后面升级都归 Homebrew 管）；
 *   机器上没有 Homebrew 时退回 ffmpeg-static 的**单文件** darwin 二进制（arm64/x64
 *   按进程架构挑），chmod 755 后落在同一个 `tools/ffmpeg/` 下。两条都失败才报错，
 *   错误里带上两条路各自的原因。
 * - **其它平台**：明确拒绝。Linux 的包管理器一发行版一个样，写一个「大概能跑」的
 *   脚本比让用户自己 `apt install` 更危险。
 *
 * 设置页那一行的「安装」按钮就靠这个模块。macOS 分支**不 sudo、不装 xz**：Homebrew
 * 自己落在 `/opt/homebrew` 或 `/usr/local`（用户可写）；静态构建是单文件，Node 的
 * `fetch` + `writeFile` 就够，不需要 `tar`/`unzip` 外部进程——和 Windows 分支当初
 * 不用 `tar.exe` 是同一个理由（失败时只剩一句退出码）。
 *
 * The whole download happens in the background: `onProgress` is called with
 * `{ phase, received, total, message }` so `GET /api/ffmpeg` can report it and the
 * button can show 安装中 42% instead of freezing for a minute. `phase` is
 * `downloading` / `extracting` / `installing`（brew 那条路）/ `done` / `error`.
 */
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createWriteStream } from 'node:fs'
import { chmod, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { inflateRawSync } from 'node:zlib'
import { detectFfmpeg } from './film.js'
import { ensureDir, fileExists } from './util.js'

/** gyan.dev "essentials" — the smallest build that still has libx264 + aac. */
const WINDOWS_BUILD = 'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'
/**
 * ffmpeg-static 的发布产物：每个平台一个可直接执行的单文件（没有 zip/xz，也没有
 * 动态库依赖）。`b6.1.1` 是 6.1.1 那一版，文件和 tag 都是固定的，不会悄悄变成
 * 别的东西。
 */
const MAC_BUILD_TAG = 'b6.1.1'
const macBuildUrl = (arch) =>
  `https://github.com/eugeneware/ffmpeg-static/releases/download/${MAC_BUILD_TAG}/ffmpeg-darwin-${arch === 'arm64' ? 'arm64' : 'x64'}`
/** Homebrew 就在这两个前缀里；GUI 启动的进程 PATH 常常没有 /opt/homebrew/bin。 */
const BREW_CANDIDATES = ['/opt/homebrew/bin/brew', '/usr/local/bin/brew']
const DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000
const BREW_TIMEOUT_MS = 20 * 60 * 1000
const MIN_PLAUSIBLE_BYTES = 5 * 1024 * 1024

const SIGNATURE_EOCD = 0x06054b50
const SIGNATURE_CENTRAL = 0x02014b50

/**
 * 能下二进制的地方只有这几个：gyan.dev 的构建包、GitHub 的发布产物（macOS 的
 * 静态构建，以及它跳转到的 objects.githubusercontent.com）。
 *
 * 白名单管的是「装到用户机器上并被执行」的那个文件，所以除了协议还要认站点：
 * 一个 https 的陌生域名仍然是陌生人。
 */
const DOWNLOAD_HOSTS = new Set([
  'www.gyan.dev',
  'gyan.dev',
  'github.com',
  'objects.githubusercontent.com',
  'github-releases.githubusercontent.com',
  'evermeet.cx',
])

/**
 * 下载地址必须是 https，且主机名在白名单里。
 *
 * 校验点在 `download()` 里而不是只在常量旁边：`fetch` 自己跟跳转，落点可以是
 * 任何地方，所以响应回来还要拿 `response.url` 再过一遍这道关。
 */
export function assertDownloadURL(value) {
  const raw = String(value ?? '')
  let url
  try {
    url = new URL(raw)
  } catch {
    throw new Error(`下载地址不合法：${raw}`)
  }
  if (url.protocol !== 'https:') throw new Error(`下载地址必须走 https：${url.href}`)
  if (!DOWNLOAD_HOSTS.has(url.hostname.toLowerCase())) throw new Error(`下载地址不在允许的站点里：${url.href}`)
  return url.href
}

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
  const target = assertDownloadURL(url)
  let response
  try {
    response = await fetch(target, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
  } catch (error) {
    throw new Error(`下载失败：${String(error?.message ?? error)}`)
  }
  // `redirect: 'follow'` 表示终点由对方决定：校验最终地址，而不是只信起点。
  if (response.url) assertDownloadURL(response.url)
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
 * Windows：静态 zip → 解压 → 返回 `ffmpeg.exe`。
 *
 * `upgrade`（设置页那个「更新」）走同一条路，但**不认旧账**：先删掉缓存里的 zip
 * 强制重新下载，再把上一次解出来的构建目录删掉。gyan.dev 的 essentials 永远是最新
 * 发布版，所以「重新下载」就是升级；不删旧目录的话 `findExe` 可能又把旧的那份交回去，
 * 用户会看到「点了更新，版本没变」。
 *
 * @param {object} options
 * @param {string} options.stateDir                    where `<stateDir>/tools/ffmpeg` goes
 * @param {(progress: object) => void} [options.onProgress]
 * @param {boolean} [options.upgrade]                 force a fresh download
 * @returns {Promise<{ path: string, bytes: number, via: 'zip' }>}
 */
export async function installWindowsFfmpeg({ stateDir, onProgress = () => {}, upgrade = false }) {
  const target = path.join(stateDir, 'tools', 'ffmpeg')
  await ensureDir(target)
  const zip = path.join(target, 'ffmpeg.zip')

  // 上一次下到一半就失败的包不删：它要么是完整的（直接拿来解压），要么解不开
  // （下面 readZipIndex 返回 null，重下一次）。这样「重试」不会又把 120MB 走一遍。
  // 更新则相反：旧包解出来的就是旧版本，必须重下。
  let buffer = null
  let bytes = 0
  if (!upgrade) {
    bytes = await sizeOf(zip)
    if (bytes >= MIN_PLAUSIBLE_BYTES) {
      buffer = await readFile(zip)
      if (!readZipIndex(buffer)) {
        buffer = null
        bytes = 0
      }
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
  // 新包已经到手且能读，才清旧构建：下载失败时用户手上那个还能用。
  if (upgrade) await clearBuildDirs(target)
  await extractZip(buffer, entries, target)
  buffer = null

  const exe = await findExe(target)
  if (!exe) throw new Error('解压完成但没找到 ffmpeg.exe')
  // 装好了就把安装包删掉：120MB 不应该长期留在配置目录里。
  await rm(zip, { force: true })
  return { path: exe, bytes, via: 'zip' }
}

/** 解压目标下上一次留下的构建目录（`ffmpeg-7.1-full_build` 之类），留着就会赢过新的。 */
async function clearBuildDirs(target) {
  let entries = []
  try {
    entries = await readdir(target, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.isDirectory()) await rm(path.join(target, entry.name), { recursive: true, force: true })
  }
}

/** Homebrew 本体：先找两个标准前缀，再看 PATH（有人装在自定义前缀里）。 */
async function findBrew() {
  const candidates = [...BREW_CANDIDATES]
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, 'brew'))
  }
  for (const candidate of candidates) {
    if (await fileExists(candidate)) return candidate
  }
  return ''
}

/** `brew --prefix` → `/opt/homebrew`；读不到就返回空串，让调用方退回探测。 */
async function brewPrefix(brew) {
  return new Promise((resolve) => {
    let stdout = ''
    let child
    try {
      child = spawn(brew, ['--prefix'], { windowsHide: true, env: process.env })
    } catch {
      resolve('')
      return
    }
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      resolve('')
    }, 5000)
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
      if (stdout.length > 4096) stdout = stdout.slice(-4096)
    })
    child.on('error', () => {
      clearTimeout(timer)
      resolve('')
    })
    child.on('close', () => {
      clearTimeout(timer)
      resolve(stdout.trim().split('\n').pop() ?? '')
    })
  })
}

/**
 * `brew install ffmpeg` / `brew upgrade ffmpeg`，退出码非 0 时把那几行 stderr 原样
 * 带进错误里 ——「brew 失败了」这种话对用户没有用，`No available formula` 才有。
 *
 * 安装（install）关掉自动更新：一键安装不该顺手把整个 Homebrew 更新一遍。更新
 * （upgrade）反过来要**打开**它：不刷新 tap 就升级不到新 formula，点了也白点。
 */
async function runBrewInstall(brew, onProgress = () => {}, subcommand = 'install') {
  return new Promise((resolve, reject) => {
    let stderr = ''
    let settled = false
    const upgrading = subcommand === 'upgrade'
    const child = spawn(brew, [subcommand, 'ffmpeg'], {
      windowsHide: true,
      env: {
        ...process.env,
        // 一键安装不该顺手把整个 Homebrew 更新一遍（那要几分钟，而且会失败在网络上）。
        ...(upgrading ? {} : { HOMEBREW_NO_AUTO_UPDATE: '1' }),
        HOMEBREW_NO_INSTALL_CLEANUP: '1',
        HOMEBREW_NO_ENV_HINTS: '1',
        NONINTERACTIVE: '1',
      },
    })
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try {
        child.kill()
      } catch {
        /* ignore */
      }
      reject(new Error(`brew ${subcommand} 超时（20 分钟）`))
    }, BREW_TIMEOUT_MS)

    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
      if (stderr.length > 8000) stderr = stderr.slice(-8000)
      const line = stderr.split('\n').filter(Boolean).pop()
      if (line) onProgress({ phase: 'installing', received: 0, total: 0, message: line.trim().slice(0, 120) })
    })
    child.on('error', (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      reject(new Error(`brew 启动失败：${String(error?.message ?? error)}`))
    })
    child.on('close', (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (code === 0) {
        resolve()
        return
      }
      const tail = stderr.split('\n').filter(Boolean).slice(-3).join(' ')
      reject(new Error(`brew 退出码 ${code}${tail ? `：${tail}` : ''}`))
    })
  })
}

/** macOS 的静态构建：单文件下载 → chmod → 跑一次 `-version` 确认能执行。 */
async function installMacStatic({ stateDir, onProgress, arch }) {
  const target = path.join(stateDir, 'tools', 'ffmpeg')
  await ensureDir(target)
  const file = path.join(target, `ffmpeg-darwin-${arch === 'arm64' ? 'arm64' : 'x64'}`)
  onProgress({ phase: 'downloading', received: 0, total: 0, message: null })
  const bytes = await download(macBuildUrl(arch), file, onProgress)
  if (bytes < MIN_PLAUSIBLE_BYTES) throw new Error(`下载的文件太小（${bytes} 字节），可能被网络拦截`)
  await chmod(file, 0o755)
  const check = await detectFfmpeg(file)
  if (!check.found) throw new Error('下载完成但执行不起来（架构可能不对），请改用 Homebrew 装')
  return { path: file, bytes, via: 'static' }
}

/**
 * macOS：Homebrew 优先，失败或没有 Homebrew 就退回单文件静态构建。
 *
 * 不 sudo：Homebrew 的前缀是用户的，静态构建落在 stateDir 里。两条路都失败时，
 * 错误里同时给两条路的原因，用户能一眼看出是网络、还是没装 Homebrew。
 *
 * `upgrade` 时只走 `brew upgrade`：静态构建固定是 6.1.1，拿它去「更新」一个已经比
 * 它新的安装只会降级。没有 Homebrew 就直说要 Homebrew，而不是假装更新了。
 */
async function installMac({ stateDir, onProgress, arch, upgrade = false }) {
  const reasons = []
  const brew = await findBrew()
  if (brew) {
    const subcommands = upgrade ? ['upgrade', 'install'] : ['install']
    for (const subcommand of subcommands) {
      try {
        onProgress({ phase: 'installing', received: 0, total: 0, message: `brew ${subcommand} ffmpeg` })
        await runBrewInstall(brew, (progress) => onProgress(progress), subcommand)
        // brew 的安装前缀可以自定义，先问它，再退回标准位置探测。
        const prefix = await brewPrefix(brew)
        const installed = prefix ? path.join(prefix, 'bin', 'ffmpeg') : ''
        if (installed && (await fileExists(installed))) return { path: installed, bytes: 0, via: 'brew' }
        const detected = await detectFfmpeg('')
        if (detected.found) return { path: detected.path, bytes: 0, via: 'brew' }
        reasons.push(`Homebrew 装完了，但没找到 ffmpeg`)
      } catch (error) {
        reasons.push(`Homebrew ${subcommand}：${String(error?.message ?? error)}`)
      }
    }
  } else if (upgrade) {
    reasons.push('更新要用 Homebrew（brew upgrade ffmpeg），这台机器上没有 Homebrew')
  }
  if (upgrade) throw new Error(reasons.join('；') || '更新失败：没有可用的更新路径')
  try {
    return await installMacStatic({ stateDir, onProgress, arch })
  } catch (error) {
    reasons.push(`静态构建：${String(error?.message ?? error)}`)
    throw new Error(reasons.join('；'))
  }
}

/**
 * @param {object} options
 * @param {string} options.stateDir                    where `<stateDir>/tools/ffmpeg` goes
 * @param {(progress: object) => void} [options.onProgress]
 * @param {string} [options.platform]                  default `process.platform` (tests override it)
 * @param {string} [options.arch]                      default `process.arch` (tests override it)
 * @param {boolean} [options.upgrade]                  「更新」：忽略已装的旧构建
 * @returns {Promise<{ path: string, bytes: number, via: 'zip' | 'brew' | 'static' }>}
 */
export async function installFfmpeg({ stateDir, onProgress = () => {}, platform = process.platform, arch = process.arch, upgrade = false }) {
  if (platform === 'win32') return installWindowsFfmpeg({ stateDir, onProgress, upgrade })
  if (platform === 'darwin') return installMac({ stateDir, onProgress, arch, upgrade })
  throw new Error('一键安装支持 Windows 与 macOS；这个平台请用系统包管理器装 ffmpeg（apt / dnf / pacman），再把路径填进设置')
}
