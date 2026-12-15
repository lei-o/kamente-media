// Workbench: image / video generation, with a dedicated cut studio when composing films.
import { h, frag, useState, useEffect, useRef } from './runtime.js'
import { Icon, Button, Pills, Select, Input, Spinner, Notice, EmptyState, Switch } from './ui.js'
import { PreviewPortal } from './overlay.js'
import { servedIds, modelsOf, pixelsFor, defaultPair, durationRange, sizeText, durationText, secondsLeft, mainFiles, mainFile, posterUrl } from './data.js'
import { pickLocalImage, LOCAL_LIMIT_MB } from './local-file.js'
import { Thumb, AssetPicker } from './works.js'

const MODES = [
  { id: 'img', label: '图片', icon: 'image' },
  { id: 'vid', label: '视频', icon: 'film' },
  { id: 'cut', label: '编排', icon: 'stack' },
]
const ACTIVE = new Set(['queued', 'running', 'downloading'])
const FAILED = new Set(['failed', 'cancelled', 'interrupted'])
const CHIPS = {
  img: [{ label: '产品白底图', text: '纯白背景，产品居中，柔和顶光，干净边缘。' }, { label: '人像写真', text: '半身人像，柔光，浅景深，皮肤质感清晰。' }, { label: '海报底图', text: '大面积留白，主体在左，右侧留文字空间。' }, { label: '电影感', text: '宽银幕构图，低调布光，颗粒细腻。' }],
  vid: [{ label: '产品特写', text: '产品特写，镜头缓慢推近，背景虚化。' }, { label: '人物出镜', text: '人物正面出镜，自然走动，半身构图。' }, { label: '街景空镜', text: '街景空镜，行人稀疏，光线偏冷。' }, { label: '一镜到底', text: '不切镜头，一次跟随走完整个场景。' }],
}

const range = (min, max) => Array.from({ length: Math.max(0, max - min + 1) }, (_, index) => min + index)
const appendText = (prompt, text) => {
  const current = String(prompt ?? '').trim()
  return current ? `${current}${/[，。；]$/.test(current) ? '' : '，'}${text}` : text
}
const removeText = (prompt, text) => {
  const current = String(prompt ?? '')
  const index = current.lastIndexOf(text)
  return index === -1 ? current : current.slice(0, index).replace(/[，,\s]+$/, '').trim()
}
const promptAfter = (prompt, seed) => seed.prompt !== undefined ? seed.prompt : seed.appendText ? appendText(prompt, seed.appendText) : seed.removeText ? removeText(prompt, seed.removeText) : prompt
const validPixels = (width, height) => Number.isFinite(width) && Number.isFinite(height) && width >= 64 && height >= 64 && width <= 8192 && height <= 8192
const imageIssue = (state) => validPixels(state.width, state.height) && state.width % 2 === 0 && state.height % 2 === 0 ? '' : '尺寸需为 64–8192 之间的偶数'

function availableModel(kind, caps, config, served) {
  const options = modelsOf(caps, kind).filter((entry) => !served || served.includes(entry.id))
  const wanted = kind === 'image' ? config.imageModel : config.videoModel
  return options.find((entry) => entry.id === wanted) ?? options[0] ?? null
}

export function newImageState(spec, model) {
  const tier = spec.defaults.resolution ?? null
  const ratio = spec.defaults.ratio ?? null
  const [width, height] = defaultPair(spec, tier, ratio)
  return { model, prompt: '', tier, ratio, custom: false, width, height, format: spec.defaults.format ?? spec.formats?.[0] ?? 'png', count: spec.defaults.count ?? spec.count?.min ?? 1, watermark: Boolean(spec.defaults.watermark), seed: '', refs: [] }
}

export function newVideoState(spec, model) {
  const tier = spec.defaults.resolution ?? null
  const ratio = spec.defaults.ratio ?? null
  const [width, height] = defaultPair(spec, tier, ratio)
  return { model, prompt: '', tier, ratio, width, height, duration: spec.defaults.duration ?? spec.duration?.min ?? 5, count: spec.defaults.count ?? spec.count?.min ?? 1, watermark: Boolean(spec.defaults.watermark), seed: '', firstFrame: null, lastFrame: null }
}

function initialImage(caps, config, served) {
  const entry = availableModel('image', caps, config, served)
  return entry ? newImageState(entry, entry.id) : null
}
function initialVideo(caps, config, served) {
  const entry = availableModel('video', caps, config, served)
  return entry ? newVideoState(entry, entry.id) : null
}

export function applyImageParams(spec, base, params = {}) {
  const next = { ...base }
  if (Number.isFinite(Number(params.width)) && Number.isFinite(Number(params.height))) {
    const width = Math.round(Number(params.width))
    const height = Math.round(Number(params.height))
    if (validPixels(width, height)) {
      next.width = width
      next.height = height
      if (spec.resolutions?.length) {
        const tier = spec.resolutions.some((entry) => entry.id === params.resolution) ? params.resolution : next.tier ?? spec.defaults.resolution
        const ratio = spec.ratios?.includes(params.ratio) ? params.ratio : next.ratio ?? spec.defaults.ratio
        next.tier = tier
        next.ratio = ratio
        const pair = defaultPair(spec, tier, ratio)
        next.custom = pair[0] !== width || pair[1] !== height
      }
    }
  }
  if (spec.formats?.includes(params.format)) next.format = params.format
  if (Number.isInteger(Number(params.count)) && Number(params.count) >= spec.count.min && Number(params.count) <= spec.count.max) next.count = Number(params.count)
  if (typeof params.watermark === 'boolean') next.watermark = params.watermark
  return next
}

