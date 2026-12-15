// Kmedia browser entry. scripts/build-client.mjs bundles this and panel/* into one client.js.
import { setRuntime } from './panel/runtime.js'
import { createApi, shelfOptions, isPlayable, mainFiles, posterUrl, sizeText } from './panel/data.js'
import { PANEL_CSS } from './panel/css.js'
import { App } from './panel/app.js'
import { SettingsForm } from './panel/settings.js'
import { PreviewLayer } from './panel/overlay.js'
import { Lightbox, IconSprite } from './panel/ui.js'

const BACKEND = '/kamente-media/api'
const h = (type, props, ...children) => {
  const React = require('react')
  return children.length ? React.createElement(type, props, ...children) : React.createElement(type, props)
}

const TEXT = {
  zh: { summary: '配置网关地址、模型和 API Key。', viewLabel: 'Kmedia', boot: '启动中…', loadFailed: 'Kmedia 没有加载出来', loadFailedHint: '面板初始化失败；本地服务或代理不可用时也会出现在这里。', toolPending: '生成中', toolFailed: '生成失败', toolDownload: '下载', toolWorks: '作品', toolPreview: '点击预览大图', previewDialog: '图片预览', previewClose: '关闭预览' },
  en: { summary: 'Configure the gateway, models and API key.', viewLabel: 'Kmedia', boot: 'Starting…', loadFailed: 'Kmedia did not load', loadFailedHint: 'Panel initialisation failed; a missing local service or proxy shows up here too.', toolPending: 'Generating', toolFailed: 'Generation failed', toolDownload: 'Download', toolWorks: 'Works', toolPreview: 'Click to preview', previewDialog: 'Image preview', previewClose: 'Close preview' },
}
const translateWith = (translate) => (key) => {
  if (typeof translate === 'function') {
    try {
      const value = translate(key)
      if (typeof value === 'string' && value && value !== key) return value
    } catch { /* fall back to the built-in dictionary */ }
  }
  return TEXT.zh[key] ?? key
}

let panelRuntime = null
function panel() {
  const React = require('react')
  if (!panelRuntime) {
    const ReactDOM = require('react-dom')
    const api = createApi({ baseUrl: BACKEND, token: '' })
    const rawSaveConfig = api.saveConfig
    api.saveConfig = async (payload) => {
      const body = await rawSaveConfig(payload)
      syncConfigCache(body?.config)
      return body
    }
    setRuntime({ React, ReactDOM, api, embed: true })
    panelRuntime = { React, ReactDOM, api }
  }
  return panelRuntime
}

function usePanelStyles(enabled) {
  const React = require('react')
  React.useEffect(() => {
    if (!enabled || typeof document === 'undefined') return undefined
    let node = document.querySelector('style[data-kamente="panel"]')
    if (!node) {
      node = document.createElement('style')
      node.dataset.kamente = 'panel'
      document.head.appendChild(node)
    }
    // Hot module reload can keep the old tag: always replace it with this bundle's CSS.
    node.textContent = PANEL_CSS
    return undefined
  }, [enabled])
}

function Failure({ t, message }) {
  return h('div', { className: 'kc-root', style: { height: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 10, padding: 24, textAlign: 'center' } },
    h('strong', { style: { fontSize: 17 } }, t('loadFailed')),
    h('span', { style: { color: 'var(--text-2)' } }, t('loadFailedHint')),
    message ? h('code', { style: { maxWidth: 520, fontSize: 12, color: 'var(--text-3)', overflowWrap: 'anywhere' } }, message) : null)
}

