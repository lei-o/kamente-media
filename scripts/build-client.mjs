/**
 * Build `client.js` from `client.src.js` + `panel/*.js` + the panel stylesheets.
 *
 * Why this exists: DSH Desktop serves the page from the `dsh-app://app` scheme and
 * hands each client plugin ONE pre-bundled browser artifact (`client.js`). A
 * client half that `import()`s extra ES modules from a plugin HTTP route is not a
 * supported shape — the request is not served as a module, so the panel never
 * appears ("Failed to fetch dynamically imported module"). dsh-context and
 * dsh-image-gen ship the same way: one self-contained `client.js`.
 *
 * So the panel stays readable ESM in `panel/`, and this script emits the single
 * shipped artifact:
 *   - every `import { … } from './x.js'` becomes a registry `__req__('./x.js')`
 *   - every `export function` / `export const` is collected and re-exported
 *   - `panel/css.js` is virtual: the two stylesheets inlined as strings
 *   - the whole registry sits inside `window.__ModuleLoader__.load({ id, factory })`
 *
 * Usage: node scripts/build-client.mjs [--check]
 *   --check exits non-zero when `client.js` is stale or still contains a runtime
 *   `import(`, which is the failure mode this build removes.
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ENTRY = 'client.src.js'
const OUT = 'client.js'
const PLUGIN_ID = '@kamente/dsh-media-dev'
const STYLE_FILES = { theme: 'panel/theme.css', extra: 'panel/extra.css' }

const rel = (id) => id.split(path.sep).join('/')
const toId = (abs) => rel(path.relative(ROOT, abs))

async function readStyles() {
  const out = {}
  for (const [key, file] of Object.entries(STYLE_FILES)) {
    out[key] = (await readFile(path.join(ROOT, file), 'utf8')).replace(/\r\n/g, '\n')
  }
  return out
}

/**
 * The panel's own build id, baked into the bundle.
 *
 * The service answers `/health` with the version from package.json, which is
 * already on disk after an install — so it says "0.2.22" even while the window
 * still runs the previous bundle. This marker is what the page itself was built
 * from, and the settings tab shows it: that is the only honest way to tell
 * "the fix did not work" from "the page never loaded it".
 */
async function readVersion() {
  const manifest = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'))
  return String(manifest.version ?? '0.0.0')
}

/**
 * Rewrite one ES module into a registry body. Returns the source plus the names
 * the module exports. The accepted syntax is intentionally narrow: this project
 * writes named imports/exports only, and the script fails loudly otherwise.
 */
function transform(id, source) {
  const exports = []
  let body = source

  body = body.replace(/^import\s*\{([\s\S]*?)\}\s*from\s*['"]\.\/([^'"]+)['"];?/gm, (_all, names, spec) => {
    const target = resolveSpec(id, `./${spec}`)
    const bindings = names
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const [from, to] = part.split(/\s+as\s+/)
        return to ? `${from.trim()}: ${to.trim()}` : from.trim()
      })
      .join(', ')
    return `const { ${bindings} } = __req__('${target}')`
  })

  // Anything still importing means the transform above did not understand it.
  if (/^\s*import\s/m.test(body)) throw new Error(`${id}: unsupported import syntax left behind`)

  body = body.replace(/^export\s+(async\s+)?function\s+([A-Za-z0-9_$]+)/gm, (_all, asyncKw = '', name) => {
    exports.push(name)
    return `${asyncKw}function ${name}`
  })
  body = body.replace(/^export\s+const\s+([A-Za-z0-9_$]+)/gm, (_all, name) => {
    exports.push(name)
    return `const ${name}`
  })
  body = body.replace(/^export\s+(let|var|class)\s+([A-Za-z0-9_$]+)/gm, (_all, kind, name) => {
    exports.push(name)
    return `${kind} ${name}`
  })
  if (/^\s*export\s/m.test(body)) throw new Error(`${id}: unsupported export syntax left behind`)
  if (/\bimport\s*\(/.test(body)) throw new Error(`${id}: runtime dynamic import() is not allowed in the client bundle`)

  const assigns = exports.map((name) => `__exports__.${name} = ${name}`).join('\n')
  return { id, source: body, exports, code: assigns ? `${body}\n${assigns}\n` : `${body}\n` }
}

