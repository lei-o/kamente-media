#!/usr/bin/env node
/** Release gate: no local credential or generic secret shape in the npm tarball. */
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { defaultStateDir } from '../lib/util.js'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const MAX_BYTES = 2 * 1024 * 1024
const MIN_SECRET_LENGTH = 8
const PATTERNS = [
  { label: 'sk- 开头的接口密钥', pattern: /sk-[A-Za-z0-9_-]{20,}/g },
  { label: 'Google API 密钥（AIza…）', pattern: /AIza[0-9A-Za-z_-]{30,}/g },
  { label: 'Bearer 令牌', pattern: /Bearer\s+[A-Za-z0-9._-]{20,}/g },
  { label: 'x-api-key 请求头', pattern: /x-api-key["'\s:=]+[A-Za-z0-9_-]{16,}/g },
  { label: '私钥文件头', pattern: /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g },
]

/** Every place `npm` may live, in the order worth trying. */
export function npmCliCandidates() {
  const bin = path.dirname(process.execPath)
  const list = [path.join(bin, 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(bin, 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')]
  list.push(path.join(bin, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'))
  if (process.env.npm_execpath?.endsWith('npm-cli.js')) list.unshift(process.env.npm_execpath)
  return list
}

/** Run npm's own entry point with this node, avoiding Windows `.cmd` shims. */
export function runNpm(args, options = {}) {
  const cli = npmCliCandidates().find((file) => existsSync(file))
  const common = { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...options }
  return cli ? execFileSync(process.execPath, [cli, ...args], common)
    : execFileSync('npm', args, { ...common, shell: process.platform === 'win32' })
}

export function packedFileList() {
  let output
  try { output = runNpm(['pack', '--dry-run', '--json']) } catch (error) { throw new Error(`npm pack --dry-run 跑不起来：${error.message}`) }
  let parsed
  try { parsed = JSON.parse(String(output).replace(/^\uFEFF/, '')) } catch { throw new Error(`npm pack --dry-run 的输出不是 JSON：${String(output).trim().slice(0, 200)}`) }
  const files = []
  for (const entry of Array.isArray(parsed) ? parsed : [parsed]) {
    for (const file of entry?.files ?? []) {
      const relative = String(file?.path ?? '')
      if (!relative) continue
      if (path.isAbsolute(relative) || relative.split('/').includes('..')) throw new Error(`npm pack 给出了越界的路径：${relative}`)
      files.push({ path: relative, size: Number(file?.size) || 0 })
    }
  }
  if (!files.length) throw new Error('npm pack --dry-run 没有给出任何文件')
  return { files }
}

export async function readLocalSecrets(stateDir = defaultStateDir()) {
  const entries = await readdir(stateDir, { withFileTypes: true }).catch(() => []), secrets = []
  for (const entry of entries) {
    if (!entry.isFile() || !(entry.name.startsWith('api-key') || entry.name === 'token')) continue
    const value = (await readFile(path.join(stateDir, entry.name), 'utf8').catch(() => '')).trim()
    if (value.length >= MIN_SECRET_LENGTH) secrets.push(value)
  }
  return secrets
}

export function scanText(text, { literals = [] } = {}) {
  const hits = [], lines = String(text).split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index], seen = new Set()
    const add = (at, value, kind) => { if (!seen.has(at)) { seen.add(at); hits.push({ line: index + 1, value, kind }) } }
    for (const literal of literals) {
      let at = line.indexOf(literal)
      while (at >= 0) { add(at, literal, '本机状态目录里的密钥'); at = line.indexOf(literal, at + literal.length) }
    }
    for (const { label, pattern } of PATTERNS) {
      pattern.lastIndex = 0; let match
      while ((match = pattern.exec(line)) !== null) {
        if (!match[0].length) { pattern.lastIndex += 1; continue }
        add(match.index, match[0], label)
      }
    }
  }
  return hits
}

export function maskSecret(value) {
  const text = String(value); if (text.length <= 8) return '*'.repeat(Math.max(text.length, 1))
  return `${text.slice(0, 4)}${'*'.repeat(Math.max(1, Math.min(text.length - 8, 12)))}${text.slice(-4)}`
}

async function scanPackedFile(file, literals, verbose) {
  const full = path.join(root, file.path), info = await stat(full).catch(() => null)
  if (!info?.isFile()) return []
  if (info.size > MAX_BYTES) { if (verbose) console.error(`跳过（超过 2 MB）：${file.path}`); return [] }
  const buffer = await readFile(full).catch(() => null); if (!buffer) return []
  const text = buffer.toString('utf8')
  if (text.includes('\uFFFD')) { if (verbose) console.error(`跳过（非文本）：${file.path}`); return [] }
  return scanText(text, { literals }).map((hit) => ({ path: file.path, ...hit }))
}

export async function checkPackedSecrets({ stateDir = defaultStateDir(), verbose = false } = {}) {
  const literals = await readLocalSecrets(stateDir), { files } = packedFileList(), hits = []
  for (const file of files) hits.push(...(await scanPackedFile(file, literals, verbose)))
  return { files: files.length, literals: literals.length, hits }
}

export function reportHits(hits, { files = 0, literals = 0, scope = '' } = {}) {
  if (!hits.length) return 0
  for (const hit of hits) console.error(`${hit.path}:${hit.line}: ${maskSecret(hit.value)}`)
  const touched = new Set(hits.map((hit) => hit.path)).size
  console.error(`发现 ${hits.length} 处疑似密钥（${touched} 个文件），不能发版：先删掉这些内容。`)
  console.error(`范围：${scope || `npm pack 会打进包的 ${files} 个文件`} + 本机状态目录里的 ${literals} 条凭据；命中的值只显示前 4 位和后 4 位。`)
  return hits.length
}

async function main() {
  let checked
  try { checked = await checkPackedSecrets({ verbose: process.argv.includes('--verbose') }) }
  catch (error) { console.error(`密钥检查没法完成：${error.message}`); process.exit(1) }
  if (reportHits(checked.hits, { files: checked.files, literals: checked.literals })) process.exit(1)
  console.log(`没有发现密钥：npm pack 会打进包的 ${checked.files} 个文件都干净（本机状态目录里的 ${checked.literals} 条凭据没有出现在包里）。`)
}

const invoked = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : ''
if (import.meta.url === invoked) await main()
