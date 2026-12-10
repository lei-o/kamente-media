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
import { createApi } from './panel/data.js'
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
    viewLabel: 'K画布',
    pageTitle: 'Kamente 媒体',
    pageHint: '在这里配置中转网关、API Key 与默认模型；保存后工具立刻生效。',
    boot: '启动中…',
    loadFailed: '画布没有加载出来',
    loadFailedHint: '面板初始化失败；本地服务或代理不可用时也会出现在这里。',
    retry: '重试',
    toolPending: '生成中',
    toolFailed: '生成失败',
    toolOpen: '打开画布',
    toolDownload: '下载',
    toolWorks: '作品',
  },
  en: {
    summary: 'Configure the gateway, models and API key.',
    viewLabel: 'K canvas',
    pageTitle: 'Kamente media',
    pageHint: 'Configure the gateway, API key and default models here; saved changes apply immediately.',
    boot: 'Starting…',
    loadFailed: 'The canvas did not load',
    loadFailedHint: 'Panel initialisation failed; a missing local service or proxy shows up here too.',
    retry: 'Retry',
    toolPending: 'generating',
    toolFailed: 'Generation failed',
    toolOpen: 'Open canvas',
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
  const raw = block.result ?? block.output ?? block.value ?? block.content ?? null
  if (!raw) return null
  const parse = (text) => {
    try {
      return JSON.parse(text)
    } catch {
      return null
    }
  }
  if (typeof raw === 'string') return parse(raw)
  if (Array.isArray(raw?.content)) {
    const text = raw.content.find((item) => item?.type === 'text')?.text
    return text ? parse(text) : null
  }
  if (typeof raw === 'object') return raw
  return null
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

function ToolWorkCard({ t, args, result, phase }) {
  const workId = result?.workId ?? null
  const work = useWork(workId)
  const poster = work?.poster?.url ?? (work?.kind === 'image' ? work?.files?.[0]?.url : '') ?? ''
  const prompt = work?.prompt ?? args?.prompt ?? ''
  const parts = []
  if (work?.params?.width) parts.push(`${work.params.width}×${work.params.height}`)
  else if (args?.width) parts.push(`${args.width}×${args.height}`)
  if (work?.durationSec) parts.push(`${Number(work.durationSec).toFixed(1)} 秒`)
  if (work?.kind === 'image' && work?.files?.length) parts.push(`${work.files.filter((f) => f.role === 'main').length} 张`)
  const failed = result?.ok === false || (phase === 'result' && result && result.ok !== true && !workId)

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
      result?.openUrl ? h('a', { href: result.openUrl, target: '_blank', rel: 'noreferrer' }, t('toolOpen')) : null,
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
    first?.openUrl
      ? h('div', { className: 'kc-tool-acts' }, h('a', { href: first.openUrl, target: '_blank', rel: 'noreferrer' }, t('toolOpen')))
      : null,
  )
}

function makeToolView(kind) {
  return function ToolView(props) {
    const t = translateWith()
    const args = readArgs(props.block)
    const result = readResult(props.block)
    if (kind === 'works') return h(ToolWorksCard, { t, result })
    return h(ToolWorkCard, { t, args, result, phase: props.phase })
  }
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
      ctx.slots.inject('plugins.bundle.config', () =>
        ctx.slots.register({ name: 'plugins.bundle.config', key: '@kamente/dsh-media-dev', locale: 'kamenteMedia' }, SettingsMount),
      )
    },
  }
}