export function applyVideoParams(spec, base, params = {}) {
  const next = { ...base }
  if (spec.resolutions?.some((entry) => entry.id === params.resolution)) next.tier = params.resolution
  if (spec.ratios?.includes(params.ratio)) next.ratio = params.ratio
  const pair = pixelsFor(spec, next.tier, next.ratio)
  if (pair) [next.width, next.height] = pair
  const duration = Number(params.duration)
  const limits = durationRange(spec)
  if (limits && Number.isFinite(duration)) next.duration = Math.min(limits.max, Math.max(limits.min, duration))
  if (Number.isInteger(Number(params.count)) && Number(params.count) >= spec.count.min && Number(params.count) <= spec.count.max) next.count = Number(params.count)
  if (typeof params.watermark === 'boolean') next.watermark = params.watermark
  return next
}

export function imagePayload(state) {
  return {
    kind: 'image', model: state.model, prompt: state.prompt.trim(), width: state.width, height: state.height,
    format: state.format, count: state.count, watermark: state.watermark,
    ...(state.seed !== '' && state.seed !== null && state.seed !== undefined ? { seed: state.seed } : {}),
    refs: (state.refs ?? []).map((ref) => ref.value), source: 'bench',
  }
}
export function videoPayload(state) {
  return {
    kind: 'video', model: state.model, prompt: state.prompt.trim(), resolution: state.tier, ratio: state.ratio,
    width: state.width, height: state.height, duration: state.duration, count: state.count, watermark: state.watermark,
    ...(state.seed !== '' && state.seed !== null && state.seed !== undefined ? { seed: state.seed } : {}),
    ...(state.firstFrame ? { firstFrame: state.firstFrame.value } : {}), ...(state.lastFrame ? { lastFrame: state.lastFrame.value } : {}), source: 'bench',
  }
}
function filmPayload(state) {
  return {
    clips: state.clips.map((clip) => ({ workId: clip.id, ...(clip.in ? { in: clip.in } : {}), ...(clip.out ? { out: clip.out } : {}) })),
    transition: state.transition, transitionSec: state.transitionSec,
    subtitle: { enabled: state.subtitle.enabled, fontSize: state.subtitle.fontSize, texts: state.clips.map((clip) => state.subtitle.texts[clip.id] ?? '') },
    audio: state.audio, size: state.size,
  }
}

function FieldRow({ label, children, hint }) {
  return h('div', { className: 'param-row' }, h('div', { className: 'param-label' }, label), h('div', { className: 'param-value' }, children, hint ? h('div', { className: 'field-hint' }, hint) : null))
}

function SizeGrid({ sizes, value, onChange }) {
  return h('div', { className: 'size-grid', role: 'group', 'aria-label': '尺寸' },
    sizes.map(([width, height]) => h('button', { key: `${width}x${height}`, type: 'button', 'aria-pressed': String(Number(value.width) === width && Number(value.height) === height), onClick: () => onChange(width, height) }, sizeText(width, height))))
}

function ImageParams({ caps, served, state, setState }) {
  const spec = caps[state.model]
  const [advanced, setAdvanced] = useState(false)
  const set = (patch) => setState((current) => ({ ...current, ...patch }))
  if (!spec) return null
  const models = modelsOf(caps, 'image').filter((entry) => !served || served.includes(entry.id) || entry.id === state.model)
  const hasTiers = (spec.resolutions ?? []).length > 0
  const setTier = (tier) => {
    const [width, height] = defaultPair(spec, tier, state.ratio)
    set({ tier, width, height, custom: false })
  }
  const setRatio = (ratio) => {
    const [width, height] = defaultPair(spec, state.tier ?? spec.defaults.resolution, ratio)
    set({ ratio, width, height })
  }
  const changeModel = (model) => setState((current) => {
    if (model === current.model) return current
    const next = newImageState(caps[model], model)
    return { ...next, prompt: current.prompt, refs: (current.refs ?? []).slice(0, caps[model]?.refMax ?? 0) }
  })
  const setPixels = (field, raw) => {
    const value = Math.max(0, Math.min(8192, Math.round(Number(String(raw).replace(/[^\d]/g, '')) || 0)))
    set({ [field]: value, custom: true })
  }
  const hasAdvanced = spec.watermark || spec.seed

  return frag([
    h('div', { className: 'rail-card' },
      h('div', { className: 'rail-head' }, h('h2', null, '生成设置'), h('span', null, '图片')),
      h(FieldRow, { label: '模型' }, h(Select, { label: '图片模型', value: state.model, options: models.map((entry) => ({ value: entry.id, label: entry.label ?? entry.id })), onChange: changeModel })),
      h(FieldRow, { label: '尺寸' },
        hasTiers && !state.custom
          ? frag([
              h(Pills, { label: '清晰度', compact: true, value: state.tier, options: spec.resolutions.map((entry) => ({ value: entry.id, label: entry.id })), onChange: setTier }),
              h(Select, { label: '画幅', value: state.ratio, options: (spec.ratios ?? []).map((ratio) => ({ value: ratio, label: `画幅 ${ratio}` })), onChange: setRatio }),
              h('div', { className: 'size-readout' }, sizeText(state.width, state.height)),
            ])
          : hasTiers
            ? frag([
                h('div', { className: 'size-edit' }, h(Input, { label: '宽度（像素）', type: 'number', value: state.width, onChange: (raw) => setPixels('width', raw) }), h('span', null, '×'), h(Input, { label: '高度（像素）', type: 'number', value: state.height, onChange: (raw) => setPixels('height', raw) })),
                h('div', { className: 'field-hint' }, '64–8192 px，宽高取偶数'),
              ])
            : h(SizeGrid, { sizes: spec.sizes, value: state, onChange: (width, height) => set({ width, height }) }),
        hasTiers && spec.customSize ? h('button', { type: 'button', className: 'text-link', onClick: () => {
          if (state.custom) {
            const [width, height] = defaultPair(spec, state.tier ?? spec.defaults.resolution, state.ratio ?? spec.defaults.ratio)
            set({ custom: false, width, height })
          } else set({ custom: true })
        } }, state.custom ? '用回官方档位' : '自定义像素') : null),
      (spec.formats ?? []).length > 1
        ? h(FieldRow, { label: '格式' }, h(Pills, { label: '格式', compact: true, value: state.format, options: spec.formats.map((format) => ({ value: format, label: format })), onChange: (format) => set({ format }) }))
        : h(FieldRow, { label: '格式' }, h('span', { className: 'value-text' }, spec.formats?.[0] ?? 'png')),
      h(FieldRow, { label: '数量' }, h('div', { className: 'inline-unit' }, h(Pills, { label: '数量', compact: true, value: state.count, options: range(spec.count.min, spec.count.max).map((n) => ({ value: n, label: String(n) })), onChange: (count) => set({ count }) }), h('span', { className: 'unit' }, '张'))),
      hasAdvanced ? h('div', { className: 'advanced' },
        h('button', { type: 'button', className: 'advanced-toggle', 'aria-expanded': String(advanced), onClick: () => setAdvanced(!advanced) }, h(Icon, { name: advanced ? 'x' : 'plus', size: 13 }), advanced ? '收起高级选项' : '高级选项', h('span', null, advanced ? '' : `水印${state.watermark ? '开' : '关'}${spec.seed ? ` · 种子${state.seed || '自动'}` : ''}`)),
        advanced ? h('div', { className: 'advanced-body' },
          spec.watermark ? h(FieldRow, { label: '水印' }, h(Switch, { label: state.watermark ? '已开启' : '已关闭', ariaLabel: '水印', checked: state.watermark, onChange: (watermark) => set({ watermark }) })) : null,
          spec.seed ? h(FieldRow, { label: '种子' }, h('div', { className: 'seed-line' }, h(Input, { label: '种子', value: state.seed, placeholder: '留空自动生成', onChange: (seed) => set({ seed: String(seed).replace(/[^\d]/g, '') }) }), h(Button, { variant: 'quiet', onClick: () => set({ seed: String(Math.floor(100000 + Math.random() * 900000)) }) }, '随机'))) : null) : null) : null,
    ),
  ])
}

