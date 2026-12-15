import { MODEL_CAPS } from './caps.js'

const sizeListFor = (kind) => Object.entries(MODEL_CAPS).filter(([, caps]) => caps.kind === kind)
  .map(([id, caps]) => `${id}: 预设 ${caps.sizes.map(([w, h]) => `${w}x${h}`).join(' / ')}${caps.customSize ? '（不是白名单，可另传任意 width/height）' : ''}`)
  .join('; ')

/** Tool results go to models and logs, so drop signed file URLs. */
function withoutSignedUrls(work) {
  if (!work) return work
  const clean = { ...work }
  delete clean.openUrl
  if (Array.isArray(work.files)) clean.files = work.files.map(({ url, downloadUrl, ...file }) => file)
  if (work.poster) clean.poster = { ...work.poster, url: undefined, downloadUrl: undefined }
  return clean
}

function failFrom(error) {
  return {
    ok: false, code: error?.code ?? 'internal', message: String(error?.message ?? error),
    ...(error?.field ? { field: error.field } : {}),
    ...(error?.allowed !== undefined && error.allowed !== null ? { allowed: error.allowed } : {}),
  }
}

const object = (properties, required = []) => ({ type: 'object', properties, required })

export function buildTools({ api, getConfig }) {
  const safe = (run) => async (args) => {
    try { return await run(args) } catch (error) { return failFrom(error) }
  }
  const string = (description) => ({ type: 'string', description })
  const integer = (description) => ({ type: 'integer', description })
  const boolean = (description) => ({ type: 'boolean', description })

  const image = {
    name: 'kamente_image',
    description: 'Generate or edit images with Seedream through the Kamente gateway. Name the size in one of two ways, never both: an official resolution tier (1K/2K/4K) plus aspect ratio, or an exact width/height. A named tier always wins; an exact pair is sent as submitted (1200×1200 stays 1200×1200) when no tier is named. Only a fixed-enum model is limited to its size list — on Seedream any pixel pair within 64–8192 works, so even though the presets show 1024² and 2048² you can ask for 1200×1200. When neither is given, the lowest tier is the default (the official minimum). Waits for the files and returns the workId plus the produced files with relative paths.',
    input: object({
        prompt: string('What to draw, or how to change the reference images'), model: string(`Seedream model id; defaults to the configured one. ${sizeListFor('image')}`),
        resolution: string('Official tier: 1K, 2K, 4K. A named tier wins over width/height; blank takes the lowest tier. `2k`/`2048` fold onto 2K'),
        ratio: string('Aspect ratio: 1:1, 4:3, 3:4, 16:9, 9:16, 3:2, 2:3 or 21:9'),
        width: integer('Exact width in pixels, sent as submitted; do not combine with resolution (a named tier wins)'),
        height: integer('Exact height in pixels, sent as submitted; do not combine with resolution (a named tier wins)'),
        format: string('png or jpeg (jpeg is not available on Seedream 5.0)'), count: integer('How many images, 1–6 on Seedream 5.5, 1–4 on 5.0; defaults to 1'),
        seed: integer('Reproducible seed; Seedream 5.5 only'), watermark: boolean('Visible watermark'),
        refs: { type: 'array', items: { type: 'string' }, description: 'Reference images: a workId, absolute path, http or data URL. Max 4 (1 on Seedream 5.0)' },
    }, ['prompt']),
    run: safe(async (args) => {
      const config = await getConfig()
      const { task } = await api.generate({
        kind: 'image', model: args.model ?? config.imageModel, prompt: args.prompt, resolution: args.resolution,
        ratio: args.ratio, width: args.width, height: args.height, format: args.format ?? 'png', count: args.count,
        watermark: args.watermark, seed: args.seed, refs: args.refs ?? [], source: 'chat',
      })
      const done = await api.waitTask(task.id, { timeoutMs: 360000 })
      if (done.phase !== 'done') return failFrom({ code: done.phase, message: done.error ?? '生成没有完成' })
      const { work } = await api.work(done.result.workId)
      return {
        ok: true, workId: work.id, files: work.files.map(({ rel, name, bytes }) => ({ rel, name, bytes })),
        width: work.params.width, height: work.params.height, count: work.files.length,
      }
    }),
  }

  const video = {
    name: 'kamente_video',
    description: 'Generate a video with Seedance through the Kamente gateway: text-to-video, or image-to-video from a first frame or first and last frames. Pick an official resolution tier and aspect ratio; duration follows the model range (4–30s on 2.5, 4–15s on 2.0). Without a tier, the lowest tier and shortest duration are the default (the official minimum: 480p, 4s). A width/height pair is mapped onto the nearest official band and ratio. Polls until the file is on disk, then returns the workId and relative file paths.',
    input: object({
        prompt: string('What happens in the video; include camera motion'), model: string(`Seedance model id; defaults to the configured one. ${sizeListFor('video')}`),
        resolution: string('Official tier: 480p, 720p, 1080p or 4K (both Seedance 2.5 and 2.0). A named tier wins; blank takes the lowest. `1080P`/`2160p` are accepted'),
        ratio: string('Aspect ratio: 16:9, 4:3, 1:1, 3:4, 9:16 or 21:9'),
        width: integer('Exact width in pixels; mapped onto the nearest official band and ratio (videos have no pixel field)'),
        height: integer('Exact height in pixels; mapped onto the nearest official band and ratio (videos have no pixel field)'),
        duration: integer('Seconds within the model range: 4–30 on Seedance 2.5, 4–15 on 2.0'), count: integer('How many clips, 1–4 on 2.5, 1–2 on 2.0; defaults to 1'),
        seed: integer('Reproducible seed; Seedance 2.5 only'), watermark: boolean('Visible watermark'),
        firstFrame: string('First frame: a workId, absolute path, or http/data URL'), lastFrame: string('Last frame; Seedance 2.5 and 2.0'),
    }, ['prompt']),
    run: safe(async (args) => {
      const config = await getConfig()
      const { task } = await api.generate({
        kind: 'video', model: args.model ?? config.videoModel, prompt: args.prompt, resolution: args.resolution,
        ratio: args.ratio, width: args.width, height: args.height, duration: args.duration, count: args.count,
        watermark: args.watermark, seed: args.seed, firstFrame: args.firstFrame, lastFrame: args.lastFrame, source: 'chat',
      })
      const done = await api.waitTask(task.id, { timeoutMs: 900000 })
      if (done.phase !== 'done') return failFrom({ code: done.phase, message: done.error ?? '生成没有完成' })
      const works = await Promise.all((done.result.workIds ?? [done.result.workId]).map((id) => api.work(id)))
      const first = works[0].work
      return {
        ok: true, workId: first.id, workIds: works.map((entry) => entry.work.id),
        files: works.map((entry) => entry.work.files[0]?.rel).filter(Boolean), width: first.params.width, height: first.params.height, durationSec: first.durationSec,
      }
    }),
  }

  const render = {
    name: 'kamente_render',
    description: 'Compose 1–10 existing video works into one film with ffmpeg: optional fade transitions, per-clip subtitles and background music. A single clip is allowed and means "edit that video" (trim, resize, subtitle, music). Returns the film workId and relative file path when the render finishes.',
    input: object({
        clips: { type: 'array', items: { type: 'object' }, description: 'Ordered clips: [{ workId, in?: seconds, out?: seconds }]' },
        transition: string('cut or fade; defaults to cut'), transitionSec: { type: 'number', description: '0.3, 0.5 or 1; used when transition is fade' },
        subtitle: { type: 'object', description: '{ enabled, fontSize: small|medium|large, texts: one string per clip }' },
        audio: { type: 'object', description: '{ music: absolute path or null, keepOriginal: boolean }' }, size: string('source, 1920x1080 or 1280x720'),
    }, ['clips']),
    run: safe(async (args) => {
      const { task } = await api.render({
        clips: args.clips, transition: args.transition, transitionSec: args.transitionSec, subtitle: args.subtitle, audio: args.audio, size: args.size,
      })
      const done = await api.waitTask(task.id, { timeoutMs: 600000 })
      if (done.phase !== 'done') return failFrom({ code: done.phase, message: done.error ?? '合成没有完成' })
      const { work } = await api.work(done.result.workId)
      return { ok: true, workId: work.id, files: work.files.map((file) => file.rel), durationSec: work.durationSec, width: work.params.width, height: work.params.height }
    }),
  }

  const works = {
    name: 'kamente_works',
    description: 'Browse what this plugin produced: list works (newest first, filterable by kind or prompt text), fetch one work by id, or get the latest one. Chat-generated and workspace-edited works share the same records.',
    input: object({
        action: string('list | get | latest'), id: string('Work id, for action=get'),
        kind: string('image | video | film, for action=list'), q: string('Keyword against the prompt, for action=list'),
        limit: integer('Page size, default 12'), cursor: string('nextCursor from a previous page'),
    }, ['action']),
    run: safe(async (args) => {
      if (args.action === 'get') return args.id ? { ok: true, work: withoutSignedUrls((await api.work(args.id)).work) } : failFrom({ code: 'invalid_params', message: '需要 id' })
      const page = await api.works({ kind: args.kind, q: args.q, limit: args.limit ?? 12, cursor: args.cursor })
      if (args.action === 'latest') return { ok: true, work: withoutSignedUrls(page.items[0]) ?? null }
      return { ok: true, items: page.items.map(withoutSignedUrls), nextCursor: page.nextCursor, total: page.total }
    }),
  }

  const task = {
    name: 'kamente_task',
    description: 'Inspect or cancel Kamente tasks: get one task with its progress and phase, list recent tasks, or cancel a running one.',
    input: object({
        action: string('get | list | cancel'), task_id: string('Required for get and cancel'),
        since: string('ISO timestamp or epoch ms; list only tasks updated after it'),
    }, ['action']),
    run: safe(async (args) => {
      if (args.action === 'get' || args.action === 'cancel') {
        if (!args.task_id) return failFrom({ code: 'invalid_params', message: '需要 task_id' })
        return { ok: true, task: (args.action === 'get' ? await api.task(args.task_id) : await api.cancel(args.task_id)).task }
      }
      const since = args.since ? Date.parse(args.since) || Number(args.since) || undefined : undefined
      return { ok: true, items: (await api.tasks(since)).items }
    }),
  }

  const save = {
    name: 'kamente_save',
    description: 'Download one file of a Kamente work, or any result URL, to a local path.',
    input: object({ workId: string('Work whose first file should be saved'), url: string('Result URL to download instead of a work'), path: string('Destination file path') }, ['path']),
    run: safe(async (args) => {
      if (args.url) return { ok: true, ...(await api.download(args.url, args.path)) }
      if (!args.workId) return failFrom({ code: 'invalid_params', message: '需要 workId 或 url' })
      const { work } = await api.work(args.workId)
      return { ok: true, ...(await api.download(`${api.baseUrl}${work.files[0].url}`, args.path)) }
    }),
  }

  const config = {
    name: 'kamente_config',
    description: 'Read or change the Kamente configuration: gateway URL, API key, default models, output directory, ffmpeg path and concurrency. Settings changed here are the same ones the workspace panel shows.',
    input: object({
        action: string('get | set'), baseURL: string('Gateway base URL, without /images/... or /contents/...'),
        apiKey: string('API key to store in the credential store'), clearApiKey: boolean('Remove the stored API key'),
        imageModel: { type: 'string' }, videoModel: { type: 'string' },
        outputDir: string('Absolute path, or a path relative to the state directory'), ffmpegPath: string('Empty means auto-detect'),
        maxConcurrent: integer('1–8 task slots'), defaultImageCount: { type: 'integer' }, defaultVideoCount: { type: 'integer' },
        watermark: { type: 'boolean' },
    }, ['action']),
    run: safe(async (args) => {
      if (args.action === 'get') {
        const data = await api.config()
        return { ok: true, config: data.config, key: data.key, outputDir: data.outputDir, models: Object.keys(MODEL_CAPS) }
      }
      const patch = { ...args }; delete patch.action
      const data = await api.setConfig(patch)
      return { ok: true, config: data.config, key: data.key }
    }),
  }

  return [image, video, render, works, task, save, config]
}

/** JSON Schema → the flat parameter map DSH's `defineTool` expects. */
export function toDshParameters(input) {
  const parameters = {}
  for (const [key, schema] of Object.entries(input.properties ?? {})) {
    const type = schema.type ?? 'string', entry = { type, description: schema.description ?? '' }
    if (type === 'object') entry.additionalProperties = true
    if (schema.items) {
      const itemType = schema.items.type ?? 'string'; entry.items = { type: itemType }
      if (itemType === 'object') entry.items.additionalProperties = true
    }
    if (input.required?.includes(key)) entry.required = true
    parameters[key] = entry
  }
  return parameters
}
