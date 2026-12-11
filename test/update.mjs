/**
 * Update checks against a real local manifest server.
 *
 * The server side is a static directory, so the test stands one up: a JSON
 * manifest and one tarball. What matters is that a tampered package never
 * reaches the staging directory, that "no new version" stays quiet, and that a
 * dead server cannot break the panel.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, stat, writeFile } from 'node:fs/promises'
import { compareVersions, createUpdater, manifestURL } from '../lib/update.js'

const CURRENT = '0.2.4'
const NEWER = '9.9.9'
const tarball = Buffer.from('pretend this is a plugin tarball\n'.repeat(64))
const sha256 = createHash('sha256').update(tarball).digest('hex')

let manifest = null
let hits = 0

const server = http.createServer((req, res) => {
  hits += 1
  if (req.url.startsWith('/update.json')) {
    const payload = JSON.stringify(manifest)
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) })
    res.end(payload)
    return
  }
  if (req.url === '/releases/latest.tgz') {
    res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': String(tarball.length) })
    res.end(tarball)
    return
  }
  res.writeHead(404, { 'content-type': 'text/plain' })
  res.end('nope')
})

await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
const manifestURLValue = `${origin}/update.json`

function withLatest(version, extra = {}) {
  manifest = {
    schema: 1,
    name: '@kamente/dsh-media-dev',
    latest: version,
    publishedAt: '2026-12-03T10:00:00.000Z',
    notes: { zh: ['编排支持逐段裁剪', '本机参考图上限 10 MB'] },
    tarball: { url: 'releases/latest.tgz', sha256, size: tarball.length },
    ...extra,
  }
}

const stateDir = await mkdtemp(path.join(os.tmpdir(), 'kamente-update-'))
const updater = (overrides = {}) =>
  createUpdater({ stateDir, updateURL: manifestURLValue, version: CURRENT, ...overrides })

let failures = 0
async function check(name, fn) {
  try {
    await fn()
    console.log(`  ok   ${name}`)
  } catch (error) {
    failures += 1
    console.log(`  FAIL ${name}\n       ${error.message}`)
  }
}

await check('versions compare, including prereleases', () => {
  assert.equal(compareVersions('0.2.4', '0.2.4'), 0)
  assert.equal(compareVersions('0.2.4', '0.3.0'), -1)
  assert.equal(compareVersions('0.3.0', '0.2.9'), 1)
  assert.equal(compareVersions('0.2.4-rc.1', '0.2.4'), -1)
  assert.equal(compareVersions('0.2.4-rc.2', '0.2.4-rc.1'), 1)
  assert.equal(compareVersions('garbage', '1.0.0'), 0)
})

await check('an empty updateURL derives the manifest beside the gateway', () => {
  assert.equal(
    manifestURL({ baseURL: 'https://test.kamente.com/api/v3' }),
    'https://test.kamente.com/media/update/update.json',
  )
  assert.equal(manifestURL({ updateURL: 'http://x.test/u.json', baseURL: 'https://ignored' }), 'http://x.test/u.json')
})

await check('a newer release is reported with notes and a resolved tarball URL', async () => {
  withLatest(NEWER)
  const result = await updater().check()
  assert.equal(result.ok, true)
  assert.equal(result.current, CURRENT)
  assert.equal(result.latest, NEWER)
  assert.equal(result.available, true)
  assert.equal(result.notes.length, 2)
  assert.equal(result.tarball.url, `${origin}/releases/latest.tgz`)
  assert.equal(result.staged, null)
})

await check('the mirror answers when the primary address is dead', async () => {
  withLatest(NEWER)
  // Port 1 is closed: a connection refusal, the shape of a blocked host.
  const mirrored = createUpdater({
    stateDir: await mkdtemp(path.join(os.tmpdir(), 'kamente-mirror-')),
    updateURL: 'http://127.0.0.1:1/update.json',
    mirrorURL: manifestURLValue,
    version: CURRENT,
  })
  const result = await mirrored.check()
  assert.equal(result.ok, true)
  assert.equal(result.source, manifestURLValue)
  assert.equal(result.available, true)

  // Both addresses unreachable is still a refusal the panel can word, and it
  // reports every address it tried instead of only the last one.
  const dead = createUpdater({
    stateDir: await mkdtemp(path.join(os.tmpdir(), 'kamente-dead-')),
    updateURL: 'http://127.0.0.1:1/a.json',
    mirrorURL: 'http://127.0.0.1:1/b.json',
    version: CURRENT,
  })
  const failed = await dead.check()
  assert.equal(failed.ok, false)
  assert.equal(failed.tried.length, 2)
})

await check('mirror addresses are ordered, deduplicated, and derived when unset', async () => {
  const { manifestURLs } = await import('../lib/update.js')
  assert.deepEqual(manifestURLs({ updateURL: 'http://p.test/u.json', mirrorURL: 'http://m.test/u.json' }), [
    'http://p.test/u.json',
    'http://m.test/u.json',
  ])
  assert.deepEqual(manifestURLs({ updateURL: 'http://p.test/u.json', mirrorURL: 'http://p.test/u.json' }), [
    'http://p.test/u.json',
  ])
  assert.deepEqual(manifestURLs({ updateURL: 'http://p.test/u.json', baseURL: 'https://g.test/api/v3' }), [
    'http://p.test/u.json',
    'https://g.test/media/update/update.json',
  ])
})

await check('the manifest is cached for six hours, and force skips the cache', async () => {
  const before = hits
  const fresh = updater()
  const cached = await fresh.check()
  assert.equal(cached.ok, true)
  assert.equal(hits, before, 'a second instance must read the cached manifest')

  await fresh.check({ force: true })
  assert.equal(hits, before + 1, 'force must hit the network')
})

await check('the same version is not offered as an update', async () => {
  withLatest(CURRENT)
  const result = await updater().check({ force: true })
  assert.equal(result.available, false)
  assert.equal(result.staged, null)
})

await check('a package that fails sha256 is refused and leaves nothing behind', async () => {
  withLatest(NEWER, { tarball: { url: 'releases/latest.tgz', sha256: 'a'.repeat(64), size: tarball.length } })
  const broken = updater()
  await broken.check({ force: true })
  await assert.rejects(() => broken.download(), (error) => {
    assert.equal(error.code, 'bad_checksum')
    return true
  })
  const dir = path.join(stateDir, 'updates')
  const files = await readdir(dir).catch(() => [])
  assert.deepEqual(files, [], 'a rejected download must not stay on disk')
})

await check('a good package is staged with size, sha256 and the install command', async () => {
  withLatest(NEWER)
  const good = updater()
  await good.check({ force: true })
  const result = await good.download()
  assert.equal(result.version, NEWER)
  assert.equal(result.sha256, sha256)
  assert.equal(result.size, tarball.length)
  assert.equal(result.installCommand, `plugin_manager install_bundle target=file:${result.file}`)
  const info = await stat(result.file)
  assert.equal(info.size, tarball.length)

  const state = await good.check()
  assert.equal(state.staged.version, NEWER)
  assert.equal(state.staged.file, result.file)
})

await check('a downloaded package is remembered across restarts', async () => {
  const restarted = updater()
  const state = await restarted.check()
  assert.equal(state.staged?.version, NEWER, 'check() must find the staged tarball without downloading again')
})

await check('the tarball kept from the last update is not reported as a pending update', async () => {
  withLatest(NEWER)
  const installed = createUpdater({ stateDir, updateURL: manifestURLValue, version: NEWER })
  const state = await installed.check({ force: true })
  assert.equal(state.available, false)
  assert.equal(state.staged, null, 'already on this version: the leftover file must not look like an upgrade')
})

await check('a staged file that no longer matches the manifest is deleted, not installed', async () => {
  withLatest(NEWER)
  const dir = await mkdtemp(path.join(os.tmpdir(), 'kamente-tampered-'))
  const tampered = createUpdater({ stateDir: dir, updateURL: manifestURLValue, version: CURRENT })
  const downloaded = await tampered.download()
  // 一个字节就够：体积仍然是清单上的数，只有 sha256 能拆穿它。
  const bytes = Buffer.from(tarball)
  bytes[0] ^= 0xff
  await writeFile(downloaded.file, bytes)
  const result = await tampered.stagedForInstall()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-staged')
  const files = await readdir(path.join(dir, 'updates')).catch(() => [])
  assert.deepEqual(files, [], '对不上的包必须删掉，不能让宿主去装它')
})

await check('a broken manifest is reported as bad-manifest, not as offline', async () => {
  manifest = { schema: 1, name: '@kamente/dsh-media-dev', latest: '9.9.9' }
  const result = await updater().check({ force: true })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'bad-manifest')
  assert.match(result.message, /tarball/)
})

await check('a tarball over plain http outside loopback is refused as bad-manifest', async () => {
  withLatest(NEWER, { tarball: { url: 'http://evil.example/pkg.tgz', sha256, size: tarball.length } })
  const result = await updater().check({ force: true })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'bad-manifest')
  assert.match(result.message, /https/)
  assert.match(result.message, /evil\.example/)
})

await check('loopback http is still accepted: 127.0.0.1, localhost and [::1]', async () => {
  // 本机清单服务就是 http 的；它出不了这台机器，所以是唯一的例外。
  withLatest(NEWER)
  const local = await updater().check({ force: true })
  assert.equal(local.ok, true)
  assert.equal(local.tarball.url, `${origin}/releases/latest.tgz`)

  for (const host of ['http://localhost:8080', 'http://[::1]:8080']) {
    withLatest(NEWER, { tarball: { url: `${host}/releases/latest.tgz`, sha256, size: tarball.length } })
    const accepted = await updater().check({ force: true })
    assert.equal(accepted.ok, true, `${host} 是本机地址`)
    assert.equal(accepted.tarball.url, `${host}/releases/latest.tgz`)
  }
})

await check('a dead update server degrades to offline instead of throwing', async () => {
  const dead = createUpdater({ stateDir, updateURL: 'http://127.0.0.1:1/update.json', version: CURRENT })
  const result = await dead.check({ force: true })
  assert.equal(result.ok, false)
  assert.equal(result.code, 'offline')
  assert.equal(result.available, false)
})

await check('no configured manifest URL is not an error either', async () => {
  const result = await createUpdater({ stateDir, updateURL: '', baseURL: 'nonsense', version: CURRENT }).check()
  assert.equal(result.ok, false)
  assert.equal(result.code, 'not-configured')
})

server.close()

console.log(`\n${failures ? `${failures} failed` : 'all update checks passed'}`)
process.exit(failures ? 1 : 0)
