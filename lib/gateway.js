import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { capsOf } from './caps.js'
import { trimBase } from './config.js'
import { ensureDir } from './util.js'

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'expired'])

/** Greatest-common-divisor reduction → the aspect string the gateway expects. */
export function aspectOf(width, height) {
  let a = Math.abs(Math.round(width))
  let b = Math.abs(Math.round(height))
  if (!a || !b) return '1:1'
  while (b) {
    const t = b
    b = a % b
    a = t
  }
  return `${Math.round(width) / a}:${Math.round(height) / a}`
}

/** `1080` → `1080p`; unknown heights fall back to the closest band. */
export function resolutionOf(height) {
  const h = Number(height)
  if (h >= 1080) return '1080p'
  if (h >= 720) return '720p'
  return '480p'
}

export class GatewayError extends Error {
  constructor(message, { status = 0, body = null } = {}) {
    super(message)
    this.name = 'GatewayError'
    this.code = 'gateway_error'
    this.status = status
    this.body = body
  }
}

export class Gateway {
  /**
   * @param {object} deps
   * @param {() => object} deps.config   current config snapshot
   * @param {() => Promise<string>} deps.key  current API key
   */
  constructor({ config, key }) {
    this.config = config
    this.key = key
  }

  base() {
    // trimBase also drops a pasted endpoint path, so a config saved before that
    // normalisation existed still talks to the right URL.
    return trimBase(this.config().baseURL)
  }

  /** The dialect the endpoint speaks: Seedream relay or OpenAI Images. */
  protocol() {
    return this.config().protocol === 'openai' ? 'openai' : 'kamente'
  }

  /**
   * 本次调用实际使用的协议 —— 按所选模型自动匹配，设置页只负责选通道：
   *
   * - OpenAI 原生模型（gpt-image-* / dall-e-*）只会说 OpenAI 形状。即使通道
   *   配的是原厂地址（例如把 Kamente 网关自己的 /v1 当通道用），也按 OpenAI
   *   形状发请求，否则请求体（multipart 参考图、output_format）根本对不上。
   * - 其余模型跟随通道协议：OpenAI 通道下，中转网关用 OpenAI 形状服务原厂
   *   模型（caps 表 asOpenAICaps 的语义）；原厂通道下就是原厂形状。
   * - 能力表里没有的模型（手填的自定义 id）退回通道协议。
   */
  protocolFor(model) {
    const caps = capsOf(model)
    if (caps?.kind === 'image' && caps.protocol === 'openai') return 'openai'
    return this.protocol()
  }

