/**
 * ffmpeg 检测、安装分流与「更新」判据的离线检查。
 *
 * 不联网、不落地二进制：这里只验证几件容易在改动里坏掉的事 ——
 * 候选顺序（手填路径第一、常见位置最后）、版本比较（自动检测取最高）、
 * 平台分流（Windows/macOS 有安装器，其它平台明确拒绝且不写文件），以及
 * 「更新」按钮的灰/亮只看版本比较（`fetchImpl` 是桩，缓存预置成刚查过）。
 *
 * 真机安装的路径由设置页的「安装」按钮覆盖，那是下载 45–120MB 的事，不进测试。
 */
import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import { mkdtemp, readdir } from 'node:fs/promises'
import { detectFfmpeg, ffmpegCandidates, isNewerFfmpegVersion, wingetFfmpegCandidates } from '../lib/film.js'
import { assertDownloadURL, installFfmpeg } from '../lib/ffmpeg-install.js'
import { fetchFfmpegLatest, parseFfmpegLatest } from '../lib/ffmpeg-latest.js'
import { Service } from '../lib/server.js'

// ---- 候选顺序：手填的路径排第一，PATH 里的其次，硬编码的常见位置最后 ----
const candidates = ffmpegCandidates('/kamente-test/pinned-ffmpeg')
assert.equal(candidates[0].source, 'config')
assert.ok(
  candidates.slice(1).every((candidate) => candidate.source === 'path' || candidate.source === 'guess'),
  '只有手填路径能标成 config',
)
assert.ok(candidates.some((candidate) => candidate.source === 'guess'), '常见安装位置要在候选里')
assert.equal(new Set(candidates.map((candidate) => candidate.path)).size, candidates.length, '候选不能重复探测同一个文件')
console.log('  ok   candidates start with the pinned path, end with the usual install spots')

// ---- winget 的包目录：运行中的宿主看不到 winget 新写的 PATH，只能自己扫 ----
const winget = await wingetFfmpegCandidates()
assert.ok(Array.isArray(winget))
assert.ok(
  winget.every((file) => /bin[\\/]ffmpeg\.exe$/i.test(file)),
  '只收 <包>\<版本>\bin\ffmpeg.exe',
)
assert.equal(new Set(winget).size, winget.length, '同一个文件不能收两遍')
console.log(`  ok   winget scan found ${winget.length} candidate(s) on this machine`)

// ---- 版本比较：自动检测靠它挑最新 ----
assert.equal(isNewerFfmpegVersion('9.0.2', '8.4.1'), true)
assert.equal(isNewerFfmpegVersion('8.4.1', '9.0.2'), false)
assert.equal(isNewerFfmpegVersion('10.1', '9.9.9'), true, '字符串比较会把 10.1 判成更旧')
assert.equal(isNewerFfmpegVersion('8.4', '8.4.0'), false)
assert.equal(isNewerFfmpegVersion('8.4.0', '8.4'), false)
assert.equal(isNewerFfmpegVersion('8.4.1', '8.4.1'), false)
console.log('  ok   versions compare numerically, and level builds are equal')

// ---- 检测结果始终是这个形状（面板拿它画「已找到 ffmpeg x.y.z」） ----
const detected = await detectFfmpeg('')
assert.equal(typeof detected.found, 'boolean')
assert.equal(typeof detected.path, 'string')
assert.equal(typeof detected.version, 'string')
assert.ok(Array.isArray(detected.candidates))
if (detected.found) {
  assert.ok(detected.version, '找到了就必须有版本号')
  assert.equal(detected.candidates[0].path, detected.path, '第一个候选就是选中的那个')
  assert.ok(['path', 'guess'].includes(detected.source), '自动检测不能给自己标 config')
  console.log(`  ok   detected ffmpeg ${detected.version} at ${detected.path} (${detected.candidates.length} candidate(s))`)
} else {
  console.log('  ok   no ffmpeg on this machine - shape only')
}

// 手填一个不存在的路径：不能因此报「找不到」，要退回自动检测
const fallback = await detectFfmpeg(path.join(os.tmpdir(), 'definitely-not-ffmpeg'))
assert.equal(fallback.found, detected.found)
assert.equal(fallback.path, detected.path)
console.log('  ok   a dead pinned path falls back to auto-detection')

// ---- 平台分流：两个有安装器的平台之外，明确拒绝，而且一个文件都不落 ----
const stateDir = await mkdtemp(path.join(os.tmpdir(), 'kamente-ffmpeg-'))
await assert.rejects(
  () => installFfmpeg({ stateDir, platform: 'linux' }),
  /一键安装支持 Windows 与 macOS/,
)
// 「更新」也只是同一条安装流程，被拒的平台同样不能假装更新成功
await assert.rejects(
  () => installFfmpeg({ stateDir, platform: 'linux', upgrade: true }),
  /一键安装支持 Windows 与 macOS/,
)
const leftovers = await readdir(stateDir)
assert.deepEqual(leftovers, [], '被拒绝的平台不能留下 tools/ 目录')
console.log('  ok   linux is refused with a readable message and no leftovers')

