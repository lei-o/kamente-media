// One settings implementation for both the panel tab and the DSH plugin config row.
import { h, useState, useEffect, useRef } from './runtime.js'
import { servedIds } from './data.js'
import { Button, Field, Input, Pills, Select, Spinner, Switch } from './ui.js'
import { confirmAction } from './overlay.js'
import { VersionChip } from './update.js'

const PROTOCOL = [
  { value: 'kamente', label: '原厂' },
  { value: 'openai', label: 'OpenAI' },
]

function modelOptions(entries, served, current) {
  const options = (entries ?? [])
    .filter((entry) => !served || served.includes(entry.id) || entry.id === current)
    .map((entry) => ({ value: entry.id, label: entry.label ?? entry.id }))
  return options.length ? options : [{ value: current ?? '', label: current || '暂无可用模型' }]
}

export function SettingsForm({
  value: rawValue = {}, caps = {}, keyState = { configured: false }, ffmpeg = null, outputPath = '',
  onChange = () => {}, onSave = async () => ({}), onTest = async () => ({ ok: false, message: '' }),
  onRevealKey = async () => ({ key: '' }), onInstallFfmpeg = async () => ({}), onFfmpegStatus = async () => null,
  onClearKey = async () => {}, onRefreshCaps = async () => ({}), onRevealOutput = async () => {},
  onDeleteWorks = async () => ({}), busy = null, dirty = false, compact = false,
}) {
  const value = rawValue ?? {}
  const [apiKey, setApiKey] = useState('')
  const [revealed, setRevealed] = useState(null)
  const [keyFocus, setKeyFocus] = useState(false)
  const [status, setStatus] = useState(null)
  const [outputDraft, setOutputDraft] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [ff, setFf] = useState(ffmpeg)
  const valueRef = useRef(value)
  valueRef.current = value
  const update = (patch) => {
    setStatus(null)
    onChange(patch)
  }

  useEffect(() => setFf(ffmpeg), [ffmpeg])

  const protocol = value.protocol === 'openai' ? 'openai' : 'kamente'
  const table = caps.protocols ?? {}
  const chosen = table[protocol] ?? {}
  const live = caps.protocol === protocol
  const imageOptions = modelOptions(chosen.image, live ? servedIds(caps, 'image') : null, value.imageModel)
  const videoOptions = modelOptions(chosen.video, live ? servedIds(caps, 'video') : null, value.videoModel)
  const hasVideo = Boolean((chosen.video ?? []).length)
  const watermarkSupported = caps.models?.[value.imageModel]?.watermark === true

  const switchProtocol = (next) => {
    if (next === protocol) return
    const from = table[protocol] ?? {}
    const to = table[next] ?? {}
    const patch = { protocol: next }
    if (!value.baseURL || (from.baseURL && value.baseURL === from.baseURL)) {
      if (to.baseURL) patch.baseURL = to.baseURL
    }
    const firstImage = to.image?.[0]?.id
    if (firstImage && firstImage !== value.imageModel) patch.imageModel = firstImage
    const firstVideo = to.video?.[0]?.id
    if (!firstVideo) patch.videoModel = ''
    else if (firstVideo !== value.videoModel) patch.videoModel = firstVideo
    update(patch)
  }

  const install = ff?.install ?? null
  const installing = ['downloading', 'extracting', 'installing'].includes(install?.phase)
  const pendingUpdate = ff?.update?.pending === true
  const percent = installing && install.total > 0 ? Math.min(100, Math.round((install.received / install.total) * 100)) : 0
  const installText = install?.phase === 'extracting' ? '解压中…' : percent ? `安装中 ${percent}%` : '安装中…'
  const newer = ff?.update?.newer === true
  const found = ff?.found === true
  const canInstall = !ff?.platform || ff.platform === 'win32' || ff.platform === 'darwin'

  useEffect(() => {
    if (!installing && !pendingUpdate) return undefined
    let alive = true
    let left = 6
    let previous = install?.phase
    const tick = async () => {
      let next = null
      try { next = await onFfmpegStatus() } catch { return }
      if (!alive || !next) return
      setFf(next)
      if (next.found && next.path && next.path !== valueRef.current.ffmpegPath) update({ ffmpegPath: next.path })
      if (next.install?.phase !== previous) {
        if (next.install?.phase === 'error') setStatus({ ok: false, message: next.install.message || 'ffmpeg 安装失败' })
        if (next.install?.phase === 'done') setStatus({ ok: true, message: `ffmpeg 已安装${next.version ? ` ${next.version}` : ''}` })
        previous = next.install?.phase
      }
    }
    const id = setInterval(async () => {
      if (!installing) { left -= 1; if (left <= 0) { clearInterval(id); return } }
      await tick()
    }, installing ? 700 : 1500)
    return () => { alive = false; clearInterval(id) }
  }, [installing, pendingUpdate])

  const save = async () => {
    if (busy !== null) return
    if (!dirty && !apiKey) { setStatus({ ok: true, message: '没有需要保存的更改' }); return }
    try {
      const body = await onSave({ ...value, ...(apiKey ? { apiKey } : {}) })
      setApiKey(''); setRevealed(null); setOutputDraft(null)
      setStatus({ ok: true, message: body?.patch?.ok === false ? '已保存，重开 DSH 后与插件配置同步' : '设置已保存' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }
  const test = async () => {
    setStatus({ ok: null, message: '正在测试连接…' })
    try {
      const result = await onTest({ baseURL: value.baseURL, ...(apiKey ? { apiKey } : { useSaved: true }) })
      setStatus({ ok: Boolean(result?.ok), message: result?.message || (result?.ok ? '连接成功' : '连接失败') })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }
  const clearKey = async () => {
    try { await onClearKey(); setApiKey(''); setRevealed(null); setStatus({ ok: true, message: '已清除 API Key' }) }
    catch (error) { setStatus({ ok: false, message: String(error?.message ?? error) }) }
  }
  const toggleReveal = async () => {
    if (revealed !== null) { setRevealed(null); return }
    try {
      const body = await onRevealKey()
      setRevealed(String(body?.key ?? ''))
      if (!body?.key) setStatus({ ok: false, message: '还没有保存 API Key' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }
  const refreshModels = async () => {
    setStatus({ ok: null, message: '正在查询可用模型…' })
    try {
      const result = await onRefreshCaps()
      const known = (id) => Boolean(result?.models?.[id])
      const image = (result?.available?.image ?? []).filter(known)
      const video = (result?.available?.video ?? []).filter(known)
      const patch = {}
      if (image.length && !image.includes(value.imageModel)) patch.imageModel = image[0]
      if (video.length && !video.includes(value.videoModel)) patch.videoModel = video[0]
      if (Object.keys(patch).length) update(patch)
      setStatus({ ok: true, message: `发现 ${image.length + video.length} 个可用模型` })
    } catch (error) { setStatus({ ok: false, message: String(error?.message ?? error) }) }
  }
  const startInstall = async (options = {}) => {
    setStatus({ ok: null, message: options.upgrade ? '正在准备更新 ffmpeg…' : '正在准备安装 ffmpeg…' })
    try {
      const body = await onInstallFfmpeg(options)
      if (body?.install) setFf((current) => ({ ...(current ?? {}), install: body.install }))
    } catch (error) { setStatus({ ok: false, message: String(error?.message ?? error) }) }
  }
  const recheck = async () => {
    setStatus({ ok: null, message: '正在重新检测 ffmpeg…' })
    try {
      const next = await onFfmpegStatus()
      if (next) setFf(next)
      if (!next) setStatus({ ok: false, message: '检测没有返回结果' })
      else setStatus({ ok: next.found, message: next.found ? `已检测到 ffmpeg${next.version ? ` ${next.version}` : ''}` : '仍未检测到 ffmpeg' })
    } catch (error) { setStatus({ ok: false, message: String(error?.message ?? error) }) }
  }
  const deleteWorks = async () => {
    const yes = await confirmAction({
      title: '删除作品目录', danger: true, confirmLabel: '删除作品目录',
      message: `将删除 ${outputPath || '作品目录'} 下的全部图片、视频和作品记录，不经过回收站，删除后无法恢复。\n\n卸载插件不会自动删除这个目录。`,
    })
    if (!yes) return
    setDeleting(true)
    try {
      const result = await onDeleteWorks()
      if (result?.ok === false) throw new Error(result.message ?? '删除失败')
      setStatus({ ok: true, message: '作品目录已删除' })
    } catch (error) { setStatus({ ok: false, message: String(error?.message ?? error) }) }
    finally { setDeleting(false) }
  }

  const hint = keyState?.hint || ''
  const shownKey = apiKey !== '' ? apiKey : revealed !== null ? revealed : keyFocus ? '' : hint
  const shownOutput = outputDraft ?? (outputPath || value.outputDir || '')
  const disabled = busy !== null
  const hasChanges = dirty || apiKey !== ''
  const ffTitle = found ? `正在使用 ${ff.path}${ff.version ? ` · ${ff.version}` : ''}` : '留空会自动探测 PATH 和常见安装位置'
  const updateTitle = newer ? `更新到 ${ff.update.latest}` : pendingUpdate ? '正在检查新版本…' : `已是最新版本${ff?.update?.latest ? `（${ff.update.latest}）` : ''}`

  return h('div', { className: `settings-form${compact ? ' compact' : ''}` },
    h('section', { className: 'settings-section' },
      h('div', { className: 'section-head' }, h('h2', null, '连接'),
        h('div', { className: 'section-side' }, h('span', { className: `credential-state ${keyState.configured ? 'ok' : 'warn'}` }, h('span', { className: 'status-dot' }), keyState.configured ? '凭据已保存' : '尚未保存'))),
      h('div', { className: 'field-grid' },
        h(Field, { label: '接口协议' }, h(Pills, { label: '接口协议', value: protocol, options: PROTOCOL, onChange: switchProtocol })),
        h(Field, { label: 'API 地址' }, h(Input, { label: 'API 地址', value: value.baseURL ?? '', mono: true, placeholder: protocol === 'openai' ? 'https://api.openai.com/v1' : 'https://www.kamente.com/api/v3', onChange: (text) => update({ baseURL: text }) })),
        h(Field, { label: 'API Key' },
          h('div', { className: 'key-line' },
            h('div', { className: 'key-wrap' },
              h(Input, { label: 'API Key', type: 'text', mono: true, value: shownKey, placeholder: keyState.configured ? '留空表示不修改' : '粘贴 API Key', autoComplete: 'off', onFocus: () => setKeyFocus(true), onBlur: () => setKeyFocus(false), onChange: (next) => { setStatus(null); setApiKey(next) } }),
              h(Button, { variant: 'quiet only-icon', icon: revealed !== null ? 'eye-off' : 'eye', 'aria-label': revealed !== null ? '隐藏完整 Key' : '显示完整 Key', title: revealed !== null ? '隐藏' : '显示完整 Key', disabled: !keyState.configured && revealed === null, onClick: toggleReveal })),
            h(Button, { disabled, onClick: test }, busy === 'test' ? [h(Spinner, { key: 's' }), '测试中'] : '测试连接'),
            keyState.configured ? h(Button, { variant: 'quiet', disabled, onClick: clearKey }, '清除') : null))),
    ),
    h('section', { className: 'settings-section' },
      h('div', { className: 'section-head' }, h('h2', null, '默认模型'), h(Button, { variant: 'quiet', icon: 'redo', disabled, onClick: refreshModels }, busy === 'caps' ? '查询中…' : '查询可用模型')),
      h('div', { className: 'field-grid' },
        h(Field, { label: '图片模型' },
          h('div', { className: 'model-line' },
            h(Select, { label: '图片模型', value: value.imageModel ?? '', options: imageOptions, onChange: (next) => update({ imageModel: next }) }),
            h(Switch, { label: '水印', checked: watermarkSupported && Boolean(value.watermark), disabled: !watermarkSupported, title: watermarkSupported ? '生成的图片带可见水印' : '当前模型不支持水印', onChange: (watermark) => update({ watermark }) }),
            h(Switch, { label: '对话显示', checked: Boolean(value.showImagePill), title: '在对话输入框右侧显示图片模型胶囊', onChange: (showImagePill) => update({ showImagePill }) }))),
        h(Field, { label: '视频模型' },
          h('div', { className: 'model-line' },
            h(Select, { label: '视频模型', value: value.videoModel ?? '', options: videoOptions, disabled: !hasVideo, onChange: (next) => update({ videoModel: next }) }),
            h(Switch, { label: '对话显示', checked: hasVideo && Boolean(value.showVideoPill), disabled: !hasVideo, title: '在对话输入框右侧显示视频模型胶囊', onChange: (showVideoPill) => update({ showVideoPill }) }))))),
    h('section', { className: 'settings-section' },
      h('div', { className: 'section-head' }, h('h2', null, '输出与工具'), h('span', { className: 'section-desc' }, '文件保存在本机')),
      h('div', { className: 'field-grid' },
        h(Field, { label: '输出目录' },
          h('div', { className: 'line-with-action' },
            h(Input, { label: '输出目录', mono: true, value: shownOutput, placeholder: '留空则使用默认目录', title: shownOutput, onChange: (next) => { setOutputDraft(next); update({ outputDir: next }) } }),
            h(Button, { onClick: () => onRevealOutput() }, '打开'))),
        h(Field, { label: 'ffmpeg', hint: ffTitle },
          h('div', { className: 'line-with-action' },
            h(Input, { label: 'ffmpeg 路径', mono: true, value: value.ffmpegPath ?? '', placeholder: !ff ? '正在检测…' : found ? ff.path : '未检测到 ffmpeg', title: ffTitle, onChange: (next) => update({ ffmpegPath: next }) }),
            installing ? h(Button, { disabled: true }, [h(Spinner, { key: 's' }), installText])
              : found ? [h(Button, { key: 'update', disabled: disabled || !newer, title: updateTitle, onClick: () => startInstall({ upgrade: true }) }, '更新'), h(Button, { key: 'check', disabled, onClick: recheck }, '重新检测')]
                : canInstall ? h(Button, { disabled, onClick: () => startInstall() }, '安装')
                  : h('span', { className: 'field-hint' }, '请用系统包管理器安装 ffmpeg'))))),
    h('section', { className: 'settings-section danger-zone' },
      h('div', { className: 'section-head' }, h('h2', null, '本机数据'), h('span', { className: 'section-desc' }, '作品目录默认保留，只有确认后才会删除')),
      h('div', { className: 'danger-line' }, h(Button, { variant: 'danger', icon: 'trash', disabled: deleting || disabled, onClick: deleteWorks }, deleting ? '正在删除…' : '删除作品目录…'))),
    h('div', { className: `save-bar${hasChanges ? ' dirty' : ''}` },
      status
        ? h('span', { className: `save-status ${status.ok === true ? 'ok' : status.ok === false ? 'err' : ''}`, role: status.ok === false ? 'alert' : 'status' }, status.message)
        : h('span', { className: 'save-status muted' }, hasChanges ? '有未保存的更改' : '设置已同步'),
      h(Button, { variant: 'primary', className: 'save-button', disabled, onClick: save }, busy === 'save' ? [h(Spinner, { key: 's' }), '保存中…'] : '保存设置')),
  )
}

export function SettingsTab({ ws, update = null }) {
  const [draft, setDraft] = useState(ws.config ?? {})
  const [busy, setBusy] = useState(null)

  useEffect(() => { setDraft(ws.config ?? {}) }, [ws.config])

  const save = async (payload) => {
    setBusy('save')
    try {
      const body = await ws.saveConfig(payload)
      setDraft(body.config)
      if (payload?.protocol !== undefined) await ws.reloadCaps().catch(() => null)
      if (payload?.protocol !== undefined || payload?.baseURL !== undefined || payload?.apiKey !== undefined) {
        const caps = await ws.refreshCaps().catch(() => null)
        const served = caps?.source === 'gateway' ? caps.available?.image ?? [] : []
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

  const dirty = JSON.stringify(draft) !== JSON.stringify(ws.config ?? {})
  return h('div', { className: 'page settings-page' },
    h('header', { className: 'page-head' },
      h('div', null, h('h1', null, '设置'), h('p', null, '连接网关、指定默认模型，并管理本机的输出位置与 ffmpeg。')),
      update ? h('div', { className: 'settings-version' }, h('span', { className: 'settings-version-label' }, '当前版本'), h(VersionChip, { update, onOpen: () => update.setOpen(true) })) : null),
    h('div', { className: 'settings-wrap' }, h(SettingsForm, {
      value: draft, caps: ws.caps, keyState: ws.key, ffmpeg: ws.ffmpeg, outputPath: ws.outputPath, busy, dirty,
      onChange: (patch) => setDraft((current) => ({ ...current, ...patch })),
      onSave: save,
      onTest: (payload) => ws.api.test(payload),
      onRevealKey: () => ws.revealKey(),
      onInstallFfmpeg: async (options) => { setBusy('install'); try { return await ws.installFfmpeg(options) } finally { setBusy(null) } },
      onFfmpegStatus: () => ws.ffmpegStatus(),
      onClearKey: async () => { setBusy('clear'); try { await ws.clearKey() } finally { setBusy(null) } },
      onRefreshCaps: async () => { setBusy('caps'); try { return await ws.refreshCaps() } finally { setBusy(null) } },
      onRevealOutput: () => ws.api.revealOutput(),
      onDeleteWorks: () => ws.deleteOutputDir(),
    })),
  )
}
