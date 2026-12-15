import { existsSync } from 'node:fs'
import { readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/** Reload keeps the package directory; only an uninstall cleans state. */
export const shouldCleanupAfterUnload = (packageDir) => !existsSync(path.join(packageDir, 'package.json'))
export const worksDirOf = (homeDir, outputDir) => path.resolve(homeDir, String(outputDir ?? '').trim() || 'kamente-output')

/** Remove the state directory but keep the user's works directory. */
export async function cleanupHome(homeDir, outputDir) {
  const home = path.resolve(homeDir)
  const works = worksDirOf(home, outputDir)
  const inside = works === home || works.startsWith(`${home}${path.sep}`)
  if (!inside) {
    await rm(home, { recursive: true, force: true }).catch(() => {})
    return { kept: null }
  }
  for (const entry of await readdir(home, { withFileTypes: true }).catch(() => [])) {
    const full = path.join(home, entry.name)
    if (path.resolve(full) !== works) await rm(full, { recursive: true, force: true }).catch(() => {})
  }
  const kept = await readdir(works).catch(() => null)
  if (!kept?.length) {
    await rm(works, { recursive: true, force: true }).catch(() => {})
    if (!(await readdir(home).catch(() => [])).length) await rm(home, { recursive: true, force: true }).catch(() => {})
    return { kept: null }
  }
  const note = `作品目录已保留：${works}\n\nKmedia 已卸载，配置、API Key、缓存与 ffmpeg 已删除。\n作品不会自动删除；确认不再需要时，请手动删除上面的目录。\n`
  await writeFile(path.join(home, '作品已保留.txt'), note, 'utf8').catch(() => {})
  return { kept: works }
}

export async function deleteWorks(outputDir) {
  const target = path.resolve(String(outputDir ?? ''))
  await rm(target, { recursive: true, force: true })
  return target
}
