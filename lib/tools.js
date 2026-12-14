/**
 * Tool definitions (DEV-SPEC M11). `index.js` wraps these for DSH's `defineTool`;
 * every tool delegates to the local service, so no business logic lives in a tool
 * body and the panel sees the same queue and the same works index.
 */
import { MODEL_CAPS } from './caps.js'

function sizeListFor(kind) {
  return Object.entries(MODEL_CAPS)
    .filter(([, caps]) => caps.kind === kind)
    .map(([id, caps]) => `${id}: ${caps.sizes.map(([w, h]) => `${w}x${h}`).join(' / ')}`)
    .join('; ')
}

/**
 * A work as a tool result may carry it.
 *
 * `store.decorate()` signs every file URL with the service's write token
 * (`?t=…`) because the panel's `<img>`/`<video>` cannot send a header. A tool
 * result is different: it is copied into the model's context and often into a
 * log, so the credential must not travel with it. The relative paths stay, which
 * is what `kamente_save` and the user actually need.
 */
function withoutSignedUrls(work) {
  if (!work) return work
  const clean = { ...work }
  delete clean.openUrl
  if (Array.isArray(work.files)) {
    clean.files = work.files.map(({ url, downloadUrl, ...file }) => file)
  }
  if (work.poster) clean.poster = { ...work.poster, url: undefined, downloadUrl: undefined }
  return clean
}

function failFrom(error) {
  return {
    ok: false,
    code: error?.code ?? 'internal',
    message: String(error?.message ?? error),
    ...(error?.field ? { field: error.field } : {}),
    ...(error?.allowed !== undefined && error.allowed !== null ? { allowed: error.allowed } : {}),
  }
}