function hostTheme() {
  const attr = document.documentElement.getAttribute('data-theme')
  if (attr === 'dark' || attr === 'light') return attr
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).backgroundColor)
  if (match) return (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3 < 128 ? 'dark' : 'light'
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function useHostTheme(props) {
  const React = require('react')
  const useHostThemeHook = typeof props?.useTheme === 'function' ? props.useTheme : null
  const scheme = useHostThemeHook ? useHostThemeHook()?.active?.colorScheme : null
  const fromHost = scheme === 'light' || scheme === 'dark' ? scheme : null
  const [theme, setTheme] = React.useState(fromHost ?? hostTheme)
  React.useEffect(() => {
    if (fromHost) return undefined
    const observer = new MutationObserver(() => setTheme(hostTheme()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    return () => observer.disconnect()
  }, [fromHost])
  return fromHost ?? theme
}

function MediaView(props) {
  const t = translateWith(props.t)
  const theme = useHostTheme(props)
  let ready = true
  let failure = null
  try { panel() } catch (error) { ready = false; failure = String(error?.message ?? error) }
  usePanelStyles(ready)
  if (!ready) return h(Failure, { t, message: failure })
  return h('div', { 'data-conversation-composer-overlay': '', style: { height: '100%', minHeight: 0, display: 'flex', flexDirection: 'column', overflow: 'hidden' } }, h(App, { initialTab: 'bench', initialMode: 'img', theme }))
}

function SettingsMount(props) {
  const React = require('react')
  const t = translateWith(props.t)
  const theme = useHostTheme(props)
  const { api } = panel()
  const [state, setState] = React.useState({ phase: 'loading' })
  const [draft, setDraft] = React.useState(null)
  const [busy, setBusy] = React.useState(null)
  React.useEffect(() => {
    let alive = true
    Promise.all([api.config(), api.caps(), api.ffmpeg().catch(() => null)])
      .then(([configBody, capsBody, ffmpegBody]) => {
        if (!alive) return
        setDraft(configBody.config)
        setState({ phase: 'ready', key: configBody.key, saved: configBody.config, caps: capsBody, ffmpeg: ffmpegBody, outputPath: configBody.outputDir ?? '' })
      })
      .catch((error) => alive && setState({ phase: 'error', error: String(error?.message ?? error) }))
    return () => { alive = false }
  }, [])
  usePanelStyles(state.phase === 'ready')
  if (props.view === 'summary') return h('div', { style: { color: 'var(--dsw-alias-label-secondary,#6b7280)', fontSize: 13 } }, t('summary'))
  if (state.phase === 'loading') return h('div', { style: { color: 'var(--dsw-alias-label-secondary,#6b7280)', fontSize: 13 } }, t('boot'))
  if (state.phase === 'error') return h(Failure, { t, message: state.error })
  const dirty = JSON.stringify(draft) !== JSON.stringify(state.saved)
  const patchState = (patch) => setState((current) => ({ ...current, ...patch }))
  return h('div', { className: 'kc-root', 'data-theme': theme, style: { height: 'auto', overflow: 'visible', padding: '4px 0 8px' } },
    h(SettingsForm, {
      value: draft, caps: state.caps, keyState: state.key, ffmpeg: state.ffmpeg, outputPath: state.outputPath, compact: true, busy, dirty,
      onChange: (patch) => setDraft((current) => ({ ...current, ...patch })),
      onSave: async (payload) => {
        setBusy('save')
        try {
          const body = await api.saveConfig(payload)
          setDraft(body.config)
          patchState({ key: body.key, saved: body.config, outputPath: body.outputDir ?? state.outputPath })
          return body
        } finally { setBusy(null) }
      },
      onTest: (payload) => api.test(payload),
      onRevealKey: () => api.revealKey(),
      onRevealOutput: () => api.revealOutput(),
      onClearKey: async () => { setBusy('clear'); try { const body = await api.saveConfig({ clearApiKey: true }); patchState({ key: body.key }) } finally { setBusy(null) } },
      onRefreshCaps: async () => { setBusy('caps'); try { const body = await api.refreshCaps(); patchState({ caps: body }); return body } finally { setBusy(null) } },
      onDeleteWorks: async () => {
        const body = await api.deleteOutputDir()
        if (body?.ok !== false) window.dispatchEvent(new Event('kamente:output-cleared'))
        return body
      },
      onInstallFfmpeg: async () => { setBusy('install'); try { const body = await api.installFfmpeg(); if (body?.install) patchState({ ffmpeg: { ...(state.ffmpeg ?? {}), install: body.install } }); return body } finally { setBusy(null) } },
      onFfmpegStatus: async () => { const body = await api.ffmpeg(); patchState({ ffmpeg: body }); return body },
    }))
}

// --- Chat tool cards ---------------------------------------------------------
const workCache = new Map()
const workInflight = new Map()
function readArgs(block) {
  return block ? block.args ?? block.arguments ?? block.input ?? block.parameters ?? null : null
}
function readResult(block) {
  if (!block) return null
  const parse = (text) => { try { return JSON.parse(text) } catch { return null } }
  const parts = Array.isArray(block.content) ? block.content : Array.isArray(block.result?.content) ? block.result.content : null
  if (parts) {
    const text = parts.find((item) => item?.type === 'text')?.text
    return text ? parse(text) : null
  }
  const raw = block.result ?? block.output ?? block.value ?? null
  if (!raw) return null
  return typeof raw === 'string' ? parse(raw) : typeof raw === 'object' ? raw : null
}
function loadWork(id) {
  if (!id) return Promise.resolve(null)
  if (workCache.has(id)) return Promise.resolve(workCache.get(id))
  if (workInflight.has(id)) return workInflight.get(id)
  const request = fetch(`${BACKEND}/works/${encodeURIComponent(id)}`).then((res) => res.ok ? res.json() : null).then((body) => {
    if (body?.work) workCache.set(id, body.work)
    return body?.work ?? null
  }).catch(() => null).finally(() => workInflight.delete(id))
  workInflight.set(id, request)
  return request
}
function useWork(id) {
  const React = require('react')
  const [work, setWork] = React.useState(id ? workCache.get(id) ?? null : null)
  React.useEffect(() => {
    if (!id || workCache.has(id)) return undefined
    let alive = true
    loadWork(id).then((next) => { if (alive && next) setWork(next) })
    return () => { alive = false }
  }, [id])
  return id ? workCache.get(id) ?? work : null
}

const HOST_CSS = [
  '.km-tool{display:flex;gap:10px;align-items:center;min-width:0;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#d0d7de);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);color:var(--dsw-alias-label-primary,#1f2328)}',
  '.km-tool-thumb{position:relative;width:96px;height:54px;flex:none;display:grid;place-items:center;padding:0;border:0;border-radius:6px;overflow:hidden;background:var(--dsw-alias-bg-layer-3,#eceff3);color:inherit}',
  '.km-tool-thumb:not(:disabled){cursor:zoom-in}.km-tool-thumb img{width:100%;height:100%;object-fit:cover;display:block}',
  '.km-tool-zoom{position:absolute;inset:0;display:grid;place-items:center;background:rgba(8,10,13,.45);color:#fff;opacity:0;transition:opacity .12s;pointer-events:none}.km-tool-thumb:hover .km-tool-zoom,.km-tool-thumb:focus-visible .km-tool-zoom{opacity:1}',
  '.km-tool-body{min-width:0;flex:1;display:flex;flex-direction:column;gap:2px}.km-tool-title{overflow:hidden;font-size:12.5px;white-space:nowrap;text-overflow:ellipsis}.km-tool-meta{color:var(--dsw-alias-label-secondary,#6b7280);font-size:11.5px}',
  '.km-tool-acts{display:flex;flex:none;gap:6px}.km-tool-acts a{padding:4px 8px;border:1px solid var(--dsw-alias-border-l2,#d0d7de);border-radius:6px;color:var(--dsw-alias-brand-primary,#2f6fed);font-size:12px;text-decoration:none;white-space:nowrap}.km-tool-acts a:hover{background:var(--dsw-alias-bg-layer-2,#f7f8fa)}.km-tool-wait{opacity:.6;font-size:11px}.km-tool-err{color:var(--dsw-alias-state-error-primary,#cf222e);font-size:12px}',
  '.kc-shot-caption{position:fixed;left:50%;bottom:8px;z-index:1001;display:flex;align-items:flex-start;gap:8px;max-width:min(760px,calc(100vw - 96px));padding:3px 12px 4px;border-radius:12px;background:rgba(8,10,13,.72);color:#eef1f5;font:400 12px/18px inherit;transform:translateX(-50%);pointer-events:none}',
  '.kc-shot-caption .p{min-width:0;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}.kc-shot-caption .m{flex:none;color:#a9b3c0;white-space:nowrap}body:has(.kc-shot-caption) [role="dialog"][aria-modal="true"]:not(.k-lb-box) div:has(>img){padding-bottom:96px}',
  '.km-pill-wrap{position:relative;display:inline-flex;align-items:center}.km-pill-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;padding:0;border:0;border-radius:var(--dsw-radius-sm,8px);background:transparent;color:var(--dsw-alias-label-secondary,#4b5563);cursor:pointer;transition:background .12s,color .12s}',
  '.km-pill-btn:hover:not(:disabled),.km-pill-btn.open{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));color:var(--dsw-alias-label-primary,#111827)}.km-pill-btn:focus-visible{outline:2px solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4c78ff));outline-offset:1px}',
  '.km-pill-menu{position:fixed;z-index:1000;box-sizing:border-box;width:188px;max-width:calc(100vw - 24px);max-height:min(360px,calc(100vh - 48px));overflow:auto;padding:4px;border:0;border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-3,#fff);box-shadow:0 0 0 1px rgba(15,23,42,.06),0 3px 8px rgba(0,0,0,.04),0 0 20px rgba(0,0,0,.05);color:var(--dsw-alias-label-primary,#111827)}',
  '.km-pill-hd{display:flex;align-items:baseline;gap:6px;padding:8px 8px 3px;color:var(--dsw-alias-label-tertiary,#6b7280);font-size:12px;line-height:18px}.km-pill-hd small{margin-left:auto;color:var(--dsw-alias-label-caption,#9ca3af)}',
  '.km-pill-opt{display:flex;align-items:center;gap:6px;width:100%;min-height:34px;padding:5px 7px;border:0;border-radius:var(--dsw-radius-md,12px);background:none;font:inherit;font-size:13px;line-height:18px;text-align:left;cursor:pointer}.km-pill-opt:hover:not(:disabled),.km-pill-opt:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));outline:none}.km-pill-opt:disabled{opacity:.55}',
  '.km-pill-name{flex:1;min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}.km-pill-tick{width:14px;height:14px;flex:none}.km-pill-spin{width:13px;height:13px;flex:none;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2,#e5e7eb);border-top-color:var(--dsw-alias-state-business-primary,#4c78ff);animation:km-pill-spin .7s linear infinite}@keyframes km-pill-spin{to{transform:rotate(360deg)}}.km-pill-err{margin:3px;padding:6px 7px;border-radius:8px;background:rgba(239,68,68,.08);color:var(--dsw-alias-state-error-primary,#ef4444);font-size:11px;line-height:16px;word-break:break-all}',
].join('\n')

function ensureHostStyle() {
  if (typeof document === 'undefined' || document.getElementById('kamente-host-style')) return
  const style = document.createElement('style')
  style.id = 'kamente-host-style'
  style.textContent = HOST_CSS
  document.head.appendChild(style)
}

function ZoomIcon() {
  return h('svg', { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', 'aria-hidden': 'true' }, h('circle', { cx: 10.5, cy: 10.5, r: 6.5 }), h('path', { d: 'M15.4 15.4 21 21M10.5 7.5v6M7.5 10.5h6' }))
}

function ToolWorkCard({ t, args, result, block }) {
  ensureHostStyle()
  const workId = result?.workId ?? null
  const work = useWork(workId)
  const poster = work?.poster?.url ?? work?.files?.find((file) => file.url)?.url ?? ''
  const prompt = work?.prompt ?? args?.prompt ?? ''
  const parts = []
  if (work?.params?.width) parts.push(sizeText(work.params.width, work.params.height))
  else if (args?.width) parts.push(`${args.width}×${args.height || ''}`)
  if (work?.durationSec) parts.push(`${Number(work.durationSec).toFixed(1)} 秒`)
  const failed = result?.ok === false || block?.isError === true
  const previewable = !failed && Boolean(workId)
  const preview = () => {
    if (!previewable) return
    const ready = work ?? workCache.get(workId)
    if (ready) return openShot(ready)
    loadWork(workId).then((next) => next && openShot(next))
  }
  return h('div', { className: 'km-tool' },
    h('button', { type: 'button', className: 'km-tool-thumb', 'aria-label': previewable ? t('toolPreview') : undefined, title: previewable ? t('toolPreview') : undefined, disabled: !previewable, onClick: preview },
      poster ? h('img', { src: poster, alt: '' }) : h('span', { className: 'km-tool-wait' }, t('toolPending')),
      poster && previewable ? h('span', { className: 'km-tool-zoom', 'aria-hidden': 'true' }, h(ZoomIcon)) : null),
    h('div', { className: 'km-tool-body' },
      h('div', { className: `km-tool-title${failed ? ' km-tool-err' : ''}` }, failed ? result?.message ?? t('toolFailed') : prompt || t('toolPending')),
      failed ? null : h('div', { className: 'km-tool-meta' }, parts.join(' · '))),
    h('div', { className: 'km-tool-acts' },
      work?.files?.[0]?.downloadUrl ? h('a', { href: work.files[0].downloadUrl, download: true, onClick: (event) => event.stopPropagation() }, t('toolDownload')) : null))
}

function ToolWorksCard({ t, result }) {
  ensureHostStyle()
  const items = Array.isArray(result?.items) ? result.items : []
  const first = items[0] ?? result?.work ?? null
  return h('div', { className: 'km-tool' }, h('div', { className: 'km-tool-body' },
    h('div', { className: 'km-tool-title' }, first?.prompt || t('toolWorks')),
    h('div', { className: 'km-tool-meta' }, items.length ? `${items.length} 条作品` : '')))
}

function makeToolView(kind) {
  return function ToolView(props) {
    const t = translateWith()
    const result = readResult(props.block)
    return kind === 'works' ? h(ToolWorksCard, { t, result }) : h(ToolWorkCard, { t, args: readArgs(props.block), result, block: props.block })
  }
}

// --- Chat image preview lives in the host-wide layer too ---------------------
let shotWork = null
const shotListeners = new Set()
const emitShot = () => { for (const listener of shotListeners) { try { listener(shotWork) } catch { /* keep other listeners alive */ } } }
function useShotWork() {
  const React = require('react')
  const [value, setValue] = React.useState(shotWork)
  React.useEffect(() => {
    const listener = (next) => setValue(next)
    shotListeners.add(listener)
    setValue(shotWork)
    return () => shotListeners.delete(listener)
  }, [])
  return value
}
function openShot(work) { if (!work) return; shotWork = work; emitShot() }
function closeShot() { if (!shotWork) return; shotWork = null; emitShot() }
let hostLightboxCache
function hostLightbox() {
  if (hostLightboxCache !== undefined) return hostLightboxCache
  try {
    const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
    hostLightboxCache = typeof primitives?.ImageLightbox === 'function' ? primitives.ImageLightbox : null
  } catch { hostLightboxCache = null }
  return hostLightboxCache
}

function ShotCaption({ prompt, meta }) {
  const React = require('react')
  const ReactDOM = require('react-dom')
  if ((!prompt && !meta) || !document.body || typeof ReactDOM?.createPortal !== 'function') return null
  return ReactDOM.createPortal(h('div', { className: 'kc-shot-caption', 'aria-hidden': 'true' }, prompt ? h('span', { className: 'p' }, prompt) : null, meta ? h('span', { className: 'm' }, meta) : null), document.body)
}

function ShotPreviewLayer() {
  const React = require('react')
  ensureHostStyle()
  const work = useShotWork()
  const files = React.useMemo(() => work === null ? [] : mainFiles(work).filter((file) => String(file.mime ?? '').startsWith('image/')), [work])
  const [at, setAt] = React.useState(0)
  const playable = work !== null && isPlayable(work)
  const native = hostLightbox()
  React.useEffect(() => { setAt(0) }, [work])
  React.useEffect(() => {
    if (work === null || playable || files.length < 2) return undefined
    const onKey = (event) => {
      if (event.defaultPrevented || document.activeElement?.closest?.('[data-menu-popup],[role="menu"]')) return
      if (event.key === 'ArrowLeft') setAt((index) => (index - 1 + files.length) % files.length)
      if (event.key === 'ArrowRight') setAt((index) => (index + 1) % files.length)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [work, playable, files.length])
  if (work === null) return null
  const file = files[Math.min(at, Math.max(0, files.length - 1))] ?? null
  if (!file) return null
  const prompt = work.prompt ?? ''
  const size = work.params?.width && work.params?.height ? sizeText(work.params.width, work.params.height) : ''
  if (native && !playable) {
    const t = translateWith()
    const counter = files.length > 1 ? `${at + 1} / ${files.length}` : ''
    return h(React.Fragment, null,
      h(native, { src: file.url, alt: prompt, labels: { dialog: counter ? `${t('previewDialog')}（${counter}）` : t('previewDialog'), close: t('previewClose') }, onClose: closeShot }),
      h(ShotCaption, { prompt, meta: [size, counter].filter(Boolean).join(' · ') }))
  }
  return h('div', { className: 'kc-root k-layer', 'data-theme': hostTheme() }, h(IconSprite), h(Lightbox, { work, files, index: at, onClose: closeShot }))
}

// --- Composer model pills ----------------------------------------------------
const configCache = { value: null, error: null, at: 0, loading: null, listeners: new Set() }
const notifyConfig = () => { for (const listener of configCache.listeners) { try { listener() } catch { /* ignore */ } } }
function readConfig({ force = false } = {}) {
  if (!force && configCache.loading) return configCache.loading
  if (!force && configCache.value && Date.now() - configCache.at < 1500) return Promise.resolve(configCache.value)
  configCache.loading = fetch(`${BACKEND}/config`, { cache: 'no-store' }).then((res) => {
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    return res.json()
  }).then((body) => {
    configCache.value = { config: body?.config ?? {}, caps: body?.caps ?? null }
    configCache.error = null
    configCache.at = Date.now()
    notifyConfig()
    return configCache.value
  }).catch((error) => {
    configCache.error = String(error?.message ?? error)
    notifyConfig()
    throw error
  }).finally(() => { configCache.loading = null })
  return configCache.loading
}
function syncConfigCache(config) {
  if (!config) return
  configCache.value = { config, caps: configCache.value?.caps ?? null }
  configCache.at = Date.now()
  configCache.error = null
  notifyConfig()
}
function useKmediaConfig() {
  const React = require('react')
  const [, setTick] = React.useState(0)
  React.useEffect(() => {
    const listener = () => setTick((value) => value + 1)
    configCache.listeners.add(listener)
    readConfig().catch(() => {})
    const onVisible = () => { if (document.visibilityState === 'visible') readConfig().catch(() => {}) }
    document.addEventListener('visibilitychange', onVisible)
    return () => { configCache.listeners.delete(listener); document.removeEventListener('visibilitychange', onVisible) }
  }, [])
  return configCache.value
}

const PILL_ICON = {
  image: [['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }], ['circle', { cx: 8.5, cy: 9.5, r: 1.5 }], ['path', { d: 'M4 18l5-4 4 3 3-2 4 3' }]],
  video: [['rect', { x: 3, y: 4, width: 18, height: 16, rx: 2 }], ['path', { d: 'M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4' }]],
}
function PillIcon({ kind }) {
  return h('svg', { width: 15, height: 15, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, ...(PILL_ICON[kind] ?? []).map(([tag, attrs], index) => h(tag, { key: index, ...attrs })))
}
function pillOptions(caps, kind, keep) {
  const options = (caps ? shelfOptions(caps, kind, keep) : []).map((entry) => ({ value: entry.id, label: entry.label ?? entry.id }))
  if (keep && !options.some((option) => option.value === keep)) options.unshift({ value: keep, label: caps?.models?.[keep]?.label ?? keep })
  return options
}

function KmediaPill({ kind, snapshot, options }) {
  const React = require('react')
  const ReactDOM = require('react-dom')
  ensureHostStyle()
  const [open, setOpen] = React.useState(false)
  const [pending, setPending] = React.useState(null)
  const [error, setError] = React.useState('')
  const [pos, setPos] = React.useState(null)
  const button = React.useRef(null)
  const menu = React.useRef(null)
  const config = snapshot.config ?? {}
  const current = kind === 'image' ? config.imageModel : config.videoModel
  const label = options.find((option) => option.value === current)?.label ?? current ?? ''
  const title = kind === 'image' ? '图片默认模型' : '视频默认模型'
  const place = React.useCallback(() => {
    const rect = button.current?.getBoundingClientRect()
    if (!rect) return
    setPos({ right: Math.max(8, window.innerWidth - rect.right), ...(rect.top >= 300 ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }) })
  }, [])
  React.useEffect(() => {
    if (!open) { setPos(null); return undefined }
    place()
    const onPointer = (event) => { if (event.target instanceof Node && (button.current?.contains(event.target) || menu.current?.contains(event.target))) return; setOpen(false) }
    const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); setOpen(false); button.current?.focus?.() } }
    document.addEventListener('mousedown', onPointer, true)
    document.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => { document.removeEventListener('mousedown', onPointer, true); document.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true) }
  }, [open, place])
  React.useEffect(() => {
    if (!open || !pos) return
    const node = menu.current?.querySelector('[aria-checked="true"]') ?? menu.current?.querySelector('.km-pill-opt')
    node?.focus?.({ preventScroll: true })
  }, [open, pos])
  const choose = async (option) => {
    if (pending !== null) return
    if (option.value === current) { setOpen(false); return }
    setPending(option.value); setError('')
    try {
      const res = await fetch(`${BACKEND}/config`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(kind === 'image' ? { imageModel: option.value } : { videoModel: option.value }) })
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`)
      syncConfigCache(body?.config)
      setOpen(false)
    } catch (cause) { setError(String(cause?.message ?? cause)) } finally { setPending(null) }
  }
  const onMenuKey = (event) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const items = [...(menu.current?.querySelectorAll('.km-pill-opt:not(:disabled)') ?? [])]
    if (!items.length) return
    event.preventDefault()
    const at = items.indexOf(document.activeElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 : event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length
    items[next]?.focus?.()
  }
  const menuNode = open && pos ? ReactDOM.createPortal(
    h('div', { className: 'km-pill-menu', role: 'menu', 'aria-label': title, style: { ...pos }, ref: menu, onKeyDown: onMenuKey },
      h('div', { className: 'km-pill-hd' }, title, h('small', null, '立即生效')),
      options.map((option) => h('button', { key: option.value, type: 'button', role: 'menuitemradio', 'aria-checked': String(option.value === current), className: 'km-pill-opt', disabled: pending !== null && pending !== option.value, onClick: () => choose(option) },
        h('span', { className: 'km-pill-name' }, option.label),
        pending === option.value ? h('span', { className: 'km-pill-spin', 'aria-hidden': 'true' }) : null,
        option.value === current ? h('svg', { className: 'km-pill-tick', viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' }, h('path', { d: 'M2.5 8.5l3.5 3.5 7-8' })) : null)),
      error ? h('div', { className: 'km-pill-err' }, error) : null), document.body) : null
  return h('span', { className: 'km-pill-wrap' },
    h('button', { type: 'button', ref: button, className: `km-pill-btn${open ? ' open' : ''}`, 'aria-haspopup': 'menu', 'aria-expanded': String(open), title: `${title}：${label}`, 'aria-label': `${title}：${label}`, onClick: () => { setError(''); setOpen((value) => !value) } }, h(PillIcon, { kind })), menuNode)
}

function ComposerPills() {
  const React = require('react')
  ensureHostStyle()
  const snapshot = useKmediaConfig()
  const config = snapshot?.config
  if (!config) return null
  const imageOptions = pillOptions(snapshot.caps, 'image', config.imageModel)
  const videoOptions = pillOptions(snapshot.caps, 'video', config.videoModel)
  const showImage = config.showImagePill === true && imageOptions.length > 0
  const showVideo = config.showVideoPill === true && videoOptions.length > 0
  if (!showImage && !showVideo) return null
  return h(React.Fragment, null,
    showImage ? h(KmediaPill, { key: 'image', kind: 'image', snapshot, options: imageOptions }) : null,
    showVideo ? h(KmediaPill, { key: 'video', kind: 'video', snapshot, options: videoOptions }) : null)
}

function OverlayView() {
  panel()
  usePanelStyles(true)
  const React = require('react')
  return h(React.Fragment, null, h(PreviewLayer, {}), h(ShotPreviewLayer, {}))
}

export function createPlugin() {
  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      for (const [id, dict] of [['zh', TEXT.zh], ['zh-CN', TEXT.zh], ['en', TEXT.en], ['en-US', TEXT.en]]) {
        try { ctx.locale.register('kamenteMedia', id, dict) } catch { /* a locale collision must not break the plugin */ }
      }
      const translate = () => ctx.locale.bind('kamenteMedia')
      ctx.slots.inject('conversation.view', () => ctx.slots.register(
        { name: 'conversation.view', id: 'kamente-media', order: 40, label: () => translateWith(translate())('viewLabel') },
        () => h(MediaView, { t: translate() })))
      try {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register({ name: 'shell.overlay', id: 'kamente-media-preview', order: 40 }, OverlayView))
      } catch (error) { console.error('[kamente] shell.overlay is unavailable:', error) }
      for (const [tool, kind] of [['kamente_image', 'work'], ['kamente_video', 'work'], ['kamente_render', 'work'], ['kamente_works', 'works']]) {
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: tool }, makeToolView(kind)))
      }
      ctx.slots.inject('plugins.row.config', () => ctx.slots.register({ name: 'plugins.row.config', key: '@kamente/dsh-media-dev#kamente-media-dev', locale: 'kamenteMedia' }, SettingsMount))
      try {
        ctx.slots.inject('conversation.input.right', () => ctx.slots.register({ name: 'conversation.input.right', id: 'kamente-model-pill', order: 30 }, () => h(ComposerPills)))
      } catch (error) { console.error('[kamente] conversation.input.right is unavailable:', error) }
      ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register({ name: 'plugins.bundle.config', key: '@kamente/dsh-media-dev', locale: 'kamenteMedia' }, SettingsMount))
    },
  }
}
