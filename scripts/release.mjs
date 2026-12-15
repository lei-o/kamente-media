#!/usr/bin/env node
/** Build the release tarball copy and update.json for the static update server. */
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { defaultStateDir } from '../lib/util.js'
import { checkPackedSecrets, readLocalSecrets, reportHits, runNpm, scanText } from './check-secrets.mjs'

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
const fail = (message) => { console.error(message); process.exit(1) }
for (let index = 0; index < args.length; index += 1) {
  const arg = args[index]
  if (arg === '--notes' || arg === '-n') {
    const value = String(args[index + 1] ?? '').trim()
    if (!value) fail('--notes 后面要跟一句话')
    notes.push(value)
    index += 1
  } else if (arg === '--notes-file' || arg === '-N') {
    const file = String(args[index + 1] ?? '').trim()
    if (!file) fail('--notes-file 后面要跟一个文件路径')
    const text = (await readFile(path.resolve(file), 'utf8')).replace(/^\uFEFF/, '')
    for (const line of text.split(/\r?\n/)) if (line.trim()) notes.push(line.trim())
    index += 1
  } else if (!arg.startsWith('-')) given = arg
}
if (!notes.length) fail('至少要一条说明：--notes "…" 或 --notes-file <UTF-8 文件>')

const checked = await checkPackedSecrets()
if (reportHits(checked.hits, { files: checked.files, literals: checked.literals })) fail('发版已中止：上面这些内容会被打进 tarball。')

const dist = path.join(root, 'dist')
const releases = path.join(dist, 'releases')
await mkdir(releases, { recursive: true })

function pack() {
  try {
    const output = runNpm(['pack', '--pack-destination', dist])
    const file = String(output).trim().split(/\r?\n/).filter(Boolean).pop()
    if (file?.endsWith('.tgz')) return path.join(dist, path.basename(file))
    console.error(`npm pack 没有输出 tgz：${String(output).trim().slice(-400)}`)
  } catch (error) { console.error(`npm pack 失败：${error.message}`) }
  return fail('没有打包成功；先手动 `pnpm pack`（或 `npm pack`），再把 tgz 路径传进来。')
}

const source = given ? path.resolve(root, given) : pack()
const buffer = await readFile(source).catch(() => null)
if (!buffer) fail(`读不到 ${source}`)

const sha256 = createHash('sha256').update(buffer).digest('hex')
const file = `kamente-dsh-media-dev-${version}.tgz`
const target = path.join(releases, file)
await copyFile(source, target)
if (path.resolve(source) !== path.resolve(target) && path.dirname(path.resolve(source)) === dist) await rm(source, { force: true })

const manifest = {
  schema: 1, name, latest: version, publishedAt: new Date().toISOString(),
  notes: { zh: notes.length ? notes : ['（这次没有写更新说明）'] },
  tarball: { url: `releases/${file}`, sha256, size: buffer.length },
}
const manifestText = `${JSON.stringify(manifest, null, 2)}\n`
const literals = await readLocalSecrets(defaultStateDir())
const manifestHits = scanText(manifestText, { literals }).map((hit) => ({ path: 'dist/update.json', ...hit }))
if (reportHits(manifestHits, { literals: literals.length, scope: 'dist/update.json 的更新说明' })) fail('发版已中止：更新说明里出现了疑似密钥。')
const manifestPath = path.join(dist, 'update.json')
await writeFile(manifestPath, manifestText, 'utf8')

console.log(`Kmedia ${version}`)
console.log('  ↓ 上传这两个文件（保持相对路径不变）')
console.log(`    ${path.relative(root, manifestPath)}  →  media/update/update.json`)
console.log(`    ${path.relative(root, target)}  →  media/update/releases/${file}`)
console.log(`  sha256 ${sha256}`)
console.log(`  size   ${buffer.length}`)
