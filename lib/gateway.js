import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { capsOf } from './caps.js'
import { trimBase } from './config.js'
import { ensureDir } from './util.js'

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'expired'])

export function aspectOf(width, height) {
  let [a, b] = [Math.abs(Math.round(width)), Math.abs(Math.round(height))]; if (!a || !b) return '1:1'
  while (b) [a, b] = [b, a % b]
  return `${Math.round(width) / a}:${Math.round(height) / a}`
}

export const resolutionOf = (height) => { const h = Number(height); return h >= 1080 ? '1080p' : h >= 720 ? '720p' : '480p' }

export class GatewayError extends Error {
  constructor(message, { status = 0, body = null } = {}) {
    super(message); Object.assign(this, { name: 'GatewayError', code: 'gateway_error', status, body })
  }
}

function imageItems(data, message) {
  const items = Array.isArray(data?.data) ? data.data : []
  if (!items.length) throw new GatewayError(message, { status: 0, body: data })
  return items.map((item) => ({ url: item?.url ?? null, b64: item?.b64_json ?? null, revisedPrompt: item?.revised_prompt ?? null }))
}

export class Gateway {
  constructor({ config, key }) {
    this.config = config; this.key = key
  }
  base() { return trimBase(this.config().baseURL) }
  protocol() { return this.config().protocol === 'openai' ? 'openai' : 'kamente' }

  /** OpenAI-native image models always use the OpenAI shape, whatever the channel. */
  protocolFor(model) {
    const caps = capsOf(model)
    return caps?.kind === 'image' && caps.protocol === 'openai' ? 'openai' : this.protocol()
  }

