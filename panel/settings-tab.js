/**
 * 设置 tab: fetches, then mounts the shared `SettingsForm`.
 * The same component renders on the plugin page's row, so both surfaces can
 * never drift (DEV-SPEC M13).
 *
 * 0.2.24: 页脚那行「面板构建 vX」去掉了。版本号改在页头右上角显示，取服务端上报的
 * 版本（/api/config 的 `version`）；面板自己构建自哪个版本只留在 title 提示里，
 * 用来分辨「装上了但页面还是旧 bundle」——正常使用时不必看见它。
 */
import { h, frag, useState, useEffect, api } from './runtime.js'
import { BUILD } from './build.js'
import { SettingsForm } from './settings.js'

export function SettingsTab({ ws }) {
  const client = api()
  const [draft, setDraft] = useState(ws.config ?? {})
  const [busy, setBusy] = useState(null)

  useEffect(() => {
    setDraft(ws.config ?? {})
  }, [ws.config])

  const dirty = JSON.stringify(draft) !== JSON.stringify(ws.config ?? {})

  const save = async (payload) => {
    setBusy('save')
    try {
      const body = await ws.saveConfig(payload)
      setDraft(body.config)
      // A protocol switch replaces the whole model surface; without this the
      // form would keep offering the previous dialect's models.
      if (payload?.protocol !== undefined) await ws.reloadCaps().catch(() => null)
      // A new channel (protocol or address) usually comes with a default model
      // the endpoint has never heard of — gpt-image-1 on a relay that only runs
      // Seedream, say. Ask the endpoint what it serves and follow it, so the
      // first 生成 does not fail on a model id the user never chose.
      if (payload?.protocol !== undefined || payload?.baseURL !== undefined || payload?.apiKey !== undefined) {
        const caps = await ws.refreshCaps().catch(() => null)
        const served = caps?.source === 'gateway' ? (caps.available?.image ?? []) : []
        if (served.length && !served.includes(body.config.imageModel)) {
          const next = await ws.saveConfig({ imageModel: served[0] }).catch(() => null)
          if (next?.config) setDraft(next.config)
        }
      }
      return body
    } finally {
      setBusy(null)
    }
  }

  const versionTitle = ws.version
    ? `服务端 v${ws.version} · 面板构建 v${BUILD}`
    : `面板构建 v${BUILD}`

  return frag([
    h(SettingsForm, {
      value: draft,
      caps: ws.caps,
      keyState: ws.key,
      ffmpeg: ws.ffmpeg,
      outputPath: ws.outputPath,
      busy,
      dirty,
      heading: '设置',
      version: ws.version ? { label: `v${ws.version}`, title: versionTitle } : null,
      onChange: (patch) => setDraft((current) => ({ ...current, ...patch })),
      onSave: save,
      onTest: async (payload) => client.test(payload),
      onRevealKey: async () => ws.revealKey(),
      onInstallFfmpeg: async (options) => {
        setBusy('install')
        try {
          return await ws.installFfmpeg(options)
        } finally {
          setBusy(null)
        }
      },
      onFfmpegStatus: async () => ws.ffmpegStatus(),
      onClearKey: async () => {
        setBusy('clear')
        try {
          await ws.clearKey()
        } finally {
          setBusy(null)
        }
      },
      onRefreshCaps: async () => {
        setBusy('caps')
        try {
          return await ws.refreshCaps()
        } finally {
          setBusy(null)
        }
      },
      onRevealOutput: () => client.revealOutput(),
    }),
  ])
}