/** Resolve a `./x.js` specifier against the importing module id. */
function resolveSpec(fromId, spec) {
  const dir = path.posix.dirname(fromId)
  return path.posix.normalize(path.posix.join(dir, spec))
}

async function collect(entryId, styles) {
  const listed = []
  const seen = new Set()
  const css = `export const PANEL_CSS = ${JSON.stringify(styles)}`
  const build = `export const BUILD = ${JSON.stringify(await readVersion())}`
  const virtual = { 'panel/css.js': css, 'panel/build.js': build }

  async function visit(id) {
    if (seen.has(id)) return
    seen.add(id)
    // Normalise line endings: this bundle is committed, and a Windows working tree
    // (CRLF) must emit the same bytes as the LF checkout the release workflow runs
    // on. Without this the inlined stylesheets carry \r\n escapes and CI reports
    // "client.js is stale" for a bundle that only differs by line endings.
    const source = virtual[id] ?? (await readFile(path.join(ROOT, id), 'utf8')).replace(/\r\n/g, '\n')
    const mod = transform(id, source)
    listed.push(mod)
    const specs = [...source.matchAll(/^\s*import\s*\{[\s\S]*?\}\s*from\s*['"]\.\/([^'"]+)['"]/gm)].map((m) => m[1])
    for (const spec of specs) await visit(resolveSpec(id, spec))
  }

  await visit(entryId)
  return listed
}

function emit(modules) {
  const defs = modules
    .map((mod) => `    __def__(${JSON.stringify(mod.id)}, function (__req__, __exports__) {\n${indent(mod.code, '      ')}\n    })`)
    .join('\n')

  return `/**
 * Kamente Media — browser half (generated by scripts/build-client.mjs).
 * Source of truth: client.src.js + panel/*.js + panel/*.css. Do not edit by hand.
 */
window.__ModuleLoader__.load({
  id: ${JSON.stringify(PLUGIN_ID)},
  factory(require) {
    const __mods__ = Object.create(null)
    const __cache__ = Object.create(null)
    function __def__(id, fn) {
      __mods__[id] = fn
    }
    function __req__(id) {
      const hit = __cache__[id]
      if (hit) return hit.exports
      const mod = { exports: {} }
      __cache__[id] = mod
      const factory = __mods__[id]
      if (typeof factory !== 'function') throw new Error('[kamente] missing client module: ' + id)
      factory(__req__, mod.exports)
      return mod.exports
    }

${defs}

    // The entry module builds the Client plugin face ({ inject, apply }).
    const entry = __req__(${JSON.stringify(ENTRY)})
    return typeof entry.createPlugin === 'function' ? entry.createPlugin() : entry
  },
})
`
}

function indent(text, prefix) {
  return text
    .split('\n')
    .map((line) => (line ? prefix + line : line))
    .join('\n')
}

async function main() {
  const check = process.argv.includes('--check')
  const styles = await readStyles()
  const modules = await collect(ENTRY, styles)
  const output = emit(modules)
  const target = path.join(ROOT, OUT)

  if (check) {
    let current = ''
    try {
      current = await readFile(target, 'utf8')
    } catch {
      current = ''
    }
    const problems = []
    if (current.replace(/\r\n/g, '\n') !== output) problems.push(`${OUT} is stale; run: node scripts/build-client.mjs`)
    if (/\bimport\s*\(/.test(current)) problems.push(`${OUT} still contains a runtime dynamic import()`)
    if (problems.length) {
      console.error(problems.join('\n'))
      process.exit(1)
    }
    console.log(`client bundle is current (${modules.length} modules, ${output.length} bytes)`)
    return
  }

  await writeFile(target, output)
  console.log(`wrote ${OUT}: ${modules.length} modules, ${output.length} bytes`)
}

main().catch((error) => {
  console.error(error?.stack ?? String(error))
  process.exit(1)
})