function VideoParams({ caps, served, state, setState }) {
  const spec = caps[state.model]
  const [advanced, setAdvanced] = useState(false)
  const set = (patch) => setState((current) => ({ ...current, ...patch }))
  if (!spec) return null
  const models = modelsOf(caps, 'video').filter((entry) => !served || served.includes(entry.id) || entry.id === state.model)
  const limits = durationRange(spec)
  const changeModel = (model) => setState((current) => {
    if (model === current.model) return current
    const next = newVideoState(caps[model], model)
    return { ...next, prompt: current.prompt, firstFrame: caps[model]?.firstFrame ? current.firstFrame : null, lastFrame: caps[model]?.lastFrame ? current.lastFrame : null }
  })
  const setTier = (tier) => { const [width, height] = defaultPair(spec, tier, state.ratio); set({ tier, width, height }) }
  const setRatio = (ratio) => { const [width, height] = defaultPair(spec, state.tier ?? spec.defaults.resolution, ratio); set({ ratio, width, height }) }
  const hasAdvanced = spec.watermark || spec.seed

  return h('div', { className: 'rail-card' },
    h('div', { className: 'rail-head' }, h('h2', null, '生成设置'), h('span', null, '视频')),
    h(FieldRow, { label: '模型' }, h(Select, { label: '视频模型', value: state.model, options: models.map((entry) => ({ value: entry.id, label: entry.label ?? entry.id })), onChange: changeModel })),
    (spec.resolutions ?? []).length
      ? h(FieldRow, { label: '清晰度' }, h(Pills, { label: '清晰度', compact: true, value: state.tier, options: spec.resolutions.map((entry) => ({ value: entry.id, label: entry.id })), onChange: setTier }))
      : h(FieldRow, { label: '尺寸' }, h(SizeGrid, { sizes: spec.sizes, value: state, onChange: (width, height) => set({ width, height }) })),
    (spec.ratios ?? []).length ? h(FieldRow, { label: '画幅' }, h(Select, { label: '画幅', value: state.ratio, options: spec.ratios.map((ratio) => ({ value: ratio, label: ratio })), onChange: setRatio }), h('div', { className: 'size-readout' }, sizeText(state.width, state.height))) : null,
    limits ? (limits.min === limits.max
      ? h(FieldRow, { label: '时长' }, h('span', { className: 'value-text' }, `${limits.min} 秒`))
      : h(FieldRow, { label: '时长' }, h('div', { className: 'range-line' }, h('input', { type: 'range', className: 'range', min: limits.min, max: limits.max, step: limits.step, value: state.duration, 'aria-label': '时长（秒）', onChange: (event) => set({ duration: Number(event.target.value) }) }), h('span', { className: 'range-value' }, `${state.duration} 秒`)), h('div', { className: 'range-bounds' }, h('span', null, `${limits.min} 秒`), h('span', null, `${limits.max} 秒`)))) : null,
    h(FieldRow, { label: '数量' }, h('div', { className: 'inline-unit' }, h(Pills, { label: '数量', compact: true, value: state.count, options: range(spec.count.min, spec.count.max).map((n) => ({ value: n, label: String(n) })), onChange: (count) => set({ count }) }), h('span', { className: 'unit' }, '条'))),
    hasAdvanced ? h('div', { className: 'advanced' },
      h('button', { type: 'button', className: 'advanced-toggle', 'aria-expanded': String(advanced), onClick: () => setAdvanced(!advanced) }, h(Icon, { name: advanced ? 'x' : 'plus', size: 13 }), advanced ? '收起高级选项' : '高级选项', h('span', null, advanced ? '' : `水印${state.watermark ? '开' : '关'}${spec.seed ? ` · 种子${state.seed || '自动'}` : ''}`)),
      advanced ? h('div', { className: 'advanced-body' },
        spec.watermark ? h(FieldRow, { label: '水印' }, h(Switch, { label: state.watermark ? '已开启' : '已关闭', ariaLabel: '水印', checked: state.watermark, onChange: (watermark) => set({ watermark }) })) : null,
        spec.seed ? h(FieldRow, { label: '种子' }, h('div', { className: 'seed-line' }, h(Input, { label: '种子', value: state.seed, placeholder: '留空自动生成', onChange: (seed) => set({ seed: String(seed).replace(/[^\d]/g, '') }) }), h(Button, { variant: 'quiet', onClick: () => set({ seed: String(Math.floor(100000 + Math.random() * 900000)) }) }, '随机'))) : null) : null) : null,
  )
}

