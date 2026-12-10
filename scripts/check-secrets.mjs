#!/usr/bin/env node
/**
 * 发版前的密钥闸门：`npm pack` 会打进 tarball 的每一个文件都要过一遍。
 *
 * 两件事必须成立：
 *   1. 本机状态目录（默认 ~/.kamente，`KAMENTE_HOME` 可覆盖）里 `api-key*` /
 *      `token` 文件的内容，一个字都不得出现在包里；
 *   2. 包里不该有通用凭据形状（sk-…、AIza…、Bearer …、x-api-key: …）和私钥头。
 *
 * 文件清单不手写，直接问 npm：`npm pack --dry-run --json`。这样 `files` 字段、
 * `.gitignore`、`bundledDependencies` 这些规则都由 npm 自己解释，清单和真正
 * 发出去的 tarball 永远一致。
 *
 * 用法：
 *   node scripts/check-secrets.mjs        # 干净退出 0，有命中退出 1
 *   node scripts/check-secrets.mjs --verbose   # 顺便说清跳过了哪些非文本文件
 *
 * 输出里的命中一律打码（只留前 4 位和后 4 位）：这道闸门本身不能把密钥写进
 * CI 日志。
 */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defaultStateDir } from '../lib/util.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_BYTES = 2 * 1024 * 1024
const MIN_SECRET_LENGTH = 8

