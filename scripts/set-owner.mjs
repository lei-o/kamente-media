#!/usr/bin/env node
/**
 * 把仓库地址里的 __GH_OWNER__ 占位换成真实 GitHub 用户名。
 *
 * 为什么不在源码里写死：仓库地址出现在 README、发布文档、package.json 和插件
 * 的默认更新清单地址里，四处手改必然漏一处。发布前跑一次这个脚本，改完把结果
 * 提交进去，之后仓库里只剩真实地址。
 *
 *   node scripts/set-owner.mjs <github-username>
 */
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const placeholder = '__GH_OWNER__'
const owner = String(process.argv[2] ?? '').trim()

if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/.test(owner)) {
  console.error('用法：node scripts/set-owner.mjs <github-username>')
  process.exit(1)
}

const targets = ['README.md', 'docs/UPDATING.md', 'package.json', 'index.js']

let changed = 0
for (const relative of targets) {
  const file = path.join(root, relative)
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch {
    console.warn(`跳过 ${relative}：读不到`)
    continue
  }
  if (!text.includes(placeholder)) {
    console.log(`跳过 ${relative}：没有占位`)
    continue
  }
  const count = text.split(placeholder).length - 1
  await writeFile(file, text.split(placeholder).join(owner), 'utf8')
  changed += count
  console.log(`${relative}：替换 ${count} 处`)
}

if (changed === 0) {
  console.log('没有需要替换的占位：仓库地址已经是具体用户名。')
}
