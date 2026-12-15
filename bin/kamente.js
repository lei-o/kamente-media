#!/usr/bin/env node
/** `kamente serve` runs the local API service; `kamente probe` prints its state. */
import { Service } from '../lib/server.js'
import { defaultStateDir, readJsonFile } from '../lib/util.js'
import path from 'node:path'

function parseArgs(argv) {
  const args = { _: [] }
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) { args._.push(token); continue }
    const [key, value] = token.slice(2).split('=')
    if (value !== undefined) args[key] = value
    else if (argv[i + 1] && !argv[i + 1].startsWith('--')) args[key] = argv[++i]
    else args[key] = true
  }
  return args
}

const args = parseArgs(process.argv.slice(2))
const command = args._[0] ?? 'serve'
if (args.home) process.env.KAMENTE_HOME = String(args.home)
const stateDir = defaultStateDir()

if (command === 'probe') {
  const instance = await readJsonFile(path.join(stateDir, 'instance.json'), null)
  const health = instance?.port
    ? await fetch(`http://127.0.0.1:${instance.port}/health`, { signal: AbortSignal.timeout(2500) })
      .then((res) => (res.ok ? res.json() : null)).catch(() => null)
    : null
  const { detectFfmpeg } = await import('../lib/film.js')
  const ffmpeg = await detectFfmpeg()
  console.log(JSON.stringify({
    stateDir, instance: instance ? { ...instance, token: instance.token ? '***' : undefined } : null,
    running: Boolean(health), health, ffmpeg,
  }, null, 2))
} else if (command === 'serve') {
  const service = new Service({ stateDir })
  try {
    await service.start({ port: args.port ? Number(args.port) : undefined })
  } catch (error) {
    if (error?.code === 'EADDRINUSE') await service.start({ port: 0 })
    else { console.error(`[kamente] ${error?.message ?? error}`); process.exit(1) }
  }
  console.log(`Kmedia 本地服务 ${service.origin}/ （只提供 API，界面在 DSH 面板里）`)
  console.log(`state ${stateDir}`)
  console.log(`output ${service.configStore.outputDir()}`)
  const shutdown = async () => { await service.stop(); process.exit(0) }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
} else {
  console.error(`unknown command: ${command}\nusage: kamente <serve|probe> [--port N] [--home DIR]`)
  process.exit(2)
}