function RefSlot({ label, url, onPick, onClear }) {
  if (!url) return h('button', { type: 'button', className: 'ref-slot empty', onClick: onPick, 'aria-label': `添加${label}` }, h(Icon, { name: 'plus', size: 16 }), h('span', null, label))
  return h('div', { className: 'ref-slot filled' },
    h('button', { type: 'button', className: 'ref-main', onClick: onPick, 'aria-label': `${label}，点击更换`, title: '点击更换' }, h('img', { src: url, alt: '' })),
    h('button', { type: 'button', className: 'ref-x', 'aria-label': `移除${label}`, title: `移除${label}`, onClick: onClear }, h(Icon, { name: 'x', size: 12 })))
}

function Composer({ kind, value, onChange, onSubmit, busy, issue = '', refs = [], addRef = null, note = '', chips = [] }) {
  const [need, setNeed] = useState(false)
  const input = useRef(null)
  const fire = () => {
    if (busy || issue) return
    if (!value.trim()) {
      setNeed(true)
      input.current?.focus?.()
      return
    }
    setNeed(false)
    onSubmit()
  }
  const type = (next) => { setNeed(false); onChange(next) }
  return h('section', { className: `composer${need ? ' invalid' : ''}`, 'aria-label': '提示词' },
    refs.length || addRef ? h('div', { className: 'composer-refs' }, refs, addRef) : null,
    h('textarea', {
      className: 'prompt-input', ref: input, value, 'aria-label': '提示词', 'aria-invalid': need ? 'true' : undefined,
      placeholder: kind === 'img' ? '描述你想要的图片：主体、光线、构图、风格…' : '描述你想要的视频：场景、动作、镜头运动…',
      onInput: (event) => type(event.target.value),
      onKeyDown: (event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); fire() } },
    }),
    h('div', { className: 'composer-foot' },
      h('div', { className: 'prompt-chips' }, chips.map((chip) => h('button', { key: chip.label, type: 'button', className: 'chip', title: chip.text, onClick: () => type(appendText(value, chip.text)) }, chip.label))),
      h('span', { className: 'shortcut' }, 'Ctrl + Enter'),
      h(Button, { variant: 'primary', icon: 'spark', className: 'generate-button', disabled: busy || Boolean(issue), onClick: fire }, busy ? '提交中…' : kind === 'img' ? '生成图片' : '生成视频')),
    need ? h('div', { className: 'composer-message error', role: 'alert' }, '先写一句画面描述。') : null,
    issue ? h('div', { className: 'composer-message error', role: 'alert' }, issue) : null,
    note ? h('div', { className: 'composer-message error', role: 'alert' }, note) : null,
  )
}

function phaseText(task) {
  if (task.kind === 'film') return task.phase === 'downloading' ? '正在收尾' : '正在合成'
  if (task.phase === 'queued') return '排队中'
  if (task.phase === 'downloading') return '下载结果中'
  return '正在生成'
}

function ResultStage({ kind, task, work, error, requesting, onCancel, onRetry, onOpen, ws }) {
  const activeTask = Boolean(task && ACTIVE.has(task.phase))
  const active = requesting || activeTask
  const failed = task && FAILED.has(task.phase)
  const done = task?.phase === 'done' && work && !requesting
  const title = kind === 'img' ? '图片' : kind === 'vid' ? '视频' : '成片'
  const summary = active ? phaseText(task ?? { kind, phase: 'running' }) : done ? work.kind === 'image' ? `${mainFiles(work).length} 张 · ${sizeText(work.params?.width, work.params?.height)}` : `${durationText(work.durationSec ?? work.params?.duration)} · ${sizeText(work.params?.width, work.params?.height)}` : '尚未生成'
  let body
  if (active) {
    const percent = Math.max(0, Math.min(100, Math.round((task?.progress ?? 0) * 100)))
    body = h('div', { className: 'stage-loading' },
      h('div', { className: 'stage-loading-title' }, h(Spinner, { label: task ? phaseText(task) : '提交任务' }), h('strong', null, task ? `${phaseText(task)} ${percent}%` : '正在提交任务…')),
      h('div', { className: 'progress-bar', role: 'progressbar', 'aria-valuemin': 0, 'aria-valuemax': 100, 'aria-valuenow': percent }, h('span', { style: { width: `${Math.max(percent, requesting ? 8 : 0)}%` } })),
      h('div', { className: 'progress-meta' }, h('span', null, secondsLeft(task?.etaMs) || (kind === 'img' ? '通常几十秒内完成' : '完成后会自动下载到本地')), task ? h(Button, { variant: 'quiet', onClick: onCancel }, '取消任务') : null))
  } else if (failed || error) {
    body = h('div', { className: 'stage-error' }, h('span', { className: 'stage-error-icon' }, h(Icon, { name: 'x', size: 22 })), h('strong', null, '这次没有生成成功'), h('p', null, error ?? task?.error ?? task?.message ?? '生成失败'), h(Button, { onClick: onRetry }, '重试'))
  } else if (done) {
    body = h(ResultWork, { work, kind, onOpen, ws })
  } else {
    body = h('div', { className: 'stage-empty' }, h('span', { className: 'stage-empty-icon' }, h(Icon, { name: kind === 'cut' ? 'stack' : kind === 'vid' ? 'film' : 'image', size: 30 })),
      h('strong', null, kind === 'cut' ? '把片段编成一部片子' : `这里会出现你的${title}`),
      h('p', null, kind === 'cut' ? '添加视频片段，调整接缝、字幕和导出尺寸，然后开始合成。' : '写下画面描述，调整生成设置，然后开始生成。'))
  }
  return h('section', { className: 'stage-card', 'aria-label': '输出预览' },
    h('div', { className: 'stage-head' }, h('div', { className: 'stage-title' }, h(Icon, { name: kind === 'cut' ? 'stack' : kind === 'vid' ? 'film' : 'image', size: 16 }), h('span', null, '输出预览')), h('span', { className: 'stage-meta' }, summary)),
    h('div', { className: 'stage-body' }, body),
  )
}

