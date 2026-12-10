#!/usr/bin/env node
/**
 * 产出发给更新服务端的两样东西：tgz 与 update.json。
 *
 * 用法：
 *   node scripts/release.mjs --notes "一句话说明" [--notes "另一句"] [已有 .tgz]
 *
 * 服务器只需要一个静态目录（见 docs/UPDATE.md）。这里不碰服务器，只把要上传的
 * 文件备齐：清单里的 sha256 / size 由本脚本算，绝不手写。
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultStateDir } from '../lib/util.js'
import { checkPackedSecrets, readLocalSecrets, reportHits, scanText } from './check-secrets.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'))
const version = String(pkg.version)
const name = String(pkg.name)

if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) {
  console.error(`package.json 的 version 不是版本号：${version}`)
  process.exit(1)
}
if (name !== '@kamente/dsh-media-dev') {
  console.error(`package.json 的 name 是 ${name}，更新清单只认 @kamente/dsh-media-dev`)
  process.exit(1)
}

const args = process.argv.slice(2)
const notes = []
let given = null
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index]
  if (arg === '--notes' || arg === '-n') {
    const value = String(args[index + 1] ?? '').trim()
    if (!value) {
      console.error('--notes 后面要跟一句话')
      process.exit(1)
    }
    notes.push(value)
    index += 1
    continue
  }
  // Windows PowerShell 把命令行的非 ASCII 参数按控制台代码页转码，中文进到 argv 就已经是
  // 乱码，直接写进 update.json 会是看不懂的一串。中文说明请放文件里，一行一条。
  if (arg === '--notes-file' || arg === '-N') {
    const file = String(args[index + 1] ?? '').trim()
    if (!file) {
      console.error('--notes-file 后面要跟一个文件路径')
      process.exit(1)
    }
    const text = (await readFile(path.resolve(file), 'utf8')).replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) {
      const value = line.trim()
      if (value) notes.push(value)
    }
    index += 1
    continue
  }
  if (!arg.startsWith('-')) given = arg
}
if (!notes.length) {
  console.error('至少要一条说明：--notes "…" 或 --notes-file <UTF-8 文件>')
  process.exit(1)
}

// 密钥闸门。清单由 `npm pack --dry-run` 给出，和真正打出来的 tarball 一致。
// 放在 pack 之前，也放在「用户自己传了一个 tgz 进来」之前 —— 传包不能绕过源码
// 树的检查，否则一个深夜的 `--notes` 加一个旧 tgz 就把本机密钥发上去了。
const checked = await checkPackedSecrets()
if (reportHits(checked.hits, { files: checked.files, literals: checked.literals })) {
  console.error('发版已中止：上面这些内容会被打进 tarball。')
  process.exit(1)
}

const dist = path.join(root, 'dist')
const releases = path.join(dist, 'releases')
await mkdir(releases, { recursive: true })

/**
 * Every place `npm` hides, in the order worth trying.
 *
 * There is no single answer: the Windows installer keeps it in
 * `<prefix>/node_modules/npm`, a `/usr` install in `<prefix>/lib/node_modules/npm`,
 * and a tarball install (which is what the hosted GitHub runners use, at
 * `<prefix>/bin/node`) in `<prefix>/lib/node_modules/npm` — one level above the
 * node binary. Missing that last shape is why a release run can report nothing
 * packed even though `npm` is on PATH.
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

function pack() {
  // `execFile` cannot run the `npm.cmd` shim on Windows, and `shell: true` both
  // trips DEP0190 and concatenates arguments. Run npm's own entry point with the
  // node that is already running this script instead; if no entry point is
  // findable, fall back to the PATH shim (with a shell only where it is needed).
  const npmArgs = ['pack', '--pack-destination', dist]
  const npmCli = npmCliCandidates().find((file) => existsSync(file))
  try {
    const output = npmCli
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
    const file = String(output).trim().split(/\r?\n/).filter(Boolean).pop()
    if (file && file.endsWith('.tgz')) return path.join(dist, path.basename(file))
    console.error(`npm pack 没有输出 tgz：${String(output).trim().slice(-400)}`)
  } catch (error) {
    console.error(`npm pack 失败：${error.message}`)
  }
  console.error('没有打包成功；先手动 `pnpm pack`（或 `npm pack`），再把 tgz 路径传进来。')
  process.exit(1)
}

const source = given ? path.resolve(root, given) : pack()
const buffer = await readFile(source).catch(() => null)
if (!buffer) {
  console.error(`读不到 ${source}`)
  process.exit(1)
}

const sha256 = createHash('sha256').update(buffer).digest('hex')
const file = `kamente-dsh-media-dev-${version}.tgz`
const target = path.join(releases, file)
await copyFile(source, target)
// `pack` drops the archive straight into dist/; the upload copy lives in
// dist/releases/ and a stray duplicate is how a wrong sha gets published.
if (path.resolve(source) !== path.resolve(target) && path.dirname(path.resolve(source)) === dist) {
  await rm(source, { force: true })
}

const manifest = {
  schema: 1,
  name,
  latest: version,
  publishedAt: new Date().toISOString(),
  notes: { zh: notes.length ? notes : ['（这次没有写更新说明）'] },
  tarball: { url: `releases/${file}`, sha256, size: buffer.length },
}
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
// 更新说明会原样进 dist/update.json，同样过一遍闸门。这里检查的是即将写出去的
// 整段文本（含 sha256 / size），而不是只挑 notes 字段。
const literals = await readLocalSecrets(defaultStateDir())
const manifestHits = scanText(manifestText, { literals }).map((hit) => ({ path: 'dist/update.json', ...hit }))
if (reportHits(manifestHits, { literals: literals.length, scope: 'dist/update.json 的更新说明' })) {
  console.error('发版已中止：更新说明里出现了疑似密钥。')
  process.exit(1)
}
const manifestPath = path.join(dist, 'update.json')
await writeFile(manifestPath, manifestText, 'utf8')

console.log(`Kmedia ${version}`)
console.log(`  ↓ 上传这两个文件（保持相对路径不变）`)
console.log(`    ${path.relative(root, manifestPath)}  →  media/update/update.json`)
console.log(`    ${path.relative(root, target)}  →  media/update/releases/${file}`)
console.log(`  sha256 ${sha256}`)
console.log(`  size   ${buffer.length}`)