  async request(url, init, key, label = '网关') {
    const apiKey = String(key ?? (await this.key()) ?? '').trim()
    if (!apiKey) throw new GatewayError('还没有配置 API Key（设置 → 通道 → API Key）', { status: 401 })
    let res
    try {
      res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${apiKey}` } })
    } catch (error) {
      throw new GatewayError(`连不上${label}：${String(error?.message ?? error)}`, { status: 0 })
    }
    const raw = await res.text()
    let data
    try { data = raw ? JSON.parse(raw) : {} } catch { data = { raw } }
    if (!res.ok) {
      const detail = data?.error?.message ?? data?.message ?? raw.slice(0, 800)
      throw new GatewayError(`HTTP ${res.status}: ${detail}`, { status: res.status, body: data })
    }
    return data
  }

  call(pathname, { method = 'GET', body, timeoutMs = 120000, key } = {}) {
    const headers = { 'Content-Type': 'application/json' }
    return this.request(`${this.base()}${pathname}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }, key)
  }

  async generateImages({ model, prompt, width, height, format, count, seed, watermark, refs = [] }) {
    if (this.protocolFor(model) === 'openai') return this.generateOpenAIImages({ model, prompt, width, height, format, count, watermark, refs })
    const body = { model, prompt, response_format: 'url', size: `${width}x${height}`, n: count }
    if (watermark !== undefined) body.watermark = Boolean(watermark)
    if (seed !== undefined && seed !== null && seed !== '') body.seed = Number(seed)
    if (format) body.output_format = format
    const images = refs.filter(Boolean)
    if (images.length) body.image = images.length === 1 ? images[0] : images
    const data = await this.call('/images/generations', { method: 'POST', body, timeoutMs: 240000 })
    return imageItems(data, '网关没有返回图片')
  }

  async generateOpenAIImages({ model, prompt, width, height, format, count, watermark, refs = [] }) {
    const id = String(model ?? '').trim()
    if (!id) throw new GatewayError('没有指定图片模型', { status: 0 })
    const gpt = /^gpt-image/i.test(id)
    const dalle = /^dall-e/i.test(id)
    const text = String(prompt ?? '').trim()
    if (!text) throw new GatewayError('提示词不能为空', { status: 0 })
    const sendsWatermark = watermark !== undefined && watermark !== null && capsOf(id)?.watermark === true
    const fields = { model: id, prompt: text, size: `${Number(width)}x${Number(height)}`, n: String(Math.max(1, Number(count) || 1)) }
    if (gpt && format) fields.output_format = format
    if (sendsWatermark) fields.watermark = String(Boolean(watermark))
    if (dalle) fields.response_format = 'url'

    const images = refs.filter(Boolean)
    let data
    if (!images.length) {
      const body = { ...fields, n: Math.max(1, Number(count) || 1) }
      if (body.watermark !== undefined) body.watermark = Boolean(watermark)
      data = await this.call('/images/generations', { method: 'POST', body, timeoutMs: 300000 })
    } else {
      const form = new FormData()
      for (const [name, value] of Object.entries(fields)) form.append(name, value)
      for (const [index, ref] of images.entries()) {
        const part = await this.toImageBlob(ref, index)
        form.append(images.length > 1 ? 'image[]' : 'image', part.blob, part.name)
      }
      data = await this.callMultipart('/images/edits', form, { timeoutMs: 300000 })
    }
    return imageItems(data, '接口没有返回图片')
  }

  async toImageBlob(ref, index) {
    const value = String(ref ?? '')
    let mime = 'image/png'
    let buf
    const inline = /^data:([^;,]*)(;base64)?,([\s\S]*)$/i.exec(value)
    if (inline) {
      mime = inline[1] || 'image/png'
      buf = inline[2] ? Buffer.from(inline[3], 'base64') : Buffer.from(decodeURIComponent(inline[3]), 'binary')
    } else if (/^https?:/i.test(value)) {
      const res = await fetch(value, { signal: AbortSignal.timeout(120000) }).catch((error) => {
        throw new GatewayError(`读不了参考图：${String(error?.message ?? error)}`, { status: 0 })
      })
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

  callMultipart(pathname, form, { timeoutMs = 300000 } = {}) {
    return this.request(`${this.base()}${pathname}`, { method: 'POST', body: form, signal: AbortSignal.timeout(timeoutMs) }, undefined, '接口')
  }

  videoParams({ width, height, resolution, ratio, duration, seed, watermark }) {
    const params = { ratio: ratio || aspectOf(width, height), resolution: resolution || resolutionOf(height), duration: Number(duration) }
    if (seed !== undefined && seed !== null && seed !== '') params.seed = Number(seed)
    if (watermark !== undefined) params.watermark = Boolean(watermark)
    return params
  }

  async createVideo({ model, prompt, width, height, resolution, ratio, duration, seed, watermark, firstFrame, lastFrame }) {
    const params = this.videoParams({ width, height, resolution, ratio, duration, seed, watermark })
    const text = String(prompt ?? '').trim(); if (!text) throw new GatewayError('提示词不能为空', { status: 0 })
    const content = [{ type: 'text', text }]
    if (firstFrame) content.push({ type: 'image_url', image_url: { url: firstFrame } })
    if (lastFrame) content.push({ type: 'image_url', image_url: { url: lastFrame }, role: 'last_frame' })
    const body = { model, content, duration: params.duration }
    if (params.ratio) body.ratio = params.ratio
    if (params.resolution) body.resolution = params.resolution
    if (params.seed !== undefined) body.seed = params.seed
    if (params.watermark !== undefined) body.watermark = params.watermark
    const data = await this.call('/contents/generations/tasks', { method: 'POST', body, timeoutMs: 60000 })
    const id = data?.id ?? data?.task_id
    if (!id) throw new GatewayError('网关没有返回任务 id', { status: 0, body: data })
    return { id, status: data?.status ?? 'queued', raw: data }
  }

  taskView(data) {
    const content = data?.content ?? data?.data?.content
    return {
      id: data?.id ?? data?.task_id, status: String(data?.status ?? 'unknown'),
      videoUrl: content?.video_url ?? data?.video_url ?? data?.data?.url ?? null,
      error: data?.error?.message ?? data?.error ?? (typeof data?.failure_reason === 'string' ? data.failure_reason : null),
      durationSec: Number(content?.duration ?? data?.duration ?? 0) || null, raw: data,
    }
  }

  async getTask(id) { return this.taskView(await this.call(`/contents/generations/tasks/${encodeURIComponent(id)}`, { timeoutMs: 30000 })) }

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
    return (data?.items ?? data?.data ?? []).map((item) => ({ ...this.taskView(item), model: item.model ?? null }))
  }

  async listModels() {
    try {
      const data = await this.call('/models', { timeoutMs: 15000 })
      const ids = (data?.data ?? data?.models ?? []).map((item) => (typeof item === 'string' ? item : item?.id))
        .filter((id) => typeof id === 'string' && id.trim())
      return ids.length ? ids : null
    } catch {
      return null
    }
  }

  async probe({ baseURL, key } = {}) {
    const apiKey = String(key ?? (await this.key()) ?? '').trim()
    if (!apiKey) return { ok: false, status: 0, message: '还没有配置 API Key' }
    const base = trimBase(baseURL ?? this.base())
    const pathname = this.protocol() === 'openai' ? '/models' : '/contents/generations/tasks?page_size=1'
    try {
      const res = await fetch(`${base}${pathname}`, { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15000) })
      const raw = await res.text()
      return res.ok
        ? { ok: true, status: res.status, message: '网关已响应' }
        : { ok: false, status: res.status, message: `HTTP ${res.status}: ${raw.slice(0, 300)}` }
    } catch (error) {
      return { ok: false, status: 0, message: String(error?.message ?? error) }
    }
  }

  async download(url, dest) {
    const res = await fetch(url, { signal: AbortSignal.timeout(300000) }).catch((error) => {
      throw new GatewayError(`下载失败：${String(error?.message ?? error)}`, { status: 0 })
    })
    if (!res.ok) throw new GatewayError(`下载失败：HTTP ${res.status}`, { status: res.status })
    await ensureDir(path.dirname(dest))
    const buf = Buffer.from(await res.arrayBuffer())
    if (!buf.length) throw new GatewayError('下载到 0 字节', { status: 0 })
    await writeFile(dest, buf)
    return buf.length
  }
}

export { TERMINAL }