function ResultWork({ work, kind, onOpen, ws }) {
  if (work.kind === 'image') {
    const files = mainFiles(work)
    return frag([
      h('div', { className: `result-images${files.length === 1 ? ' single' : ''}`, role: 'group', 'aria-label': '生成结果' },
        files.map((file, index) => h('button', { key: file.rel ?? index, type: 'button', className: 'result-tile', title: '打开大图', onClick: () => onOpen({ work, files, index }) }, h('img', { src: file.url, alt: `第 ${index + 1} 张生成结果` }), h('span', { className: 'result-tile-zoom' }, h(Icon, { name: 'expand', size: 14 }))))),
      h('div', { className: 'result-actions' },
        files[0]?.downloadUrl ? h('a', { className: 'btn', href: files[0].downloadUrl, download: true }, h(Icon, { name: 'down', size: 15 }), '下载') : null,
        ws.caps?.models && Object.values(ws.caps.models).some((entry) => entry.kind === 'video') ? h(Button, { icon: 'film', onClick: () => ws.seedBench({ mode: 'vid', prompt: work.prompt, firstFrame: { value: work.id, url: posterUrl(work), name: work.prompt } }) }, '用这张做视频') : null,
        h(Button, { icon: 'redo', onClick: () => ws.seedBench({ mode: 'img', model: work.model, prompt: work.prompt, params: { ...work.params } }) }, '再生成一张')),
    ])
  }
  const file = mainFile(work)
  if (!file) return h('div', { className: 'stage-empty' }, h('strong', null, '文件已不在'), h('p', null, '这个作品的本地文件已经被移动或删除。'))
  return frag([
    h('div', { className: 'result-video' },
      h('video', { src: file.url, poster: posterUrl(work), controls: true, playsInline: true, preload: 'metadata' }),
      h('button', { type: 'button', className: 'video-expand', 'aria-label': '放大查看', title: '放大查看', onClick: () => onOpen({ work, files: [file], index: 0 }) }, h(Icon, { name: 'expand', size: 14 }))),
    h('div', { className: 'result-actions' },
      h('a', { className: 'btn', href: file.downloadUrl, download: true }, h(Icon, { name: 'down', size: 15 }), work.kind === 'film' ? '下载成片' : '下载'),
      work.kind === 'film' ? h(Button, { icon: 'image', onClick: () => ws.setTab('work') }, '在作品里查看') : h(Button, { icon: 'plus', onClick: () => ws.addClip(work) }, '加入编排'),
      work.kind === 'film' ? null : h(Button, { icon: 'redo', onClick: () => ws.seedBench({ mode: 'vid', model: work.model, prompt: work.prompt, params: { ...work.params } }) }, '再生成一条')),
  ])
}

function clipSeconds(clip) { return Number(clip.durationSec ?? clip.params?.duration ?? 0) || 0 }
function trimOf(clip) {
  const start = clip.in === null || clip.in === undefined || clip.in === '' ? null : Number(clip.in)
  const end = clip.out === null || clip.out === undefined || clip.out === '' ? null : Number(clip.out)
  return { start: Number.isFinite(start) ? start : null, end: Number.isFinite(end) ? end : null }
}
function trimProblem(clip) {
  const { start, end } = trimOf(clip)
  const total = clipSeconds(clip)
  if (start !== null && start < 0) return '起点不能为负数'
  if (start !== null && end !== null && end <= start) return '终点必须大于起点'
  if (end !== null && total && end > total + 0.05) return `终点不能超过 ${total.toFixed(1)} 秒`
  if (start !== null && total && start >= total) return `起点必须小于 ${total.toFixed(1)} 秒`
  return ''
}

