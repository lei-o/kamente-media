/**
 * Uninstall cleanup: the whole state dir goes away, except the works directory —
 * that one is only removed by the explicit, confirmed action in the panel.
 */
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { cleanupHome, deleteWorks, shouldCleanupAfterUnload, worksDirOf } from '../lib/cleanup.js'

const put = async (root, name, body) => {
  const file = path.join(root, name)
  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, body)
}

// A package that is still installed is a reload, not an uninstall.
const pkg = await mkdtemp(path.join(os.tmpdir(), 'kamente-pkg-'))
await put(pkg, 'package.json', '{"name":"@kamente/dsh-media-dev"}')
assert.equal(shouldCleanupAfterUnload(pkg), false)
assert.equal(shouldCleanupAfterUnload(path.join(pkg, 'gone')), true)

// Home with works: everything else goes, works and its note stay.
const home = await mkdtemp(path.join(os.tmpdir(), 'kamente-home-'))
await put(home, 'config.json', '{"port":47321}')
await put(home, 'api-key', 'sk-test\n')
await put(home, 'token', 'write-token\n')
await put(home, 'instance.json', '{"pid":1}')
await put(home, 'update.json', '{}')
await put(home, 'updates/kamente-dsh-media-dev-9.9.9.tgz', 'tgz')
await put(home, 'tools/ffmpeg/bin/ffmpeg.exe', 'bin')
await put(home, 'kamente-output/20261211/keep.png', 'png')
assert.equal(worksDirOf(home, 'kamente-output'), path.join(home, 'kamente-output'))

const first = await cleanupHome(home, 'kamente-output')
assert.equal(first.kept, path.join(home, 'kamente-output'))
for (const name of ['config.json', 'api-key', 'token', 'instance.json', 'update.json', 'updates', 'tools']) {
  assert.equal(existsSync(path.join(home, name)), false, `${name} must be removed with the plugin`)
}
assert.equal(existsSync(path.join(home, 'kamente-output/20261211/keep.png')), true, 'works survive an uninstall')
assert.equal(existsSync(path.join(home, '作品已保留.txt')), true, 'the kept works get a note beside them')

// Empty works: the directory goes too, leaving no state dir behind.
const clean = await mkdtemp(path.join(os.tmpdir(), 'kamente-empty-'))
await put(clean, 'config.json', '{}')
await mkdir(path.join(clean, 'kamente-output'), { recursive: true })
const second = await cleanupHome(clean, 'kamente-output')
assert.equal(second.kept, null)
assert.equal(existsSync(clean), false, 'an empty works directory is removed with the rest')

// Works outside the state dir: remove the home outright, leave the outside dir.
const outsideHome = await mkdtemp(path.join(os.tmpdir(), 'kamente-outside-'))
const outside = await mkdtemp(path.join(os.tmpdir(), 'kamente-works-'))
await put(outsideHome, 'config.json', '{}')
await put(outside, 'keep.png', 'png')
const third = await cleanupHome(outsideHome, outside)
assert.equal(third.kept, null)
assert.equal(existsSync(outsideHome), false, 'home goes when works live elsewhere')
assert.equal(existsSync(path.join(outside, 'keep.png')), true, 'an outside works dir is never touched')

// The explicit action is the only path that removes works.
assert.equal(await deleteWorks(outside), path.resolve(outside))
assert.equal(existsSync(outside), false)

console.log('all cleanup checks passed')