// ---- 下载地址：只认 https 上的白名单站点（含跳转的落点） ----
// 真机安装的起点：gyan.dev 的 Windows 包，GitHub 上的 macOS 静态构建。
assert.equal(
  assertDownloadURL('https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip'),
  'https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip',
)
assert.equal(
  assertDownloadURL('https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64'),
  'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64',
)
assert.equal(
  assertDownloadURL('https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-x64'),
  'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-x64',
)
// GitHub 的发布下载会 302 到这两个域名，落点也必须过同一道关。
for (const redirected of [
  'https://objects.githubusercontent.com/github-production-release-asset/x',
  'https://github-releases.githubusercontent.com/x',
  'https://evermeet.cx/ffmpeg/getrelease/zip',
]) {
  assert.equal(assertDownloadURL(redirected), redirected, `${redirected} 是允许的落点`)
}
// 明文 http、陌生站点、本地文件：一律拒绝，且错误里带上地址本身。
for (const bad of ['http://evil.example/x.zip', 'https://evil.example/x.zip', 'file:///etc/passwd']) {
  assert.throws(
    () => assertDownloadURL(bad),
    (error) => {
      assert.match(error.message, /下载地址/)
      assert.ok(error.message.includes(bad), '错误里要让用户看到是哪个地址')
      return true
    },
    `${bad} 必须被拒`,
  )
}
console.log('  ok   download URLs are pinned to https on the allowlist, redirect targets included')

// ---- 最新版本：从官方下载页认号，取最大的而不是第一条 ----
// 页面上「Download Source Code」是第一条，但下面还列着各老分支的 tar 包；顺序变了也不能认错。
const page = `
  <a href="https://ffmpeg.org/releases/ffmpeg-9.0.2.tar.xz">Download Source Code</a>
  <a href="https://ffmpeg.org/releases/ffmpeg-4.3.2.tar.xz">old</a>
  <a href="https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz">newest</a>
  <a href="https://ffmpeg.org/releases/ffmpeg-8.0.4.tar.xz">old</a>`
assert.equal(parseFfmpegLatest(page), '9.1', '要取所有 tar 包里最大的那个版本')
assert.equal(parseFfmpegLatest(''), '', '认不出就是空串，调用方据此把「更新」灰着')
assert.equal(parseFfmpegLatest('<html><body>no releases here</body></html>'), '')

const okFetch = async () => new Response(page)
const latest = await fetchFfmpegLatest({ fetchImpl: okFetch })
assert.equal(latest.version, '9.1')
assert.equal(typeof latest.fetchedAt, 'string')
await assert.rejects(
  () =>
    fetchFfmpegLatest({
      fetchImpl: async () => {
        throw new Error('offline')
      },
    }),
  /连不上 ffmpeg\.org/,
  '断网只让「更新」灰着，不能往上抛成设置页打不开',
)
await assert.rejects(() => fetchFfmpegLatest({ fetchImpl: async () => new Response('', { status: 503 }) }), /HTTP 503/)
console.log('  ok   latest version is parsed from the download page, and every failure is a readable message')

// ---- 「更新」的灰/亮：只比版本，不联网（缓存预置成刚查过） ----
const fresh = new Date().toISOString()
const cached = { ffmpegLatest: { version: '9.1', fetchedAt: fresh, error: null, pending: false, nextTry: 0 } }
const older = Service.prototype.ffmpegUpdateView.call(cached, { found: true, version: '9.0.2' })
assert.equal(older.latest, '9.1')
assert.equal(older.newer, true, '装着的比上游旧 → 更新可点')
assert.equal(older.pending, false)
const current = Service.prototype.ffmpegUpdateView.call(cached, { found: true, version: '9.1' })
assert.equal(current.newer, false, '一样新 → 灰')
const ahead = Service.prototype.ffmpegUpdateView.call(cached, { found: true, version: '9.2' })
assert.equal(ahead.newer, false, '比上游还新（自编译）也不能让人「更新」回去')
const missing = Service.prototype.ffmpegUpdateView.call(cached, { found: false, version: '' })
assert.equal(missing.newer, false, '没装 ffmpeg 时这一行是「安装」，不是「更新」')
const offline = { ffmpegLatest: { version: '', fetchedAt: fresh, error: '连不上 ffmpeg.org', pending: false, nextTry: 0 } }
const unreachable = Service.prototype.ffmpegUpdateView.call(offline, { found: true, version: '9.0.2' })
assert.equal(unreachable.newer, false)
assert.equal(unreachable.error, '连不上 ffmpeg.org')
console.log('  ok   the update button lights up only when upstream is newer, and stays grey offline')

console.log('\nall ffmpeg checks passed')