function CutWorkspace({ state, setState, works, task, work, error, requesting, onSubmit, onRetry, onCancel, onOpen, ws }) {
  const [picking, setPicking] = useState(false)
  const clips = state.clips
  const problems = clips.map(trimProblem)
  const busy = requesting || Boolean(task && ACTIVE.has(task.phase))
  const anyProblem = problems.some(Boolean)
  const set = (patch) => setState((current) => ({ ...current, ...patch }))
  const setClip = (id, patch) => setState((current) => ({ ...current, clips: current.clips.map((clip) => clip.id === id ? { ...clip, ...patch } : clip) }))
  const removeClip = (id) => setState((current) => ({ ...current, clips: current.clips.filter((clip) => clip.id !== id), subtitle: { ...current.subtitle, texts: Object.fromEntries(Object.entries(current.subtitle.texts).filter(([key]) => key !== id)) } }))
  const addClip = (clip) => {
    if (clips.length >= 10) return
    setState((current) => current.clips.some((entry) => entry.id === clip.id) ? current : { ...current, clips: [...current.clips, { ...clip, in: null, out: null }] })
    setPicking(false)
  }
  const inputNumber = (value) => {
    if (value === '') return null
    const number = Number(value)
    return Number.isFinite(number) ? Math.max(0, number) : null
  }
  const totalSeconds = clips.reduce((sum, clip) => sum + (clipSeconds(clip) || 0), 0)

  return frag([
    h('div', { className: 'workbench cut-layout' },
      h('div', { className: 'stage-column' },
        h(ResultStage, { kind: 'cut', task, work, error, requesting, onCancel, onRetry, onOpen, ws }),
        h('section', { className: 'clip-card', 'aria-label': '片段列表' },
          h('div', { className: 'clip-head' }, h('h2', null, '片段', clips.length ? h('span', { className: 'count-badge' }, `${clips.length} / 10`) : null), h('span', { className: 'clip-meta' }, clips.length ? `${durationText(Math.round(totalSeconds * 10) / 10)} 素材` : '还没有片段'), clips.length ? h(Button, { variant: 'secondary', icon: 'plus', disabled: clips.length >= 10, onClick: () => setPicking(true) }, '添加片段') : null),
          clips.length ? h('div', { className: 'clip-list' }, clips.map((clip, index) => h('div', { key: clip.id, className: `clip-row${problems[index] ? ' invalid' : ''}` },
            h('span', { className: 'clip-index' }, String(index + 1).padStart(2, '0')),
            h('div', { className: 'clip-thumb' }, h(Thumb, { work: clip })),
            h('div', { className: 'clip-main' },
              h('div', { className: 'clip-title', title: clip.prompt }, clip.prompt || '无提示词'),
              h('div', { className: 'clip-meta' }, [durationText(clip.durationSec ?? clip.params?.duration), sizeText(clip.params?.width, clip.params?.height)].filter(Boolean).join(' · ')),
              h('div', { className: 'clip-fields' },
                h('label', { className: 'mini-field' }, h('span', null, '起点'), h('input', { type: 'number', min: 0, step: 0.1, placeholder: '0.0', value: trimOf(clip).start ?? '', 'aria-label': `第 ${index + 1} 段起点（秒）`, onChange: (event) => setClip(clip.id, { in: inputNumber(event.target.value) }) }), h('span', null, '秒')),
                h('span', { className: 'clip-arrow', 'aria-hidden': 'true' }, '→'),
                h('label', { className: 'mini-field' }, h('span', null, '终点'), h('input', { type: 'number', min: 0, step: 0.1, placeholder: clipSeconds(clip) ? clipSeconds(clip).toFixed(1) : '结尾', value: trimOf(clip).end ?? '', 'aria-label': `第 ${index + 1} 段终点（秒）`, onChange: (event) => setClip(clip.id, { out: inputNumber(event.target.value) }) }), h('span', null, '秒'))),
              state.subtitle.enabled ? h('input', { className: 'inp sub-input', placeholder: '这一段不写字幕', value: state.subtitle.texts[clip.id] ?? '', 'aria-label': `第 ${index + 1} 段字幕`, onChange: (event) => setState((current) => ({ ...current, subtitle: { ...current.subtitle, texts: { ...current.subtitle.texts, [clip.id]: event.target.value } } })) }) : null,
              problems[index] ? h('div', { className: 'field-error' }, problems[index]) : null),
            h(Button, { variant: 'quiet only-icon', icon: 'x', 'aria-label': `移出第 ${index + 1} 段`, title: '移出片段', onClick: () => removeClip(clip.id) }))))
          : h(EmptyState, { icon: 'film', title: '还没有片段', hint: '从作品库里挑几段已经生成的视频，开始编排。', action: h(Button, { variant: 'primary', icon: 'plus', onClick: () => setPicking(true) }, '添加片段') }))),
      h('aside', { className: 'rail' },
        h('div', { className: 'rail-card' },
          h('div', { className: 'rail-head' }, h('h2', null, '成片设置'), h('span', null, clips.length ? `${clips.length} 段` : '')),
          h(FieldRow, { label: '接缝' }, h(Pills, { label: '接缝过渡', compact: true, value: state.transition, options: [{ value: 'cut', label: '直接切' }, { value: 'fade', label: '淡入淡出' }], onChange: (transition) => set({ transition }) })),
          h(FieldRow, { label: '过渡时长' }, h(Pills, { label: '过渡时长', compact: true, value: state.transitionSec, disabled: state.transition !== 'fade', options: [{ value: 0.3, label: '0.3 秒' }, { value: 0.5, label: '0.5 秒' }, { value: 1, label: '1 秒' }], onChange: (transitionSec) => set({ transitionSec }) })),
          h(FieldRow, { label: '字幕' }, h(Switch, { label: state.subtitle.enabled ? '添加逐段字幕' : '不添加字幕', ariaLabel: '字幕', checked: state.subtitle.enabled, onChange: (enabled) => setState((current) => ({ ...current, subtitle: { ...current.subtitle, enabled } })) })),
          h(FieldRow, { label: '字幕字号' }, h(Pills, { label: '字幕字号', compact: true, value: state.subtitle.fontSize, disabled: !state.subtitle.enabled, options: [{ value: 'small', label: '小' }, { value: 'medium', label: '中' }, { value: 'large', label: '大' }], onChange: (fontSize) => setState((current) => ({ ...current, subtitle: { ...current.subtitle, fontSize } })) })),
          h(FieldRow, { label: '原声' }, h(Pills, { label: '原声', compact: true, value: state.audio.keepOriginal, options: [{ value: true, label: '保留' }, { value: false, label: '静音' }], onChange: (keepOriginal) => setState((current) => ({ ...current, audio: { ...current.audio, keepOriginal } })) })),
          h(FieldRow, { label: '导出尺寸' }, h(Select, { label: '导出尺寸', value: state.size, options: [{ value: 'source', label: '跟原片' }, { value: '1920x1080', label: '1920×1080' }, { value: '1280x720', label: '1280×720' }], onChange: (size) => set({ size }) })),
          anyProblem ? h(Notice, { tone: 'error' }, '裁剪时间有误，先调整上面的起点或终点。') : null,
          h(Button, { variant: 'primary', icon: 'stack', className: 'generate-button full', disabled: busy || !clips.length || anyProblem, onClick: onSubmit }, busy ? (clips.length > 1 ? '合成中…' : '处理中…') : clips.length > 1 ? '合成成片' : '剪这条视频'),
          h('p', { className: 'rail-note' }, clips.length === 1 ? '只有一段时，会按你设置的裁剪、字幕和尺寸直接处理。' : '片段按片段列表的顺序拼接。背景音乐暂未开放。'),
        )),
    ),
    picking ? h(AssetPicker, { works: works.filter((entry) => (entry.kind === 'video' || entry.kind === 'film') && entry.status === 'succeeded' && !clips.some((clip) => clip.id === entry.id)), onPick: addClip, onClose: () => setPicking(false) }) : null,
  ])
}

