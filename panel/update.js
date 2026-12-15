// Update state: check the static manifest, download a verified package, install via the host.
import { h, useCallback, useEffect, useState } from './runtime.js'
import { Button, Modal, Spinner, Notice } from './ui.js'

const compare = (left, right) => {
  const a = String(left ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const b = String(right ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) > (b[index] ?? 0) ? 1 : -1
  }
  return 0
}

export function useUpdate(client) {
  const [state, setState] = useState({ phase: 'idle', data: null, error: null, service: null })
  const [open, setOpen] = useState(false)

  const check = useCallback(async (force = false) => {
    setState((current) => ({ ...current, phase: 'checking', error: null }))
    let service = null
    try { service = (await client.health())?.version ?? null } catch { /* optional */ }
    try {
      const data = await client.checkUpdate(force)
      setState({ phase: 'done', data, error: data?.ok === false ? data.message : null, service })
    } catch (error) {
      setState({ phase: 'done', data: null, error: String(error?.message ?? error), service })
    }
  }, [client])

  const download = useCallback(async () => {
    setState((current) => ({ ...current, phase: 'downloading', error: null }))
    try {
      const result = await client.downloadUpdate()
      setState((current) => ({ ...current, phase: 'done', error: null, data: current.data ? { ...current.data, staged: { file: result.file, version: result.version } } : current.data }))
    } catch (error) {
      setState((current) => ({ ...current, phase: 'done', error: String(error?.message ?? error) }))
    }
  }, [client])

  const install = useCallback(async () => {
    const target = state.data?.latest ?? null
    setState((current) => ({ ...current, phase: 'installing', error: null }))
    let started = null
    try { started = await client.installUpdate() } catch { /* host reload may cut the response */ }
    if (started?.ok === false) {
      setState((current) => ({ ...current, phase: 'done', error: started.message ?? '安装没有开始' }))
      return
    }
    const installed = started?.version ?? target
    setState((current) => ({ ...current, phase: 'done', error: null, data: current.data ? { ...current.data, installed, available: false } : current.data }))
  }, [client, state.data])

  useEffect(() => { check(false) }, [check])

  const data = state.data ?? {}
  const current = data.current ?? null
  const pending = Boolean(data.installed && current && compare(data.installed, current) > 0)
  return {
    ...state, data, open, setOpen, check, download, install, pending,
    available: Boolean(data.available), staged: data.staged ?? null, installing: state.phase === 'installing',
    installCommand: data.staged ? `plugin_manager install_bundle target=file:${data.staged.file}` : '',
    serviceStale: Boolean(state.service && current && state.service !== current) && !pending,
  }
}

export function VersionChip({ update, onOpen }) {
  const current = update.data?.current ?? update.service
  const pending = Boolean(update.pending)
  const available = Boolean(update.available)
  const version = current ? `v${current}` : ''
  const label = pending ? `v${update.data?.installed} · 待重启`
    : available ? `${version ? `${version} · ` : ''}${update.staged ? '更新已就绪' : '有新版本'}`
      : version || '检查更新'
  const tone = pending || (available && update.staged) ? 'ready' : available ? 'new' : current ? 'current' : 'quiet'
  const title = pending ? '已安装，重开 DSH 窗口后生效' : available ? `发现新版本 v${update.data?.latest ?? ''}，点击查看` : '当前版本，点击检查更新'
  return h('button', { type: 'button', className: `version-chip ${tone}`, onClick: onOpen, title }, pending || available ? h('span', { className: 'status-dot', 'aria-hidden': 'true' }) : null, label)
}

function CopyButton({ text, label = '复制安装命令' }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true) } catch { setCopied(false) }
  }
  return h(Button, { variant: 'quiet', onClick: copy }, copied ? '已复制' : label)
}

export function UpdateSheet({ update, onClose }) {
  const data = update.data ?? {}
  const busy = ['checking', 'downloading', 'installing'].includes(update.phase)
  return h(Modal, {
    title: '软件更新', onClose, className: 'sheet-update',
    footer: [h(Button, { key: 'check', onClick: () => update.check(true), disabled: busy }, update.phase === 'checking' ? '检查中…' : '重新检查'), h(Button, { key: 'close', onClick: onClose }, '关闭')],
  },
    h('div', { className: 'update-body' },
      h('div', { className: 'version-row' },
        h('div', null, h('span', null, '当前版本'), h('strong', null, data.current ? `v${data.current}` : '—')),
        h('span', { className: 'version-arrow', 'aria-hidden': 'true' }, '→'),
        h('div', null, h('span', null, '最新版本'), h('strong', { className: update.available ? 'new' : '' }, data.latest ? `v${data.latest}` : '—'))),
      update.available && !update.pending && data.notes?.length ? h('ul', { className: 'release-notes' }, data.notes.map((line, index) => h('li', { key: index }, line))) : null,
      update.available && !update.pending ? h('div', { className: 'update-actions' },
        update.staged
          ? h(Button, { variant: 'primary', disabled: busy, onClick: () => update.install() }, update.installing ? '安装中…' : '安装并生效')
          : h(Button, { variant: 'primary', disabled: busy, onClick: () => update.download() }, update.phase === 'downloading' ? '下载中…' : '下载更新')) : null,
      update.staged && update.available && !update.pending ? h('div', { className: 'command-box' }, h('code', null, update.installCommand), h(CopyButton, { text: update.installCommand })) : null,
      update.pending ? h(Notice, { tone: 'success' }, `已安装 v${data.installed}，请重开 DSH 窗口完成更新。`) : null,
      update.serviceStale ? h(Notice, { tone: 'info' }, `本地服务仍是 v${update.service}，重开 DSH 后统一。`) : null,
      update.error ? h(Notice, { tone: 'error' }, update.error) : null,
      h('p', { className: 'sheet-lead' }, '更新包来自静态清单，下载后会校验大小与 SHA-256，再交给 DSH 插件管理器安装。'),
      update.phase === 'checking' ? h('div', { className: 'modal-state' }, h(Spinner, { label: '检查更新' }), '正在检查新版本…') : null,
    ),
  )
}