  async call(pathname, { method = 'GET', body, timeoutMs = 120000, key } = {}) {
    const apiKeyValue = String(key ?? (await this.key()) ?? '').trim()
    if (!apiKeyValue) {
      throw new GatewayError('还没有配置 API Key（设置 → 通道 → API Key）', { status: 401 })
    }
    const url = `${this.base()}${pathname}`
    let res
    try {
      res = await fetch(url, {
        method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKeyValue}` },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new GatewayError(`连不上网关：${String(error?.message ?? error)}`, { status: 0 })
    }
    const raw = await res.text()
    let data
    try {
      data = raw ? JSON.parse(raw) : {}
    } catch {
      data = { raw }
    }
    if (!res.ok) {
      const detail = data?.error?.message ?? data?.message ?? raw.slice(0, 800)
      throw new GatewayError(`HTTP ${res.status}: ${detail}`, { status: res.status, body: data })
    }
    return data
  }

  /** POST /images/generations — synchronous; returns one item per image.
   *  The wire shape is matched per call: `protocolFor(model)` picks the OpenAI
   *  dialect for OpenAI-native models even when the channel is 原厂. */
  async generateImages({ model, prompt, width, height, format, count, seed, watermark, refs = [] }) {
    if (this.protocolFor(model) === 'openai') {
      return this.generateOpenAIImages({ model, prompt, width, height, format, count, watermark, refs })
    }
    const body = {
      model,
      prompt,
      response_format: 'url',
      size: `${width}x${height}`,
      n: count,
    }
    if (watermark !== undefined) body.watermark = Boolean(watermark)
    if (seed !== undefined && seed !== null && seed !== '') body.seed = Number(seed)
    if (format) body.output_format = format
    const images = refs.filter(Boolean)
    if (images.length === 1) body.image = images[0]
    else if (images.length > 1) body.image = images

    const data = await this.call('/images/generations', { method: 'POST', body, timeoutMs: 240000 })
    const items = Array.isArray(data?.data) ? data.data : []
    if (items.length === 0) throw new GatewayError('网关没有返回图片', { status: 0, body: data })
    return items.map((item) => ({
      url: item?.url ?? null,
      b64: item?.b64_json ?? null,
      revisedPrompt: item?.revised_prompt ?? null,
    }))
  }

  /**
   * OpenAI Images dialect.
   *
   * Differences from the relay shape that matter: sizes are a fixed enum the
   * caps table already mirrors; `n` is capped per model; gpt-image-* answers
   * base64 only and takes `output_format`, dall-e-3 is url-only and takes
   * `response_format`; reference images are not a JSON field but a multipart
   * upload to /images/edits.
   */
  async generateOpenAIImages({ model, prompt, width, height, format, count, watermark, refs = [] }) {
    const id = String(model ?? '').trim()
    if (!id) throw new GatewayError('没有指定图片模型', { status: 0 })
    const gpt = /^gpt-image/i.test(id)
    const size = `${Number(width)}x${Number(height)}`
    const n = Math.max(1, Number(count) || 1)
    const text = String(prompt ?? '').trim()
    if (!text) throw new GatewayError('提示词不能为空', { status: 0 })
    // `watermark` is not an OpenAI field, but a relay serving Seedream still
    // understands it — only send it for models that declare the capability.
    const sendsWatermark = watermark !== undefined && watermark !== null && capsOf(id)?.watermark === true

    const images = refs.filter(Boolean)
    let data
    if (images.length === 0) {
      const body = { model: id, prompt: text, size, n }
      if (gpt && format) body.output_format = format
      if (sendsWatermark) body.watermark = Boolean(watermark)
      // Only dall-e-* wants a URL back and rejects nothing else; anything else
      // (an OpenAI-compatible relay serving Seedream, for example) gets the
      // minimal body — extra fields are the usual cause of a 400.
      if (/^dall-e/i.test(id)) body.response_format = 'url'
      data = await this.call('/images/generations', { method: 'POST', body, timeoutMs: 300000 })
    } else {
      const form = new FormData()
      form.append('model', id)
      form.append('prompt', text)
      form.append('size', size)
      form.append('n', String(n))
      if (gpt && format) form.append('output_format', format)
      if (sendsWatermark) form.append('watermark', String(Boolean(watermark)))
      if (/^dall-e/i.test(id)) form.append('response_format', 'url')
      for (const [index, ref] of images.entries()) {
        const part = await this.toImageBlob(ref, index)
        // gpt-image-1 takes several files under `image[]`; a lone file as `image`.
        form.append(images.length > 1 ? 'image[]' : 'image', part.blob, part.name)
      }
      data = await this.callMultipart('/images/edits', form, { timeoutMs: 300000 })
    }

    const items = Array.isArray(data?.data) ? data.data : []
    if (items.length === 0) throw new GatewayError('接口没有返回图片', { status: 0, body: data })
    return items.map((item) => ({
      url: item?.url ?? null,
      b64: item?.b64_json ?? null,
      revisedPrompt: item?.revised_prompt ?? null,
    }))
  }

  /** A resolved reference (data URL or http URL) as an upload part. */
  async toImageBlob(ref, index) {
    const value = String(ref ?? '')
    let mime = 'image/png'
    let buf
    const inline = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(value)
    if (inline) {
      mime = inline[1] || 'image/png'
      buf = inline[2] ? Buffer.from(inline[3], 'base64') : Buffer.from(decodeURIComponent(inline[3]), 'binary')
    } else if (/^https?:/i.test(value)) {
      let res
      try {
        res = await fetch(value, { signal: AbortSignal.timeout(120000) })
      } catch (error) {
        throw new GatewayError(`读不了参考图：${String(error?.message ?? error)}`, { status: 0 })
      }
      if (!res.ok) throw new GatewayError(`读不了参考图：HTTP ${res.status}`, { status: res.status })
      mime = String(res.headers.get('content-type') ?? 'image/png').split(';')[0] || 'image/png'
      buf = Buffer.from(await res.arrayBuffer())
    } else {
      throw new GatewayError(`参考图既不是 data URL 也不是 http 地址：${value.slice(0, 80)}`, { status: 0 })
    }
    if (!buf.length) throw new GatewayError('参考图是空文件', { status: 0 })
    const ext = /jpe?g/i.test(mime) ? 'jpg' : /webp/i.test(mime) ? 'webp' : 'png'
    return { blob: new Blob([buf], { type: mime }), name: `ref-${index + 1}.${ext}`, mime, bytes: buf.length }
  }

  /** POST with a FormData body; fetch sets the multipart boundary itself. */
  async callMultipart(pathname, form, { timeoutMs = 300000 } = {}) {
    const apiKeyValue = String((await this.key()) ?? '').trim()
    if (!apiKeyValue) {
      throw new GatewayError('还没有配置 API Key（设置 → 通道 → API Key）', { status: 401 })
    }
    let res
    try {
      res = await fetch(`${this.base()}${pathname}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKeyValue}` },
        body: form,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (error) {
      throw new GatewayError(`连不上接口：${String(error?.message ?? error)}`, { status: 0 })
    }
    const raw = await res.text()
    let data
    try {
      data = raw ? JSON.parse(raw) : {}
    } catch {
      data = { raw }
    }
    if (!res.ok) {
      const detail = data?.error?.message ?? data?.message ?? raw.slice(0, 800)
      throw new GatewayError(`HTTP ${res.status}: ${detail}`, { status: res.status, body: data })
    }
    return data
  }

  videoParams({ width, height, duration, seed, watermark }) {
    const params = {
      ratio: aspectOf(width, height),
      resolution: resolutionOf(height),
      duration: Number(duration),
    }
    if (seed !== undefined && seed !== null && seed !== '') params.seed = Number(seed)
    if (watermark !== undefined) params.watermark = Boolean(watermark)
    return params
  }

  /** POST /contents/generations/tasks — returns the gateway task id. */
  async createVideo({ model, prompt, width, height, duration, seed, watermark, firstFrame, lastFrame, paramStyle }) {
    const style = paramStyle === 'prompt' ? 'prompt' : 'top'
    const params = this.videoParams({ width, height, duration, seed, watermark })
    let text = String(prompt ?? '').trim()
    if (!text) throw new GatewayError('提示词不能为空', { status: 0 })
    if (style === 'prompt') {
      const flags = []
      if (params.ratio) flags.push(`--ratio ${params.ratio}`)
      if (params.duration) flags.push(`--duration ${params.duration}`)
      if (params.resolution) flags.push(`--resolution ${params.resolution}`)
      if (params.seed !== undefined) flags.push(`--seed ${params.seed}`)
      if (params.watermark !== undefined) flags.push(`--watermark ${params.watermark}`)
      if (flags.length) text = `${text} ${flags.join(' ')}`
    }

    const content = [{ type: 'text', text }]
    if (firstFrame) content.push({ type: 'image_url', image_url: { url: firstFrame } })
    if (lastFrame) content.push({ type: 'image_url', image_url: { url: lastFrame }, role: 'last_frame' })

    const body = { model, content }
    if (style === 'top') {
      if (params.ratio) body.ratio = params.ratio
      body.duration = params.duration
      if (params.resolution) body.resolution = params.resolution
      if (params.seed !== undefined) body.seed = params.seed
      if (params.watermark !== undefined) body.watermark = params.watermark
    }

    const data = await this.call('/contents/generations/tasks', { method: 'POST', body, timeoutMs: 60000 })
    const id = data?.id ?? data?.task_id
    if (!id) throw new GatewayError('网关没有返回任务 id', { status: 0, body: data })
    return { id, status: data?.status ?? 'queued', raw: data }
  }

  taskView(data) {
    const content = data?.content ?? data?.data?.content
    return {
      id: data?.id ?? data?.task_id,
      status: String(data?.status ?? 'unknown'),
      videoUrl: content?.video_url ?? data?.video_url ?? data?.data?.url ?? null,
      error: data?.error?.message ?? data?.error ?? (typeof data?.failure_reason === 'string' ? data.failure_reason : null),
      durationSec: Number(content?.duration ?? data?.duration ?? 0) || null,
      raw: data,
    }
  }

  async getTask(id) {
    return this.taskView(await this.call(`/contents/generations/tasks/${encodeURIComponent(id)}`, { timeoutMs: 30000 }))
  }

  async cancelTask(id) {
    const encoded = encodeURIComponent(id)
    try {
      return this.taskView(await this.call(`/contents/generations/tasks/${encoded}/cancel`, { method: 'POST', body: {} }))
    } catch {
      return this.taskView(await this.call(`/contents/generations/tasks/${encoded}`, { method: 'DELETE' }))
    }
  }

  async listTasks({ status, pageSize = 10 } = {}) {
    const query = new URLSearchParams({ page_size: String(pageSize) })
    if (status) query.set('status', status)
    const data = await this.call(`/contents/generations/tasks?${query}`, { timeoutMs: 30000 })
    const items = data?.items ?? data?.data ?? []
    return items.map((item) => ({ ...this.taskView(item), model: item.model ?? null }))
  }

  /** GET /models — optional; a gateway that lacks it simply returns null. */
  async listModels() {
    try {
      const data = await this.call('/models', { timeoutMs: 15000 })
      const items = data?.data ?? data?.models ?? []
      const ids = items
        .map((item) => (typeof item === 'string' ? item : item?.id))
        .filter((id) => typeof id === 'string' && id.trim())
      return ids.length ? ids : null
    } catch {
      return null
    }
  }

  async probe({ baseURL, key } = {}) {
    const apiKeyValue = String(key ?? (await this.key()) ?? '').trim()
    if (!apiKeyValue) return { ok: false, status: 0, message: '还没有配置 API Key' }
    const base = trimBase(baseURL ?? this.base())
    // OpenAI has no task list to poke; /models is the cheapest authenticated GET.
    const pathname = this.protocol() === 'openai' ? '/models' : '/contents/generations/tasks?page_size=1'
    try {
      const res = await fetch(`${base}${pathname}`, {
        headers: { Authorization: `Bearer ${apiKeyValue}` },
        signal: AbortSignal.timeout(15000),
      })
      const raw = await res.text()
      if (!res.ok) return { ok: false, status: res.status, message: `HTTP ${res.status}: ${raw.slice(0, 300)}` }
      return { ok: true, status: res.status, message: '网关已响应' }
    } catch (error) {
      return { ok: false, status: 0, message: String(error?.message ?? error) }
    }
  }

  /** Download a result URL to `dest`; returns byte length. */
  async download(url, dest) {
    let res
    try {
      res = await fetch(url, { signal: AbortSignal.timeout(300000) })
    } catch (error) {
      throw new GatewayError(`下载失败：${String(error?.message ?? error)}`, { status: 0 })
    }
    if (!res.ok) throw new GatewayError(`下载失败：HTTP ${res.status}`, { status: res.status })
    await ensureDir(path.dirname(dest))
    const buf = Buffer.from(await res.arrayBuffer())
    if (buf.length === 0) throw new GatewayError('下载到 0 字节', { status: 0 })
    await writeFile(dest, buf)
    return buf.length
  }
}

export { TERMINAL }
