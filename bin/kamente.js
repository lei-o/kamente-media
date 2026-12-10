#!/usr/bin/env node
/**
 * `kamente serve` — run the local service on its own (headless: it serves the
 *                   REST API only; the interface lives in DSH's Kmedia panel).
 * `kamente probe` — print the service state and the detected ffmpeg.
 */
import { Service } from '../lib/server.js'
import { defaultStateDir } from '../lib/util.js'
import path from 'node:path'

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (token.startsWith('--')) {
      const [key, value] = token.slice(2).split('=')
      if (value !== undefined) args[key] = value
      else if (argv[i + 1] && !argv[i + 1].startsWith('--')) {
        args[key] = argv[i + 1]
        i += 1
      } else args[key] = true
    } else {
      args._.push(token)
    }
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const command = args._[0] ?? 'serve'
if (args.home) process.env.KAMENTE_HOME = String(args.home)
const stateDir = defaultStateDir()

if (command === 'probe') {
  const { readJsonFile } = await import('../lib/util.js')
  const instance = await readJsonFile(path.join(stateDir, 'instance.json'), null)
  let health = null
  if (instance?.port) {
    try {
      const res = await fetch(`http://127.0.0.1:${instance.port}/health`, { signal: AbortSignal.timeout(2500) })
      health = res.ok ? await res.json() : null
    } catch {
      health = null
    }
  }
  const { detectFfmpeg } = await import('../lib/film.js')
  const ffmpeg = await detectFfmpeg()
  console.log(
    JSON.stringify(
      {
        stateDir,
        // 令牌是写接口的钥匙：`probe` 打印状态，不打印钥匙。
        instance: instance ? { ...instance, token: instance.token ? '***' : undefined } : null,
        running: Boolean(health),
        health,
        ffmpeg,
      },
      null,
      2,
    ),
  )
} else if (command === 'serve') {
  const service = new Service({
    stateDir,
  })
  try {
    await service.start({ port: args.port ? Number(args.port) : undefined })
  } catch (error) {
    if (error?.code === 'EADDRINUSE') {
      await service.start({ port: 0 })
    } else {
      console.error(`[kamente] ${error?.message ?? error}`)
      process.exit(1)
    }
  }
  console.log(`Kmedia 本地服务 ${service.origin}/ （只提供 API，界面在 DSH 面板里）`)
  console.log(`state ${stateDir}`)
  console.log(`output ${service.configStore.outputDir()}`)
  const shutdown = async () => {
    await service.stop()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
} else {
  console.error(`unknown command: ${command}\nusage: kamente <serve|probe> [--port N] [--home DIR]`)
  process.exit(2)
}