export function buildTools({ api, getConfig }) {
  return [
    {
      name: 'kamente_image',
      description:
        'Generate or edit images with Seedream through the Kamente gateway. Name the size in one of two ways, never both: an official resolution tier (1K/2K/4K) plus aspect ratio, or an exact width/height. A named tier always wins; an exact pair is sent as submitted (1200×1200 stays 1200×1200) when no tier is named. When neither is given, the lowest tier is the default, meaning the model\'s official minimum (1K on Seedream 5.5). width/height remain supported for fixed-size models, and every call is resolved against the model capability table. Waits for the files and returns the workId plus the produced files with paths relative to the output directory.',
      input: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What to draw, or how to change the reference images' },
          model: { type: 'string', description: `Seedream model id; defaults to the configured one. ${sizeListFor('image')}` },
          resolution: {
            type: 'string',
            description:
              'Official tier: 1K, 2K or 4K. A named tier always wins over width/height; omitted or blank takes the official lowest tier (1K). `2k`/`2048` are accepted and folded onto 2K',
          },
          ratio: { type: 'string', description: 'Aspect ratio: 1:1, 4:3, 3:4, 16:9, 9:16, 3:2, 2:3 or 21:9' },
          width: {
            type: 'integer',
            description: 'Exact width in pixels, sent as submitted — pass the size the user asked for (e.g. 1200) and do not also pass resolution. A named resolution tier wins over this pair',
          },
          height: {
            type: 'integer',
            description: 'Exact height in pixels, sent as submitted — pass the size the user asked for (e.g. 1200) and do not also pass resolution. A named resolution tier wins over this pair',
          },
          format: { type: 'string', description: 'png or jpeg (jpeg is not available on Seedream 5.0)' },
          count: { type: 'integer', description: 'How many images, 1–6 on Seedream 5.5, 1–4 on 5.0; defaults to 1' },
          seed: { type: 'integer', description: 'Reproducible seed; Seedream 5.5 only' },
          watermark: { type: 'boolean', description: 'Visible watermark' },
          refs: {
            type: 'array',
            items: { type: 'string' },
            description: 'Reference images: a workId, an absolute path, or an http/data URL. Max 4 (1 on Seedream 5.0)',
          },
        },
        required: ['prompt'],
      },
      async run(args) {
        try {
          const config = await getConfig()
          const payload = {
            kind: 'image',
            model: args.model ?? config.imageModel,
            prompt: args.prompt,
            resolution: args.resolution,
            ratio: args.ratio,
            width: args.width,
            height: args.height,
            format: args.format ?? 'png',
            count: args.count,
            watermark: args.watermark,
            seed: args.seed,
            refs: args.refs ?? [],
            source: 'chat',
          }
          const { task } = await api.generate(payload)
          const done = await api.waitTask(task.id, { timeoutMs: 360000 })
          if (done.phase !== 'done') return failFrom({ code: done.phase, message: done.error ?? '生成没有完成' })
          const { work } = await api.work(done.result.workId)
          return {
            ok: true,
            workId: work.id,
            files: work.files.map((file) => ({ rel: file.rel, name: file.name, bytes: file.bytes })),
            width: work.params.width,
            height: work.params.height,
            count: work.files.length,
          }
        } catch (error) {
          return failFrom(error)
        }
      },
    },
    {
      name: 'kamente_video',
      description:
        'Generate a video with Seedance through the Kamente gateway: text-to-video, or image-to-video from a first frame (Seedance 2.5 also takes a last frame). Pick an official resolution tier and aspect ratio; duration follows the model range (5–10s on 2.5, 5s on 2.0). Without a tier, the lowest tier and shortest duration are the default, meaning the model\'s official minimum (480p, 5s). A width/height pair is mapped onto the nearest official band and ratio. Polls until the file is on disk, then returns the workId and the file path relative to the output directory.',
      input: {
        type: 'object',
        properties: {
          prompt: { type: 'string', description: 'What happens in the video; include camera motion' },
          model: { type: 'string', description: `Seedance model id; defaults to the configured one. ${sizeListFor('video')}` },
          resolution: {
            type: 'string',
            description:
              'Official tier: 480p, 720p, 1080p or 4K (2.5); 480p/720p/1080p on 2.0. A named tier always wins over width/height; omitted or blank takes the official lowest tier (480p); `1080P`/`2160p` are accepted and folded onto 1080p/4K',
          },
          ratio: { type: 'string', description: 'Aspect ratio: 16:9, 4:3, 1:1, 3:4, 9:16 or 21:9' },
          width: { type: 'integer', description: 'Exact width in pixels; mapped onto the nearest official band and ratio — videos have no pixel field' },
          height: { type: 'integer', description: 'Exact height in pixels; mapped onto the nearest official band and ratio — videos have no pixel field' },
          duration: { type: 'integer', description: 'Seconds, within the model range: 5–10 on Seedance 2.5 (step 1), 5 on 2.0' },
          count: { type: 'integer', description: 'How many clips, 1–4 on 2.5, 1–2 on 2.0; defaults to 1' },
          seed: { type: 'integer', description: 'Reproducible seed; Seedance 2.5 only' },
          watermark: { type: 'boolean', description: 'Visible watermark' },
          firstFrame: { type: 'string', description: 'First frame: a workId, absolute path, or http/data URL' },
          lastFrame: { type: 'string', description: 'Last frame; Seedance 2.5 only' },
        },
        required: ['prompt'],
      },
      async run(args) {
        try {
          const config = await getConfig()
          const payload = {
            kind: 'video',
            model: args.model ?? config.videoModel,
            prompt: args.prompt,
            resolution: args.resolution,
            ratio: args.ratio,
            width: args.width,
            height: args.height,
            duration: args.duration,
            count: args.count,
            watermark: args.watermark,
            seed: args.seed,
            firstFrame: args.firstFrame,
            lastFrame: args.lastFrame,
            source: 'chat',
          }
          const { task } = await api.generate(payload)
          const done = await api.waitTask(task.id, { timeoutMs: 900000 })
          if (done.phase !== 'done') return failFrom({ code: done.phase, message: done.error ?? '生成没有完成' })
          const works = await Promise.all((done.result.workIds ?? [done.result.workId]).map((id) => api.work(id)))
          const first = works[0].work
          return {
            ok: true,
            workId: first.id,
            workIds: works.map((entry) => entry.work.id),
            files: works.map((entry) => entry.work.files[0]?.rel).filter(Boolean),
            width: first.params.width,
            height: first.params.height,
            durationSec: first.durationSec,
          }
        } catch (error) {
          return failFrom(error)
        }
      },
    },
    {
      name: 'kamente_render',
      description:
        'Compose 1–10 existing video works into one film with ffmpeg: optional fade transitions, per-clip subtitles and background music. A single clip is allowed and means "edit that video" (trim, resize, subtitle, music). Returns the film workId and the file path relative to the output directory when the render finishes.',
      input: {
        type: 'object',
        properties: {
          clips: {
            type: 'array',
            items: { type: 'object' },
            description: 'Ordered clips: [{ workId, in?: seconds, out?: seconds }]',
          },
          transition: { type: 'string', description: 'cut or fade; defaults to cut' },
          transitionSec: { type: 'number', description: '0.3, 0.5 or 1; used when transition is fade' },
          subtitle: {
            type: 'object',
            description: '{ enabled, fontSize: small|medium|large, texts: one string per clip (empty = no subtitle) }',
          },
          audio: { type: 'object', description: '{ music: absolute path or null, keepOriginal: boolean }' },
          size: { type: 'string', description: 'source, 1920x1080 or 1280x720' },
        },
        required: ['clips'],
      },
      async run(args) {
        try {
          const { task } = await api.render({
            clips: args.clips,
            transition: args.transition,
            transitionSec: args.transitionSec,
            subtitle: args.subtitle,
            audio: args.audio,
            size: args.size,
          })
          const done = await api.waitTask(task.id, { timeoutMs: 600000 })
          if (done.phase !== 'done') return failFrom({ code: done.phase, message: done.error ?? '合成没有完成' })
          const { work } = await api.work(done.result.workId)
          return {
            ok: true,
            workId: work.id,
            files: work.files.map((file) => file.rel),
            durationSec: work.durationSec,
            width: work.params.width,
            height: work.params.height,
          }
        } catch (error) {
          return failFrom(error)
        }
      },
    },
    {
      name: 'kamente_works',
      description:
        'Browse what this plugin produced: list works (newest first, filterable by kind or prompt text), fetch one work by id, or get the latest one. Works generated in the chat and edited in the workspace are the same records.',
      input: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'list | get | latest' },
          id: { type: 'string', description: 'Work id, for action=get' },
          kind: { type: 'string', description: 'image | video | film, for action=list' },
          q: { type: 'string', description: 'Keyword against the prompt, for action=list' },
          limit: { type: 'integer', description: 'Page size, default 12' },
          cursor: { type: 'string', description: 'nextCursor from a previous page' },
        },
        required: ['action'],
      },
      async run(args) {
        try {
          if (args.action === 'get') {
            if (!args.id) return failFrom({ code: 'invalid_params', message: '需要 id' })
            const { work } = await api.work(args.id)
            return { ok: true, work: withoutSignedUrls(work) }
          }
          const page = await api.works({ kind: args.kind, q: args.q, limit: args.limit ?? 12, cursor: args.cursor })
          if (args.action === 'latest') {
            return { ok: true, work: withoutSignedUrls(page.items[0]) ?? null }
          }
          return {
            ok: true,
            items: page.items.map((item) => withoutSignedUrls(item)),
            nextCursor: page.nextCursor,
            total: page.total,
          }
        } catch (error) {
          return failFrom(error)
        }
      },
    },
    {
      name: 'kamente_task',
      description:
        'Inspect or cancel Kamente tasks: get one task with its progress and phase, list recent tasks, or cancel a running one.',
      input: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'get | list | cancel' },
          task_id: { type: 'string', description: 'Required for get and cancel' },
          since: { type: 'string', description: 'ISO timestamp or epoch ms; list only tasks updated after it' },
        },
        required: ['action'],
      },
      async run(args) {
        try {
          if (args.action === 'get') {
            if (!args.task_id) return failFrom({ code: 'invalid_params', message: '需要 task_id' })
            return { ok: true, task: (await api.task(args.task_id)).task }
          }
          if (args.action === 'cancel') {
            if (!args.task_id) return failFrom({ code: 'invalid_params', message: '需要 task_id' })
            return { ok: true, task: (await api.cancel(args.task_id)).task }
          }
          const since = args.since ? Date.parse(args.since) || Number(args.since) || undefined : undefined
          return { ok: true, items: (await api.tasks(since)).items }
        } catch (error) {
          return failFrom(error)
        }
      },
    },
    {
      name: 'kamente_save',
      description: 'Download one file of a Kamente work, or any result URL, to a local path.',
      input: {
        type: 'object',
        properties: {
          workId: { type: 'string', description: 'Work whose first file should be saved' },
          url: { type: 'string', description: 'Result URL to download instead of a work' },
          path: { type: 'string', description: 'Destination file path' },
        },
        required: ['path'],
      },
      async run(args) {
        try {
          if (args.url) {
            const saved = await api.download(args.url, args.path)
            return { ok: true, ...saved }
          }
          if (!args.workId) return failFrom({ code: 'invalid_params', message: '需要 workId 或 url' })
          const { work } = await api.work(args.workId)
          const saved = await api.download(`${api.baseUrl}${work.files[0].url}`, args.path)
          return { ok: true, ...saved }
        } catch (error) {
          return failFrom(error)
        }
      },
    },
    {
      name: 'kamente_config',
      description:
        'Read or change the Kamente configuration: gateway URL, API key, default models, output directory, ffmpeg path and concurrency. Settings changed here are the same ones the workspace panel shows.',
      input: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'get | set' },
          baseURL: { type: 'string', description: 'Gateway base URL, without /images/... or /contents/...' },
          apiKey: { type: 'string', description: 'API key to store in the credential store' },
          clearApiKey: { type: 'boolean', description: 'Remove the stored API key' },
          imageModel: { type: 'string' },
          videoModel: { type: 'string' },
          outputDir: { type: 'string', description: 'Absolute path, or a path relative to the state directory' },
          ffmpegPath: { type: 'string', description: 'Empty means auto-detect' },
          maxConcurrent: { type: 'integer', description: '1–8 task slots' },
          defaultImageCount: { type: 'integer' },
          defaultVideoCount: { type: 'integer' },
          watermark: { type: 'boolean' },
        },
        required: ['action'],
      },
      async run(args) {
        try {
          if (args.action === 'get') {
            const data = await api.config()
            return {
              ok: true,
              config: data.config,
              key: data.key,
              outputDir: data.outputDir,
              models: Object.keys(MODEL_CAPS),
            }
          }
          const patch = { ...args }
          delete patch.action
          const data = await api.setConfig(patch)
          return { ok: true, config: data.config, key: data.key }
        } catch (error) {
          return failFrom(error)
        }
      },
    },
  ]
}

/**
 * JSON Schema → the flat parameter map DSH's `defineTool` expects.
 * DSH's schema compiler rejects any object node whose `additionalProperties`
 * is not stated as an explicit boolean, so every object node (and object item
 * schema) is emitted open, matching these loose `{ workId, in, out }`-style args.
 */
export function toDshParameters(input) {
  const parameters = {}
  for (const [key, schema] of Object.entries(input.properties ?? {})) {
    const type = schema.type ?? 'string'
    const entry = { type, description: schema.description ?? '' }
    if (type === 'object') entry.additionalProperties = true
    if (schema.items) {
      const itemType = schema.items.type ?? 'string'
      entry.items = { type: itemType }
      if (itemType === 'object') entry.items.additionalProperties = true
    }
    if (Array.isArray(input.required) && input.required.includes(key)) entry.required = true
    parameters[key] = entry
  }
  return parameters
}
