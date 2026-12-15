import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const PACKAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

// Key the cache on mtime: an in-place plugin reload keeps this module alive.
let cached = { version: null, stamp: -1 }

export function pluginVersion() {
  const file = path.join(PACKAGE_DIR, 'package.json')
  try {
    const stamp = statSync(file).mtimeMs
    if (cached.version !== null && stamp === cached.stamp) return cached.version
    cached = { version: String(JSON.parse(readFileSync(file, 'utf8')).version ?? '0.0.0'), stamp }
    return cached.version
  } catch {
    return cached.version ?? '0.0.0'
  }
}
