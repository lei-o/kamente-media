/**
 * Kamente Media — browser half SOURCE.
 *
 * `scripts/build-client.mjs` bundles this file, `panel/*.js` and the two panel
 * stylesheets into the shipped `client.js`:
 *
 *   node scripts/build-client.mjs
 *
 * The bundle is one self-contained browser artifact, because that is the shape a
 * DSH client plugin has: the page origin is `dsh-app://app` and nothing under a
 * plugin HTTP route is served as an ES module, so a client half cannot pull its
 * own files in at runtime.
 */

import { setRuntime } from './panel/runtime.js'
import { createApi, shelfOptions } from './panel/data.js'
import { PANEL_CSS } from './panel/css.js'
import { BUILD } from './panel/build.js'
import { App } from './panel/app.js'
import { SettingsForm } from './panel/settings.js'
import { PreviewLayer } from './panel/overlay.js'

const BACKEND = '/kamente-media/api'

/**
 * The client-half's own elements: `React.createElement` straight from the host
 * module table, so registration wrappers and error screens never depend on the
 * panel runtime being initialised yet.
 */
function h(type, props, ...children) {
  const React = require('react')
  return children.length === 0 ? React.createElement(type, props) : React.createElement(type, props, ...children)
}

const TEXT = {
  zh: {
    summary: '配置网关地址、模型和 API Key。',
    viewLabel: 'Kmedia',
    pageTitle: 'Kmedia',
    pageHint: '在这里配置中转网关、API Key 与默认模型；保存后工具立刻生效。',
    boot: '启动中…',
    loadFailed: 'Kmedia 没有加载出来',
    loadFailedHint: '面板初始化失败；本地服务或代理不可用时也会出现在这里。',
    retry: '重试',
    toolPending: '生成中',
    toolFailed: '生成失败',
    toolOpen: '打开 Kmedia',
    toolDownload: '下载',
    toolWorks: '作品',
  },
  en: {
    summary: 'Configure the gateway, models and API key.',
    viewLabel: 'Kmedia',
    pageTitle: 'Kmedia',
    pageHint: 'Configure the gateway, API key and default models here; saved changes apply immediately.',
    boot: 'Starting…',
    loadFailed: 'Kmedia did not load',
    loadFailedHint: 'Panel initialisation failed; a missing local service or proxy shows up here too.',
    retry: 'Retry',
    toolPending: 'generating',
    toolFailed: 'Generation failed',
    toolOpen: 'Open Kmedia',
    toolDownload: 'Download',
    toolWorks: 'Works',
  },
}

function translateWith(translate) {
  return (key) => {
    if (typeof translate === 'function') {
      try {
        const value = translate(key)
        if (typeof value === 'string' && value !== key && value !== '') return value
      } catch {
        /* fall through to the built-in dictionary */
      }
    }
    return TEXT.zh[key] ?? key
  }
}

/**
 * The workspace: one API client for the proxy and the host React instance, wired
 * into the panel modules' runtime bridge. Built once, on first use.
 */
let panelRuntime = null

function panel() {
  const React = require('react')
  if (!panelRuntime) {
    // A floating layer (preview, sheets) is portalled to <body> so the host's
    // pane cannot clip it: `position: fixed` is only window-fixed when no
    // ancestor transforms or clips it. The host hands us its react-dom too.
    const ReactDOM = require('react-dom')
    const api = createApi({ baseUrl: BACKEND, token: '' })
    // 设置页保存后把同一份 config 推回胶囊的缓存：开关关/开、模型改没改，
    // 输入框那边立刻跟上，不用等下一次窗口可见。
    const rawSaveConfig = api.saveConfig
    api.saveConfig = async (payload) => {
      const body = await rawSaveConfig(payload)
      syncConfigCache(body?.config)
      return body
    }
    setRuntime({ React, ReactDOM, api, embed: true })
    panelRuntime = { React, App, SettingsForm, api }
  }
  return panelRuntime
}

/** The panel styles are bundled as text and mounted under the host document. */
function usePanelStyles(enabled) {
  const React = require('react')
  React.useEffect(() => {
    if (!enabled) return undefined
    const nodes = []
    for (const [key, text] of Object.entries(PANEL_CSS)) {
      const tag = `style[data-kamente="panel-${key}"]`
      if (document.querySelector(tag)) continue
      const style = document.createElement('style')
      style.dataset.kamente = `panel-${key}`
      style.textContent = text
      document.head.appendChild(style)
      nodes.push(style)
    }
    return () => nodes.forEach((node) => node.remove())
  }, [enabled])
}

