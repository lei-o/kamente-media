/**
 * One source of truth for the plugin version.
 *
 * The version used to be written in three places (package.json, the tarball
 * name, `lib/server.js`), and a self-update feature compares versions for a
 * living — a stale constant would make the panel say "有新版本" forever. Every
 * reader now goes through here.
 *
 * The cache is keyed on the manifest's mtime, not just "read once": DSH reloads
 * the plugin in place when a new build is installed, and a module that did not
 * change (this one) keeps its instance across that reload. A plain `cached`
 * variable then reported 0.2.6 from a service that was already running 0.2.7,
 * which is how an install turns into a phantom "新版本" pill.
 */
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** The package directory itself (`lib/` is one level below it). */
export const PACKAGE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

let cached = { version: null, stamp: -1 }

export function pluginVersion() {
  const file = path.join(PACKAGE_DIR, 'package.json')
  try {
    const stamp = statSync(file).mtimeMs
    if (cached.version !== null && stamp === cached.stamp) return cached.version
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    cached = { version: String(doc.version ?? '0.0.0'), stamp }
    return cached.version
  } catch {
    // A missing manifest must not take the service down; the version is cosmetic.
    return cached.version ?? '0.0.0'
  }
}