/** 通用凭据形状；每条例都带一句中文说明，命中时能直接看懂是哪一类。 */
const PATTERNS = [
  { label: 'sk- 开头的接口密钥', pattern: /sk-[A-Za-z0-9_-]{20,}/g },
  { label: 'Google API 密钥（AIza…）', pattern: /AIza[0-9A-Za-z_-]{30,}/g },
  { label: 'Bearer 令牌', pattern: /Bearer\s+[A-Za-z0-9._-]{20,}/g },
  { label: 'x-api-key 请求头', pattern: /x-api-key["'\s:=]+[A-Za-z0-9_-]{16,}/g },
  { label: '私钥文件头', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
]

/**
 * `npm` 藏身的每一个地方，按值得尝试的顺序。Windows 安装器在
 * `<prefix>/node_modules/npm`，`/usr` 安装包在 `<prefix>/lib/node_modules/npm`，
 * tarball 安装（GitHub runner 就是这种）在 `<prefix>/lib/node_modules/npm` ——
 * 比 node 二进制高一层。和 `scripts/release.mjs` 保持同一套解析。
 */
function npmCliCandidates() {
  const bin = path.dirname(process.execPath)
  const list = []
  const execpath = process.env.npm_execpath
  if (execpath && execpath.endsWith('npm-cli.js')) list.push(execpath)
  list.push(path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  list.push(path.join(bin, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  list.push(path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  return list
}

/**
 * 问 npm 要清单：和真正 `npm pack` 完全同一份文件列表。
 * @returns {{ files: { path: string, size: number }[] }}
 */
export function packedFileList() {
  // 和 release.mjs 一样：`execFile` 跑不了 Windows 的 `npm.cmd` 垫片，而
  // `shell: true` 既会踩 DEP0190 又会把参数拼成一行。直接拿正在跑的 node 执行
  // npm 自己的入口；找不到入口时才退回 PATH 上的垫片。
  const npmArgs = ['pack', '--dry-run', '--json']
  const npmCli = npmCliCandidates().find((file) => existsSync(file))
  let output
  try {
    output = npmCli
      ? execFileSync(process.execPath, [npmCli, ...npmArgs], {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : execFileSync('npm', npmArgs, {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: process.platform === 'win32',
        })
  } catch (error) {
    throw new Error(`npm pack --dry-run 跑不起来：${error.message}`)
  }
  let parsed
  try {
    parsed = JSON.parse(String(output).replace(/^\uFEFF/, ''))
  } catch {
    throw new Error(`npm pack --dry-run 的输出不是 JSON：${String(output).trim().slice(0, 200)}`)
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed]
  const files = []
  for (const entry of entries) {
    for (const file of entry?.files ?? []) {
      const relative = String(file?.path ?? '')
      if (!relative) continue
      if (path.isAbsolute(relative) || relative.split('/').includes('..')) {
        throw new Error(`npm pack 给出了越界的路径：${relative}`)
      }
      files.push({ path: relative, size: Number(file?.size) || 0 })
    }
  }
  if (!files.length) throw new Error('npm pack --dry-run 没有给出任何文件')
  return { files }
}

/**
 * 本机状态目录里那几份凭据文件的内容。只取文件全文（trim），不解析 JSON：
 * 需要的就是「这段字不得出现」这条简单规则。
 * @returns {Promise<string[]>}
 */
export async function readLocalSecrets(stateDir = defaultStateDir()) {
  let entries
  try {
    entries = await readdir(stateDir, { withFileTypes: true })
  } catch {
    return []
  }
  const secrets = []
  for (const entry of entries) {
    if (!entry.isFile()) continue
    if (!(entry.name.startsWith('api-key') || entry.name === 'token')) continue
    const text = await readFile(path.join(stateDir, entry.name), 'utf8').catch(() => '')
    const value = text.trim()
    if (value.length >= MIN_SECRET_LENGTH) secrets.push(value)
  }
  return secrets
}

/**
 * 把一个字符串拆成行，逐行找两类东西：本机密钥原文，和通用凭据形状。
 * 同一行同一个起点只报一次（原文命中和形状命中重合时留前者）。
 * @param {string} text
 * @param {{ literals?: string[] }} options
 * @returns {{ line: number, value: string, kind: string }[]}
 */
export function scanText(text, { literals = [] } = {}) {
  const hits = []
  const lines = String(text).split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const seen = new Set()
    for (const literal of literals) {
      // 逐处报：压缩过的 bundle 常常整份只有一行，只报第一处会看漏。
      let at = line.indexOf(literal)
      while (at >= 0) {
        if (!seen.has(at)) {
          seen.add(at)
          hits.push({ line: index + 1, value: literal, kind: '本机状态目录里的密钥' })
        }
        at = line.indexOf(literal, at + literal.length)
      }
    }
    for (const { label, pattern } of PATTERNS) {
      pattern.lastIndex = 0
      let match
      while ((match = pattern.exec(line)) !== null) {
        if (match[0].length === 0) {
          pattern.lastIndex += 1
          continue
        }
        if (!seen.has(match.index)) {
          seen.add(match.index)
          hits.push({ line: index + 1, value: match[0], kind: label })
        }
      }
    }
  }
  return hits
}

/** 打码：只留前 4 位和后 4 位，中间换成星号。 */
export function maskSecret(value) {
  const text = String(value)
  if (text.length <= 8) return '*'.repeat(Math.max(text.length, 1))
  const middle = Math.max(1, Math.min(text.length - 8, 12))
  return `${text.slice(0, 4)}${'*'.repeat(middle)}${text.slice(-4)}`
}

async function scanPackedFile(file, literals, verbose) {
  const full = path.join(root, file.path)
  const info = await stat(full).catch(() => null)
  if (!info?.isFile()) return []
  if (info.size > MAX_BYTES) {
    if (verbose) console.error(`跳过（超过 2 MB）：${file.path}`)
    return []
  }
  const buffer = await readFile(full).catch(() => null)
  if (!buffer) return []
  const text = buffer.toString('utf8')
  // 解不出干净 UTF-8 的就是二进制（图片、压缩包一类），不是源码，跳过。
  if (text.includes('\uFFFD')) {
    if (verbose) console.error(`跳过（非文本）：${file.path}`)
    return []
  }
  return scanText(text, { literals }).map((hit) => ({ path: file.path, ...hit }))
}

/**
 * 全量检查：清单里的每个文件都读一遍。
 * @returns {Promise<{ files: number, literals: number, hits: object[] }>}
 */
export async function checkPackedSecrets({ stateDir = defaultStateDir(), verbose = false } = {}) {
  const literals = await readLocalSecrets(stateDir)
  const { files } = packedFileList()
  const hits = []
  for (const file of files) hits.push(...(await scanPackedFile(file, literals, verbose)))
  return { files: files.length, literals: literals.length, hits }
}

/**
 * 打印命中（已打码）和一句总结，返回命中数；没有命中时什么都不打印。
 * @param {{ path: string, line: number, value: string }[]} hits
 * @param {{ files?: number, literals?: number, scope?: string }} options
 * @returns {number}
 */
export function reportHits(hits, { files = 0, literals = 0, scope = '' } = {}) {
  if (!hits.length) return 0
  for (const hit of hits) console.error(`${hit.path}:${hit.line}: ${maskSecret(hit.value)}`)
  const touched = new Set(hits.map((hit) => hit.path)).size
  console.error(`发现 ${hits.length} 处疑似密钥（${touched} 个文件），不能发版：先删掉这些内容。`)
  const where = scope || `npm pack 会打进包的 ${files} 个文件`
  console.error(`范围：${where} + 本机状态目录里的 ${literals} 条凭据；命中的值只显示前 4 位和后 4 位。`)
  return hits.length
}

async function main() {
  const verbose = process.argv.includes('--verbose')
  let checked
  try {
    checked = await checkPackedSecrets({ verbose })
  } catch (error) {
    console.error(`密钥检查没法完成：${error.message}`)
    process.exit(1)
  }
  if (reportHits(checked.hits, { files: checked.files, literals: checked.literals })) process.exit(1)
  console.log(
    `没有发现密钥：npm pack 会打进包的 ${checked.files} 个文件都干净（本机状态目录里的 ${checked.literals} 条凭据没有出现在包里）。`,
  )
}

// release.mjs 会 import 上面的函数；只有直接执行时才跑整套检查。
const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (import.meta.url === invoked) await main()