function Failure({ t, message }) {
  return h(
    'div',
    {
      style: {
        height: '100%',
        minHeight: '320px',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        gap: '10px',
        padding: '24px',
        color: 'var(--dsw-alias-label-secondary, #6b7280)',
        fontSize: '13px',
        textAlign: 'center',
      },
    },
    h('div', { style: { fontWeight: 600, color: 'var(--dsw-alias-label-primary, #1f2328)' } }, t('loadFailed')),
    h('div', null, t('loadFailedHint')),
    message ? h('div', { style: { fontSize: '12px', opacity: 0.7, maxWidth: '520px' } }, message) : null,
  )
}

/** Host light/dark, so the canvas uses its own tokens in the right theme. */
function hostTheme() {
  const attr = document.documentElement.getAttribute('data-theme')
  if (attr === 'dark' || attr === 'light') return attr
  try {
    const bg = getComputedStyle(document.body).backgroundColor
    const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg)
    if (match) {
      const luminance = (Number(match[1]) + Number(match[2]) + Number(match[3])) / 3
      return luminance < 128 ? 'dark' : 'light'
    }
  } catch {
    /* fall through */
  }
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function useHostTheme() {
  const React = require('react')
  const [theme, setTheme] = React.useState(hostTheme)
  React.useEffect(() => {
    const observer = new MutationObserver(() => setTheme(hostTheme()))
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'style'] })
    return () => observer.disconnect()
  }, [])
  return theme
}

/** The conversation view: the React workspace, sized by the panel slot. */
function MediaView(props) {
  const t = translateWith(props.t)
  const theme = useHostTheme()

  let ready = null
  let failure = null
  try {
    ready = panel()
  } catch (error) {
    failure = String(error?.message ?? error)
    console.error('[kamente] panel init failed:', error)
  }

  usePanelStyles(ready !== null)

  if (failure) return h(Failure, { t, message: failure })
  return h(
    'div',
    { style: { height: '100%', minHeight: '480px', display: 'flex', flexDirection: 'column', overflow: 'hidden' } },
    h(ready.App, { initialTab: 'work', initialMode: 'img', theme }),
  )
}

// ------------------------------------------------------------- settings row

/**
 * The plugin page's configuration row: fetches config + caps, then renders the
 * exact SettingsForm the panel's 设置 tab renders (DEV-SPEC M13).
 */
function SettingsMount(props) {
  const React = require('react')
  const t = translateWith(props.t)
  const { api, SettingsForm: Form } = panel()
  const [state, setState] = React.useState({ phase: 'loading' })
  const [draft, setDraft] = React.useState(null)
  const [busy, setBusy] = React.useState(null)

  React.useEffect(() => {
    let alive = true
    Promise.all([api.config(), api.caps(), api.ffmpeg().catch(() => null)])
      .then(([configBody, capsBody, ffmpegBody]) => {
        if (!alive) return
        setDraft(configBody.config)
        setState({
          phase: 'ready',
          key: configBody.key,
          saved: configBody.config,
          caps: capsBody,
          ffmpeg: ffmpegBody,
          outputPath: configBody.outputDir ?? '',
        })
      })
      .catch((error) => {
        if (alive) setState({ phase: 'error', error: String(error?.message ?? error) })
      })
    return () => {
      alive = false
    }
  }, [])

  usePanelStyles(state.phase === 'ready')

  if (props.view === 'summary') {
    return h('div', { style: { color: 'var(--dsw-alias-label-secondary, #6b7280)', fontSize: '13px' } }, t('summary'))
  }
  if (state.phase === 'loading') {
    return h('div', { style: { color: 'var(--dsw-alias-label-secondary, #6b7280)', fontSize: '13px' } }, t('boot'))
  }
  if (state.phase === 'error') return h(Failure, { t, message: state.error })

  const dirty = JSON.stringify(draft) !== JSON.stringify(state.saved)

  return h(
    'div',
    { className: 'kc-root', 'data-theme': 'dark', style: { padding: '4px 0 8px' } },
    h(Form, {
      value: draft,
      caps: state.caps,
      keyState: state.key,
      ffmpeg: state.ffmpeg,
      outputPath: state.outputPath,
      busy,
      dirty,
      compact: true,
      onChange: (patch) => setDraft((current) => ({ ...current, ...patch })),
      onSave: async (payload) => {
        setBusy('save')
        try {
          const body = await api.saveConfig(payload)
          setDraft(body.config)
          setState((current) => ({
            ...current,
            key: body.key,
            saved: body.config,
            outputPath: body.outputDir ?? current.outputPath,
          }))
          // The caller reports `patch.ok === false` as "重开窗口后同步" rather
          // than a bare 已保存 (see panel/settings.js).
          return body
        } finally {
          setBusy(null)
        }
      },
      onTest: (payload) => api.test(payload),
      onRevealKey: () => api.revealKey(),
      onInstallFfmpeg: async () => {
        setBusy('install')
        try {
          const body = await api.installFfmpeg()
          if (body?.install) setState((current) => ({ ...current, ffmpeg: { ...(current.ffmpeg ?? {}), install: body.install } }))
          return body
        } finally {
          setBusy(null)
        }
      },
      onFfmpegStatus: async () => {
        const body = await api.ffmpeg()
        setState((current) => ({ ...current, ffmpeg: body }))
        return body
      },
      onClearKey: async () => {
        setBusy('clear')
        try {
          const body = await api.saveConfig({ clearApiKey: true })
          setState((current) => ({ ...current, key: body.key }))
        } finally {
          setBusy(null)
        }
      },
      onRefreshCaps: async () => {
        setBusy('caps')
        try {
          const body = await api.refreshCaps()
          setState((current) => ({ ...current, caps: body }))
          return body
        } finally {
          setBusy(null)
        }
      },
      onRevealOutput: () => api.revealOutput(),
    }),
  )
}