export function Workbench({ ws }) {
  const caps = ws.caps?.models ?? {}
  const config = ws.config ?? {}
  const served = { image: servedIds(ws.caps, 'image'), video: servedIds(ws.caps, 'video') }
  const servedKey = `${(served.image ?? []).join(',')}|${(served.video ?? []).join(',')}`
  const capsKey = Object.keys(caps).sort().join('|')
  const [img, setImg] = useState(() => initialImage(caps, config, served.image))
  const [vid, setVid] = useState(() => initialVideo(caps, config, served.video))
  const [cut, setCut] = useState({ clips: [], transition: 'cut', transitionSec: 0.5, subtitle: { enabled: false, fontSize: 'medium', texts: {} }, audio: { music: null, keepOriginal: true }, size: 'source' })
  const [jobs, setJobs] = useState({ img: null, vid: null, cut: null })
  const [payloads, setPayloads] = useState({ img: null, vid: null, cut: null })
  const [errors, setErrors] = useState({ img: null, vid: null, cut: null })
  const [requesting, setRequesting] = useState({ img: false, vid: false, cut: false })
  const [results, setResults] = useState({ img: null, vid: null, cut: null })
  const [viewing, setViewing] = useState(null)
  const [refNote, setRefNote] = useState('')

  useEffect(() => {
    if (!ws.dataVersion) return
    setResults({ img: null, vid: null, cut: null })
    setJobs({ img: null, vid: null, cut: null })
    setPayloads({ img: null, vid: null, cut: null })
    setErrors({ img: null, vid: null, cut: null })
    setCut((current) => ({ ...current, clips: [], subtitle: { ...current.subtitle, texts: {} } }))
    setViewing(null)
  }, [ws.dataVersion])

  useEffect(() => {
    setImg((current) => current && caps[current.model] && (!served.image || served.image.includes(current.model)) ? current : initialImage(caps, config, served.image))
    setVid((current) => current && caps[current.model] && (!served.video || served.video.includes(current.model)) ? current : initialVideo(caps, config, served.video))
  }, [capsKey, servedKey])

  useEffect(() => {
    const seed = ws.benchSeed
    if (!seed) return
    if (seed.mode === 'img' && img) {
      const model = seed.model && caps[seed.model] ? seed.model : img.model
      const spec = caps[model]
      setImg((current) => {
        if (!current || !spec) return current
        let next = model === current.model ? current : { ...newImageState(spec, model), prompt: current.prompt, refs: (current.refs ?? []).slice(0, spec.refMax ?? 0) }
        next = applyImageParams(spec, next, seed.params ?? {})
        next = { ...next, prompt: promptAfter(next.prompt, seed), refs: seed.refs ?? next.refs }
        return next
      })
    } else if (seed.mode === 'vid' && vid) {
      const model = seed.model && caps[seed.model] ? seed.model : vid.model
      const spec = caps[model]
      setVid((current) => {
        if (!current || !spec) return current
        let next = model === current.model ? current : { ...newVideoState(spec, model), prompt: current.prompt, firstFrame: spec.firstFrame ? current.firstFrame : null, lastFrame: spec.lastFrame ? current.lastFrame : null }
        next = applyVideoParams(spec, next, seed.params ?? {})
        next = { ...next, prompt: promptAfter(next.prompt, seed), firstFrame: seed.firstFrame ?? next.firstFrame }
        return next
      })
    } else if (seed.mode !== 'img' && seed.mode !== 'vid' && seed.mode !== 'cut') {
      setImg((current) => current ? { ...current, prompt: promptAfter(current.prompt, seed) } : current)
      setVid((current) => current ? { ...current, prompt: promptAfter(current.prompt, seed) } : current)
    }
  }, [ws.benchSeed])

  useEffect(() => {
    if (!ws.clipQueue.length) return
    setCut((current) => {
      const known = new Set(current.clips.map((clip) => clip.id))
      const add = ws.clipQueue.filter((work) => !known.has(work.id)).map((work) => ({ ...work, in: null, out: null })).slice(0, Math.max(0, 10 - current.clips.length))
      return { ...current, clips: [...current.clips, ...add] }
    })
    ws.clearClipQueue()
  }, [ws.clipQueue])

  useEffect(() => {
    for (const key of ['img', 'vid', 'cut']) {
      const task = ws.tasks.find((entry) => entry.id === jobs[key])
      const id = task?.phase === 'done' ? task.result?.workId : null
      if (id && results[key]?.id !== id) {
        ws.api.work(id).then((body) => { if (body?.work) setResults((current) => ({ ...current, [key]: body.work })) }).catch(() => {})
      }
    }
  }, [ws.tasks, jobs])

  const pick = async (apply) => {
    const picked = await pickLocalImage()
    if (!picked) return
    if (picked.error) { setRefNote(picked.error); return }
    setRefNote('')
    apply(picked.asset)
  }
  const submit = async (key, payload) => {
    setErrors((current) => ({ ...current, [key]: null }))
    setRequesting((current) => ({ ...current, [key]: true }))
    setPayloads((current) => ({ ...current, [key]: payload }))
    try {
      const task = key === 'cut' ? await ws.renderFilm(payload) : await ws.generate(payload)
      setJobs((current) => ({ ...current, [key]: task?.id ?? null }))
    } catch (failure) {
      setErrors((current) => ({ ...current, [key]: String(failure?.message ?? failure) }))
    } finally {
      setRequesting((current) => ({ ...current, [key]: false }))
    }
  }
  const retry = (key) => { if (payloads[key]) submit(key, payloads[key]) }
  const taskOf = (key) => ws.tasks.find((task) => task.id === jobs[key]) ?? null
  const hasVideo = Boolean(vid)

  const activeMode = !hasVideo && ws.mode === 'vid' ? 'img' : ws.mode
  const mode = activeMode === 'cut' || activeMode === 'vid' ? activeMode : 'img'
  const task = taskOf(mode)
  const work = task?.phase === 'done' ? results[mode] : null
  const busy = requesting[mode] || Boolean(task && ACTIVE.has(task.phase))
  const imgProblem = img ? imageIssue(img) : ''
  const onOpen = (view) => setViewing(view)

  const header = h('header', { className: 'page-head workbench-head' },
    h('div', null, h('h1', null, '工作台'), h('p', null, '把一句描述变成图片或视频，或把已经生成的片段编成一部片子。')),
    h('div', { className: 'modes', role: 'group', 'aria-label': '创作类型' },
      MODES.map((entry) => h('button', { key: entry.id, type: 'button', className: 'mode', disabled: entry.id === 'vid' && !hasVideo, title: entry.id === 'vid' && !hasVideo ? '当前接口协议没有视频模型' : undefined, 'aria-pressed': String(mode === entry.id), onClick: () => { if (!(entry.id === 'vid' && !hasVideo)) ws.setMode(entry.id) } }, h(Icon, { name: entry.icon, size: 16 }), entry.label))))

  if (!img) {
    return h('div', { className: 'page workbench-page' }, header, h(EmptyState, { icon: 'image', title: '当前协议没有可用的图片模型', hint: '到设置里检查接口协议或重新查询可用模型。', action: h(Button, { variant: 'primary', onClick: () => ws.setTab('set') }, '打开设置') }))
  }

  if (mode === 'cut') {
    return h('div', { className: 'page workbench-page' }, header,
      h(CutWorkspace, { state: cut, setState: setCut, works: ws.works.items, task, work, error: errors.cut, requesting: requesting.cut, onSubmit: () => submit('cut', filmPayload(cut)), onRetry: () => retry('cut'), onCancel: () => ws.cancelTask(task?.id), onOpen, ws }),
      viewing ? h(PreviewPortal, { work: viewing.work, files: viewing.files, index: viewing.index, onClose: () => setViewing(null) }) : null)
  }

  const spec = mode === 'vid' ? (vid ? caps[vid.model] : null) : caps[img.model]
  const summary = mode === 'img' ? [sizeText(img.width, img.height), `${img.count} 张`, img.format.toUpperCase()].join(' · ') : vid ? [`${vid.tier ?? ''}`, vid.ratio ?? '', `${vid.duration} 秒`, `${vid.count} 条`].filter(Boolean).join(' · ') : ''
  const refMax = caps[img.model]?.refMax ?? 0
  const imageRefs = (img.refs ?? []).map((ref, index) => h(RefSlot, { key: `${ref.value}-${index}`, label: `参考图 ${index + 1}`, url: ref.url, onPick: () => pick((asset) => setImg((current) => ({ ...current, refs: current.refs.map((entry, at) => at === index ? asset : entry) }))), onClear: () => setImg((current) => ({ ...current, refs: current.refs.filter((_, at) => at !== index) })) }))
  const addRef = mode === 'img' && imageRefs.length < refMax ? h(RefSlot, { label: '参考图', url: '', onPick: () => pick((asset) => setImg((current) => ({ ...current, refs: [...(current.refs ?? []), asset].slice(0, refMax) }))) }) : null
  const videoRefs = vid ? [
    h(RefSlot, { key: 'first', label: '首帧', url: vid.firstFrame?.url, onPick: () => pick((asset) => setVid((current) => ({ ...current, firstFrame: asset }))), onClear: () => setVid((current) => ({ ...current, firstFrame: null })) }),
    spec?.lastFrame ? h(RefSlot, { key: 'last', label: '尾帧', url: vid.lastFrame?.url, onPick: () => pick((asset) => setVid((current) => ({ ...current, lastFrame: asset }))), onClear: () => setVid((current) => ({ ...current, lastFrame: null })) }) : null,
  ].filter(Boolean) : []
  const composer = mode === 'img'
    ? h(Composer, { kind: 'img', value: img.prompt, onChange: (prompt) => setImg((current) => ({ ...current, prompt })), onSubmit: () => submit('img', imagePayload(img)), busy: busy, issue: imgProblem, refs: imageRefs, addRef, note: refNote, chips: CHIPS.img })
    : vid ? h(Composer, { kind: 'vid', value: vid.prompt, onChange: (prompt) => setVid((current) => ({ ...current, prompt })), onSubmit: () => submit('vid', videoPayload(vid)), busy: busy, refs: videoRefs, note: refNote, chips: CHIPS.vid }) : null

  return h('div', { className: 'page workbench-page' }, header,
    h('div', { className: 'workbench' },
      h('div', { className: 'stage-column' },
        h(ResultStage, { kind: mode, task, work, error: errors[mode], requesting: requesting[mode], onCancel: () => ws.cancelTask(task?.id), onRetry: () => retry(mode), onOpen, ws }),
        composer),
      h('aside', { className: 'rail' }, mode === 'img'
        ? h(ImageParams, { caps, served: served.image, state: img, setState: setImg })
        : vid ? h(VideoParams, { caps, served: served.video, state: vid, setState: setVid }) : null,
        h('p', { className: 'rail-summary' }, summary))),
    viewing ? h(PreviewPortal, { work: viewing.work, files: viewing.files, index: viewing.index, onClose: () => setViewing(null) }) : null,
  )
}
