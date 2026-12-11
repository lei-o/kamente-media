/**
 * 卸载后的本机清理。
 *
 * 整个 `$KAMENTE_HOME` 都归插件管（配置、密钥、写入令牌、更新缓存、ffmpeg），
 * 但作品目录是用户的产出，不能跟着一起消失：卸载时保留它，并在旁边留一张说明。
 * 真要连作品一起删，只能在面板里显式确认（见 /output/delete）。
 */
import { existsSync } from 'node:fs'
import { readdir, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * 卸载和重载走同一个 dispose：包目录还在就是重载（HMR / 换版本），不能动配置；
 * 包目录没了才是卸载。
 */
export function shouldCleanupAfterUnload(packageDir) {
  return !existsSync(path.join(packageDir, 'package.json'))
}

/** 作品目录（绝对路径）；相对路径按状态目录解析，和 ConfigStore 的规则一致。 */
export function worksDirOf(homeDir, outputDir) {
  const home = path.resolve(homeDir)
  return path.resolve(home, String(outputDir ?? '').trim() || 'kamente-output')
}

/**
 * 清掉整个状态目录，只保留作品目录。
 *
 * - 作品目录在状态目录之外：整个状态目录删掉；
 * - 作品目录为空：连它一起删，状态目录也就不存在了；
 * - 还有作品：删掉其余所有内容，在状态目录里留一张「作品已保留」说明。
 */
export async function cleanupHome(homeDir, outputDir) {
  const home = path.resolve(homeDir)
  const works = worksDirOf(home, outputDir)
  const inside = works === home || works.startsWith(`${home}${path.sep}`)
  if (!inside) {
    await rm(home, { recursive: true, force: true }).catch(() => {})
    return { kept: null }
  }

  const entries = await readdir(home, { withFileTypes: true }).catch(() => [])
  for (const entry of entries) {
    const full = path.join(home, entry.name)
    if (path.resolve(full) === works) continue
    await rm(full, { recursive: true, force: true }).catch(() => {})
  }

  const kept = await readdir(works).catch(() => null)
  if (!kept || kept.length === 0) {
    await rm(works, { recursive: true, force: true }).catch(() => {})
    const left = await readdir(home).catch(() => [])
    if (left.length === 0) await rm(home, { recursive: true, force: true }).catch(() => {})
    return { kept: null }
  }

  const note = `作品目录已保留：${works}\n\nKmedia 已卸载，配置、API Key、缓存与 ffmpeg 已删除。\n作品不会自动删除；确认不再需要时，请手动删除上面的目录。\n`
  await writeFile(path.join(home, '作品已保留.txt'), note, 'utf8').catch(() => {})
  return { kept: works }
}

/** 用户在面板里确认后才走这里：连作品目录一起删。 */
export async function deleteWorks(outputDir) {
  const target = path.resolve(String(outputDir ?? ''))
  await rm(target, { recursive: true, force: true })
  return target
}