// ------------------------------------------------------------- tool cards

const workCache = new Map()

function readArgs(block) {
  if (!block) return null
  return block.args ?? block.arguments ?? block.input ?? block.parameters ?? null
}

function readResult(block) {
  if (!block) return null
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }
  // DSH 的 settled 块是 ToolResultNode（`{ kind:'tool-result', content, isError }`）：
  // 工具返回的 JSON 是 `content` 数组里的 text 块，不在 `result` 字段上。只认
  // `raw.content` 会把整个数组当成结果对象，`ok` 永远是 undefined。
  const parts = Array.isArray(block.content)
    ? block.content
    : Array.isArray(block.result?.content) ? block.result.content : null
  if (parts) {
    const text = parts.find((item) => item?.type === 'text')?.text
    return text ? parse(text) : null
  }
  const raw = block.result ?? block.output ?? block.value ?? null
  if (!raw) return null
  if (typeof raw === 'string') return parse(raw)
  return typeof raw === 'object' ? raw : null
}

function useWork(workId) {
  const React = require('react')
  const [work, setWork] = React.useState(workId ? workCache.get(workId) ?? null : null)
  React.useEffect(() => {
    if (!workId || workCache.has(workId)) return undefined
    let alive = true
    fetch(`${BACKEND}/works/${encodeURIComponent(workId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((body) => {
        if (!alive || !body?.work) return
        workCache.set(workId, body.work)
        setWork(body.work)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [workId])
  return workId ? workCache.get(workId) ?? work : null
}

const TOOL_STYLE_ID = 'kamente-toolcard-style'
const TOOL_CSS = `
  .kc-tool{display:flex;gap:10px;align-items:center;padding:8px 10px;border:1px solid var(--dsw-alias-border-l2,#d0d7de);border-radius:10px;background:var(--dsw-alias-bg-layer-1,#fff);min-width:0}
  .kc-tool-thumb{width:96px;height:54px;flex:none;border-radius:6px;overflow:hidden;background:var(--dsw-alias-bg-layer-3,#eceff3);display:grid;place-items:center}
  .kc-tool-thumb img{width:100%;height:100%;object-fit:cover;display:block}
  .kc-tool-body{min-width:0;display:flex;flex-direction:column;gap:2px}
  .kc-tool-title{font-size:12.5px;color:var(--dsw-alias-label-primary,#1f2328);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .kc-tool-meta{font-size:11.5px;color:var(--dsw-alias-label-secondary,#6b7280)}
  .kc-tool-acts{margin-left:auto;display:flex;gap:6px;flex:none}
  .kc-tool-acts a{font-size:12px;color:var(--dsw-alias-brand-primary,#2f6fed);text-decoration:none;padding:4px 8px;border-radius:6px;border:1px solid var(--dsw-alias-border-l2,#d0d7de);white-space:nowrap}
  .kc-tool-acts a:hover{background:var(--dsw-alias-bg-layer-2,#f7f8fa)}
  .kc-tool-err{color:var(--dsw-alias-state-error-primary,#cf222e);font-size:12px}
`

function ToolStyles() {
  return h('style', { id: TOOL_STYLE_ID, dangerouslySetInnerHTML: { __html: TOOL_CSS } })
}

function ToolWorkCard({ t, args, result, phase, block }) {
  const workId = result?.workId ?? null
  const work = useWork(workId)
  const poster = work?.poster?.url ?? (work?.kind === 'image' ? work?.files?.[0]?.url : '') ?? ''
  const prompt = work?.prompt ?? args?.prompt ?? ''
  const parts = []
  if (work?.params?.width) parts.push(`${work.params.width}×${work.params.height}`)
  else if (args?.width) parts.push(`${args.width}×${args.height}`)
  if (work?.durationSec) parts.push(`${Number(work.durationSec).toFixed(1)} 秒`)
  if (work?.kind === 'image' && work?.files?.length) parts.push(`${work.files.filter((f) => f.role === 'main').length} 张`)
  // Failure has exactly two sources: the tool's own structured `ok:false`, or the
  // host marking the call as errored. "Result exists but is not ok:true" is not a
  // failure signal — a settled block always exists, so that test fired on success.
  const failed = result?.ok === false || block?.isError === true

  return h(
    'div',
    { className: 'kc-tool' },
    h(ToolStyles),
    h(
      'div',
      { className: 'kc-tool-thumb' },
      poster ? h('img', { src: poster, alt: '' }) : h('span', { style: { fontSize: '11px', opacity: 0.6 } }, t('toolPending')),
    ),
    h(
      'div',
      { className: 'kc-tool-body' },
      h('div', { className: 'kc-tool-title' }, failed ? result?.message ?? t('toolFailed') : prompt || t('toolPending')),
      h('div', { className: 'kc-tool-meta' }, failed ? '' : parts.join(' · ')),
    ),
    h(
      'div',
      { className: 'kc-tool-acts' },
      // 不再渲染 `openUrl`：本地服务那个端口只提供 API，链接落到一张说明页，
      // 点开等于没打开。作品在 Kmedia 面板里看，工具卡只留缩略图和下载。
      work?.files?.[0]?.downloadUrl ? h('a', { href: work.files[0].downloadUrl, download: true }, t('toolDownload')) : null,
    ),
  )
}

function ToolWorksCard({ t, result }) {
  const items = Array.isArray(result?.items) ? result.items : []
  const first = items[0] ?? result?.work ?? null
  return h(
    'div',
    { className: 'kc-tool' },
    h(ToolStyles),
    h(
      'div',
      { className: 'kc-tool-body' },
      h('div', { className: 'kc-tool-title' }, first?.prompt || t('toolWorks')),
      h('div', { className: 'kc-tool-meta' }, items.length ? `${items.length} 条` : ''),
    ),
  )
}

function makeToolView(kind) {
  return function ToolView(props) {
    const t = translateWith()
    const args = readArgs(props.block)
    const result = readResult(props.block)
    if (kind === 'works') return h(ToolWorksCard, { t, result })
    return h(ToolWorkCard, { t, args, result, phase: props.phase, block: props.block })
  }
}

// ------------------------------------------------- composer model pills

/**
 * 输入框右侧的两颗胶囊：图片默认模型 / 视频默认模型。
 *
 * 读写都走本地服务的 `/config`（`config.json` 是权威副本），所以工具真正用的
 * 模型和胶囊显示的是同一份；`cordis.patch.yml` 仍由服务端在后台镜像。一颗模块级
 * 缓存让两颗胶囊和设置页共用同一次请求，任何一处写完都广播刷新。
 */
const configCache = { value: null, error: null, at: 0, loading: null, listeners: new Set() }

function notifyConfig() {
  for (const listener of configCache.listeners) {
    try {
      listener()
    } catch {
      /* 一个监听者出错不能连累胶囊 */
    }
  }
}

/** `{ config, caps }`；失败时保留上一次成功的值，只把 error 记下来。 */
function readConfig({ force = false } = {}) {
  if (!force && configCache.loading) return configCache.loading
  if (!force && configCache.value && Date.now() - configCache.at < 1500) return Promise.resolve(configCache.value)
  configCache.loading = fetch(`${BACKEND}/config`, { cache: 'no-store' })
    .then((res) => {
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return res.json()
    })
    .then((body) => {
      configCache.value = { config: body?.config ?? {}, caps: body?.caps ?? null }
      configCache.error = null
      configCache.at = Date.now()
      notifyConfig()
      return configCache.value
    })
    .catch((error) => {
      configCache.error = String(error?.message ?? error)
      notifyConfig()
      throw error
    })
    .finally(() => {
      configCache.loading = null
    })
  return configCache.loading
}

/** 设置页保存之后把同一份 config 塞回缓存，胶囊不用等下一次请求。 */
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
    const listener = () => setTick((tick) => tick + 1)
    configCache.listeners.add(listener)
    readConfig().catch(() => {})
    const onVisible = () => {
      if (document.visibilityState === 'visible') readConfig().catch(() => {})
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      configCache.listeners.delete(listener)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [])
  return configCache.value
}

const PILL_STYLE_ID = 'kamente-pill-style'
const PILL_CSS = `
  .kcp-wrap{position:relative;display:inline-flex;align-items:center}
  .kcp-btn{display:inline-flex;align-items:center;gap:5px;height:28px;padding:0 9px 0 8px;border:1px solid var(--dsw-alias-border-l2,#e5e7eb);border-radius:14px;background:var(--dsw-alias-bg-layer-3,#fff);color:var(--dsw-alias-label-secondary,#4b5563);font:inherit;font-size:13px;line-height:20px;cursor:pointer;transition:border-color .15s,color .15s;-webkit-user-select:none;user-select:none}
  .kcp-btn:hover:not(:disabled){border-color:var(--dsw-alias-label-dimmed,#9ca3af);color:var(--dsw-alias-label-primary,#111827)}
  .kcp-btn:focus-visible{outline:2px solid var(--dsw-alias-brand-primary,#4c78ff);outline-offset:1px}
  .kcp-btn.is-open{border-color:var(--dsw-alias-brand-primary,#4c78ff);color:var(--dsw-alias-label-primary,#111827)}
  .kcp-ico{flex:none;color:var(--dsw-alias-label-tertiary,#6b7280)}
  .kcp-btn.is-open .kcp-ico{color:var(--dsw-alias-brand-primary,#4c78ff)}
  .kcp-label{max-width:132px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .kcp-caret{flex:none;transition:transform .15s}
  .kcp-btn.is-open .kcp-caret{transform:rotate(180deg)}
  @container (max-width:700px){
    .kcp-label,.kcp-caret{display:none}
    .kcp-btn{width:28px;padding:0;justify-content:center}
  }
  /* 弹层照宿主的模型菜单（ModelSelect.module.css）那套材料，不自己发明一套：
     卡片 = radius 16 + 内边距 4 + elevation-prominent（描边走 border-l1）；
     行 = min-height 34、radius 12、13/18、gap 6；悬停 = interactive-bg-hover；
     选中不铺底色 —— 宿主那套「选中」只是行尾一枚 14px 的对勾。 */
  .kcp-menu{position:fixed;z-index:1000;min-width:min(240px,calc(100vw - 24px));max-width:min(320px,calc(100vw - 24px));padding:4px;border:0;border-radius:var(--dsw-radius-lg,16px);background:var(--dsw-alias-bg-layer-3,#fff);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1,rgba(15,23,42,.06));box-shadow:var(--dsw-elevation-prominent,0 0 0 1px rgba(15,23,42,.06),0 3px 8px rgba(0,0,0,.04),0 0 20px rgba(0,0,0,.05));color:var(--dsw-alias-label-primary,#111827);max-height:min(360px,calc(100vh - 48px));overflow-y:auto}
  .kcp-hd{display:flex;align-items:baseline;gap:6px;padding:8px 8px 3px}
  .kcp-hd b{font-size:12px;line-height:18px;font-weight:400;color:var(--dsw-alias-label-tertiary,#6b7280)}
  .kcp-hd span{font-size:12px;line-height:18px;color:var(--dsw-alias-label-caption,#9ca3af)}
  .kcp-opt{display:flex;width:100%;align-items:center;gap:6px;min-height:34px;padding:5px 7px;border:0;border-radius:var(--dsw-radius-md,12px);background:none;font:inherit;font-size:13px;line-height:18px;color:var(--dsw-alias-label-primary,#111827);text-align:left;cursor:pointer}
  .kcp-opt:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06))}
  .kcp-opt:focus-visible{background:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.06));outline:none}
  .kcp-opt:disabled{color:var(--dsw-alias-label-dimmed,#9ca3af);cursor:default}
  .kcp-opt.is-on{background:transparent}
  .kcp-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .kcp-tick{flex:none;display:grid;place-items:center;width:14px;height:14px;color:var(--dsw-alias-label-primary,#111827)}
  .kcp-spin{flex:none;width:14px;height:14px;border-radius:50%;border:1.5px solid var(--dsw-alias-border-l2,#e5e7eb);border-top-color:var(--dsw-alias-state-business-primary,#4c78ff);animation:kcp-spin .7s linear infinite}
  @keyframes kcp-spin{to{transform:rotate(360deg)}}
  .kcp-err{margin:3px;padding:6px 7px;border-radius:var(--dsw-radius-md,12px);background:var(--dsw-alias-interactive-bg-hover-danger,rgba(239,68,68,.08));color:var(--dsw-alias-state-error-primary,#ef4444);font-size:11px;line-height:16px;word-break:break-all}
`

function ensurePillStyle() {
  if (document.getElementById(PILL_STYLE_ID)) return
  const style = document.createElement('style')
  style.id = PILL_STYLE_ID
  style.textContent = PILL_CSS
  document.head.appendChild(style)
}

/**
 * 宿主 composer 的外层带 `will-change: transform`，`fixed` 会相对那个盒子解析；
 * 两个零尺寸探针取真实原点，菜单才不会因为侧栏而偏一段。
 */
function pillFixedOrigin(host) {
  const probe = (css) => {
    const element = document.createElement('div')
    element.style.cssText = `position:fixed;width:0;height:0;visibility:hidden;pointer-events:none;${css}`
    host.appendChild(element)
    const rect = element.getBoundingClientRect()
    element.remove()
    return rect
  }
  const topLeft = probe('left:0;top:0')
  return { left: topLeft.left, top: topLeft.top, bottom: probe('left:0;bottom:0').bottom }
}

/** 以胶囊为锚点：输入框在下半屏就向上弹，否则向下。 */
function pillAnchor(button) {
  const rect = button?.getBoundingClientRect()
  const host = button?.parentElement
  if (!rect || !host) return null
  const origin = pillFixedOrigin(host)
  const left = rect.left - origin.left
  if (rect.top >= 320) return { left, bottom: origin.bottom - rect.top + 6 }
  return { left, top: rect.bottom + 6 - origin.top }
}

/** 能力表 + 「更新模型」拉回来的可用列表，和设置页的模型下拉同一套规则。 */
function pillOptions(caps, kind, keep) {
  const entries = caps ? shelfOptions(caps, kind, keep) : []
  const options = entries.map((entry) => ({ value: entry.id, label: entry.label ?? entry.id }))
  if (keep && !options.some((option) => option.value === keep)) {
    options.unshift({ value: keep, label: caps?.models?.[keep]?.label ?? keep })
  }
  return options
}

const PILL_ICON = {
  image: [
    ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }],
    ['circle', { cx: '9', cy: '10', r: '1.6' }],
    ['path', { d: 'M4 18l5-4 4 3 3-2 4 3' }],
  ],
  video: [
    ['rect', { x: '3', y: '4', width: '18', height: '16', rx: '2' }],
    ['path', { d: 'M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4' }],
  ],
}

function PillIcon({ kind }) {
  return h(
    'svg',
    {
      className: 'kcp-ico',
      width: 14,
      height: 14,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      'aria-hidden': 'true',
    },
    ...(PILL_ICON[kind] ?? []).map(([tag, attrs], index) => h(tag, { key: index, ...attrs })),
  )
}

function KmediaPill({ kind, snapshot, options }) {
  const React = require('react')
  const [open, setOpen] = React.useState(false)
  const [pending, setPending] = React.useState(null)
  const [error, setError] = React.useState('')
  const [menuStyle, setMenuStyle] = React.useState(null)
  const buttonRef = React.useRef(null)
  const menuRef = React.useRef(null)
  const config = snapshot.config ?? {}
  const current = kind === 'image' ? config.imageModel : config.videoModel
  const label = options.find((option) => option.value === current)?.label ?? current ?? ''
  const title = kind === 'image' ? '图片默认模型' : '视频默认模型'
  const menuTitle = kind === 'image' ? '图片模型' : '视频模型'

  React.useEffect(() => {
    if (!open) {
      setMenuStyle(null)
      return undefined
    }
    const anchor = () => {
      const next = pillAnchor(buttonRef.current)
      if (next) setMenuStyle(next)
    }
    anchor()
    window.addEventListener('resize', anchor)
    return () => window.removeEventListener('resize', anchor)
  }, [open])

  React.useEffect(() => {
    if (!open) return undefined
    const onPointerDown = (event) => {
      const target = event.target
      if (!(target instanceof Node)) return
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      setOpen(false)
      buttonRef.current?.focus?.()
    }
    const onReflow = (event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) return
      const rect = buttonRef.current?.getBoundingClientRect()
      if (rect && (rect.bottom < 0 || rect.top > window.innerHeight)) {
        setOpen(false)
        return
      }
      const next = pillAnchor(buttonRef.current)
      if (next) setMenuStyle(next)
    }
    document.addEventListener('mousedown', onPointerDown, true)
    document.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('resize', onReflow)
    window.addEventListener('scroll', onReflow, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown, true)
      document.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('resize', onReflow)
      window.removeEventListener('scroll', onReflow, true)
    }
  }, [open])

  // 菜单打开后焦点落在当前项上，方向键在选项之间移动。
  React.useEffect(() => {
    if (!open || menuStyle === null) return
    const node = menuRef.current?.querySelector('.kcp-opt[aria-checked="true"]') ?? menuRef.current?.querySelector('.kcp-opt')
    node?.focus?.({ preventScroll: true })
  }, [open, menuStyle])

  const choose = async (option) => {
    if (pending !== null) return
    if (option.value === current) {
      setOpen(false)
      return
    }
    setPending(option.value)
    setError('')
    try {
      const res = await fetch(`${BACKEND}/config`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(kind === 'image' ? { imageModel: option.value } : { videoModel: option.value }),
      })
      const body = await res.json().catch(() => null)
      if (!res.ok) throw new Error(body?.message ?? `HTTP ${res.status}`)
      syncConfigCache(body?.config)
      setOpen(false)
    } catch (cause) {
      setError(String(cause?.message ?? cause))
    } finally {
      setPending(null)
    }
  }

  const onMenuKey = (event) => {
    const keys = ['ArrowDown', 'ArrowUp', 'Home', 'End']
    if (!keys.includes(event.key)) return
    const items = [...(menuRef.current?.querySelectorAll('.kcp-opt:not(:disabled)') ?? [])]
    if (items.length === 0) return
    event.preventDefault()
    const at = items.indexOf(document.activeElement)
    const nextKey = event.key
    const next =
      nextKey === 'Home'
        ? 0
        : nextKey === 'End'
          ? items.length - 1
          : nextKey === 'ArrowDown'
            ? (at + 1 + items.length) % items.length
            : (at - 1 + items.length) % items.length
    items[next]?.focus?.()
  }

  return h(
    'span',
    { className: 'kcp-wrap' },
    h(
      'button',
      {
        type: 'button',
        ref: buttonRef,
        className: `kcp-btn${open ? ' is-open' : ''}`,
        'aria-haspopup': 'menu',
        'aria-expanded': String(open),
        title,
        onClick: () => {
          setError('')
          setOpen((value) => !value)
        },
      },
      h(PillIcon, { kind }),
      h('span', { className: 'kcp-label' }, label),
      h(
        'svg',
        {
          className: 'kcp-caret',
          width: 10,
          height: 10,
          viewBox: '0 0 16 16',
          fill: 'none',
          stroke: 'currentColor',
          strokeWidth: 2,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
          'aria-hidden': 'true',
        },
        h('path', { d: 'M4 6l4 4 4-4' }),
      ),
    ),
    open && menuStyle !== null
      ? h(
          'div',
          {
            className: 'kcp-menu',
            role: 'menu',
            'aria-label': menuTitle,
            style: menuStyle,
            ref: menuRef,
            onKeyDown: onMenuKey,
          },
          h('div', { className: 'kcp-hd' }, h('b', null, menuTitle), h('span', null, '切换后立即生效')),
          options.map((option) =>
            h(
              'button',
              {
                key: option.value,
                type: 'button',
                role: 'menuitemradio',
                'aria-checked': String(option.value === current),
                className: `kcp-opt${option.value === current ? ' is-on' : ''}`,
                disabled: pending !== null && pending !== option.value,
                onClick: () => choose(option),
              },
              h('span', { className: 'kcp-name' }, option.label),
              pending === option.value ? h('span', { className: 'kcp-spin', 'aria-hidden': 'true' }) : null,
              option.value === current
                ? h(
                    'svg',
                    {
                      className: 'kcp-tick',
                      width: 14,
                      height: 14,
                      viewBox: '0 0 16 16',
                      fill: 'none',
                      stroke: 'currentColor',
                      strokeWidth: 1.8,
                      strokeLinecap: 'round',
                      strokeLinejoin: 'round',
                      'aria-hidden': 'true',
                    },
                    h('path', { d: 'M2.5 8.5l3.5 3.5 7-8' }),
                  )
                : null,
            ),
          ),
          error ? h('div', { className: 'kcp-err' }, error) : null,
        )
      : null,
  )
}

/** 一个槽位渲染两颗胶囊；两颗各有自己的开关，关掉那颗就整个不渲染（不留空位）。 */
function ComposerPills() {
  const React = require('react')
  const snapshot = useKmediaConfig()
  React.useEffect(() => {
    ensurePillStyle()
  }, [])
  const config = snapshot?.config
  if (!config) return null
  const caps = snapshot.caps
  const imageOptions = pillOptions(caps, 'image', config.imageModel)
  const videoOptions = pillOptions(caps, 'video', config.videoModel)
  const showImage = config.showImagePill === true && imageOptions.length > 0
  const showVideo = config.showVideoPill === true && videoOptions.length > 0
  if (!showImage && !showVideo) return null
  return h(
    React.Fragment,
    null,
    showImage ? h(KmediaPill, { key: 'image', kind: 'image', snapshot, options: imageOptions }) : null,
    showVideo ? h(KmediaPill, { key: 'video', kind: 'video', snapshot, options: videoOptions }) : null,
  )
}

export function createPlugin() {
  return {
    inject: ['slots', 'locale'],
    apply(ctx) {
      for (const [id, dict] of [
        ['zh', TEXT.zh],
        ['zh-CN', TEXT.zh],
        ['en', TEXT.en],
        ['en-US', TEXT.en],
      ]) {
        try {
          ctx.locale.register('kamenteMedia', id, dict)
        } catch {
          /* a locale collision must not take the page down */
        }
      }
      const translate = () => ctx.locale.bind('kamenteMedia')
      ctx.slots.inject('conversation.view', () =>
        ctx.slots.register(
          {
            name: 'conversation.view',
            id: 'kamente-media',
            order: 40,
            label: () => translateWith(translate())('viewLabel'),
          },
          () => h(MediaView, { t: translate() }),
        ),
      )
      // The enlarged view is a frame-wide surface. Drawing it inside the panel
      // only reaches the panel's stacking context, so the host toolbar and its
      // menus kept painting (and clicking) above the dimmed layer; `shell.overlay`
      // is the host's own layer for exactly this, above every column.
      try {
        ctx.slots.inject('shell.overlay', () =>
          ctx.slots.register({ name: 'shell.overlay', id: 'kamente-media-preview', order: 40 }, () => {
            panel()
            usePanelStyles(true)
            return h(PreviewLayer, {})
          }),
        )
      } catch (error) {
        // An older host without the slot must not take the whole panel down; the
        // preview then has nowhere to go and stays closed.
        console.error('[kamente] shell.overlay is unavailable:', error)
      }
      // Chat cards: a thumbnail, the real pixels, and a way into the canvas.
      for (const [tool, kind] of [
        ['kamente_image', 'work'],
        ['kamente_video', 'work'],
        ['kamente_render', 'work'],
        ['kamente_works', 'works'],
      ]) {
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({ name: 'tool.call.toolview', key: tool }, makeToolView(kind)))
      }
      ctx.slots.inject('plugins.row.config', () =>
        ctx.slots.register(
          { name: 'plugins.row.config', key: '@kamente/dsh-media-dev#kamente-media-dev', locale: 'kamenteMedia' },
          SettingsMount,
        ),
      )
      // 对话输入框右侧的两颗模型胶囊。槽位缺失（老宿主）不该连累整个面板。
      try {
        ctx.slots.inject('conversation.input.right', () =>
          ctx.slots.register(
            { name: 'conversation.input.right', id: 'kamente-model-pill', order: 30 },
            () => h(ComposerPills),
          ),
        )
      } catch (error) {
        console.error('[kamente] conversation.input.right is unavailable:', error)
      }
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register({ name: 'plugins.bundle.config', key: '@kamente/dsh-media-dev', locale: 'kamenteMedia' }, SettingsMount),
      )
    },
  }
}
