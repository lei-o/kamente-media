/**
 * 更新：一个状态机 + 两个展示块。
 *
 * 分工：清单来自静态 JSON，包下载后校验 size 与 sha256，然后交给 Host 的
 * `pluginManager` 安装——插件改不了自己的 profile 条目，但那个服务可以。
 * 安装会热重载本插件，所以结果是按「版本号有没有变」判断的，不是按返回值。
 */
import { h, useCallback, useEffect, useState } from './runtime.js'
import { Button, Modal, Spinner, StatusLine } from './ui.js'

function sizeText(bytes) {
  const n = Number(bytes) || 0
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

function shortTime(iso) {
  const time = Date.parse(iso ?? '')
  if (!Number.isFinite(time)) return '—'
  const delta = Date.now() - time
  if (delta < 60000) return '刚刚'
  if (delta < 3600000) return `${Math.round(delta / 60000)} 分钟前`
  if (delta < 86400000) return `${Math.round(delta / 3600000)} 小时前`
  const date = new Date(time)
  return `${date.getMonth() + 1} 月 ${date.getDate()} 日`
}

/** 清单可能来自主地址或镜像，弹窗里要说清是哪一条答的。 */
function hostOf(url) {
  try {
    return new URL(String(url ?? '')).host
  } catch {
    return String(url ?? '')
  }
}

export function useUpdate(client) {
  const [state, setState] = useState({ phase: 'idle', data: null, error: null, result: null, service: null, install: null })
  const [open, setOpen] = useState(false)

  const check = useCallback(
    async (force = false) => {
      setState((current) => ({ ...current, phase: 'checking', error: null }))
      let service = null
      try {
        const health = await client.health()
        service = health?.version ?? null
      } catch {
        /* 服务可能还没起来；版本提示只是附加信息 */
      }
      try {
        const data = await client.checkUpdate(force)
        setState({ phase: 'done', data, error: data?.ok === false ? data.message : null, result: null, service })
      } catch (error) {
        setState({ phase: 'done', data: null, error: String(error?.message ?? error), result: null, service })
      }
    },
    [client],
  )

  const download = useCallback(async () => {
    setState((current) => ({ ...current, phase: 'downloading', error: null }))
    try {
      const result = await client.downloadUpdate()
      setState((current) => ({
        phase: 'done',
        error: null,
        service: current.service,
        result,
        data: { ...(current.data ?? {}), staged: { file: result.file, version: result.version } },
      }))
    } catch (error) {
      setState((current) => ({ ...current, phase: 'done', error: String(error?.message ?? error) }))
    }
  }, [client])

  /**
   * 一键升级。
   *
   * 安装走的是 Host 的 `pluginManager`；Host 半侧要重开 DSH 才会加载新代码，
   * 所以 `/update/check` 的 `current` 在重启前**不会变**。以前这里等它变，等到
   * 超时就把一次成功的安装报成失败，更新卡还停在「一键升级」——这正是
   * 「装好了却提示服务版本不对、按钮还在」的来源。现在按接口返回值收尾：
   * 包交给 pluginManager 就算装好，剩下的只是重启。
   */
  const install = useCallback(async () => {
    const target = state.data?.latest ?? null
    setState((current) => ({ ...current, phase: 'installing', error: null, install: null }))
    let started = null
    try {
      started = await client.installUpdate()
    } catch {
      /* 安装要换掉 Host 半侧，响应可能在换的时候断掉；断掉不代表没装上 */
    }
    if (started?.ok === false) {
      setState((current) => ({
        ...current,
        phase: 'done',
        install: started,
        error: started.message ?? '安装没有开始',
      }))
      return
    }
    const version = started?.version ?? target
    setState((current) => ({
      ...current,
      phase: 'done',
      error: null,
      install: { ok: true, version },
      data: current.data ? { ...current.data, installed: version, available: false } : current.data,
    }))
  }, [client, state.data])

  // 启动读一次：Host 在 apply 时已经查过，这里通常直接命中 6 小时缓存。
  useEffect(() => {
    check(false)
  }, [check])

  const available = Boolean(state.data?.available)
  const staged = state.data?.staged ?? (state.result ? { file: state.result.file, version: state.result.version } : null)
  const installCommand = staged ? `plugin_manager install_bundle target=file:${staged.file}` : ''
  const installing = state.phase === 'installing'
  const currentVersion = state.data?.current ?? null
  const installedVersion = state.data?.installed ?? null
  // 文件已装好、但正在跑的 Host 还是旧的一半：这时「有新版本」是假象，显示待重启。
  const pendingRestart = Boolean(
    installedVersion && currentVersion && newerVersion(installedVersion, currentVersion),
  )
  const serviceStale =
    Boolean(state.service && currentVersion && state.service !== currentVersion) && !pendingRestart

  return {
    ...state,
    available,
    staged,
    installCommand,
    installing,
    installed: installedVersion,
    pendingRestart,
    serviceStale,
    open,
    setOpen,
    check,
    download,
    install,
  }
}

/** 只比发布版本用的三段号：面板这边没有完整的 semver 依赖。 */
function newerVersion(left, right) {
  const a = String(left ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  const b = String(right ?? '').split('.').map((part) => Number.parseInt(part, 10) || 0)
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const x = a[index] ?? 0
    const y = b[index] ?? 0
    if (x !== y) return x > y
  }
  return false
}

function CopyButton({ text, label = '复制指令' }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }
  return h(Button, { onClick: copy, variant: 'next' }, copied ? '已复制' : label)
}

/**
 * 版本胶囊：面板标题栏左侧那一小块，常驻。
 *
 * 没有更新时显示当前版本；有更新时换成「有新版本」；已经装好、只差重开 DSH
 * 时显示「vX 待重启」——这一档以前没有，于是装完还会一直挂着「有新版本」。
 */
export function VersionChip({ update, onOpen }) {
  const current = update.data?.current ?? update.service ?? null
  const installed = update.installed ?? null
  const pending = Boolean(update.pendingRestart)
  const hasNew = Boolean(update.available)
  const ready = hasNew && Boolean(update.staged)
  if (!pending && !hasNew && !current) return null
  const label = pending ? `v${installed} 待重启` : hasNew ? '有新版本' : `v${current}`
  const tone = pending || ready ? 'is-ready' : hasNew ? 'is-new' : 'is-current'
  const title = pending
    ? `已安装 v${installed}，重开 DSH 窗口生效`
    : hasNew
      ? ready
        ? `v${update.staged.version} 已下载并校验，点开升级`
        : `新版本 v${update.data?.latest ?? ''}，点开查看`
      : `当前版本 v${current}，点开检查更新`
  return h(
    'button',
    {
      class: `k-ver ${tone}`,
      type: 'button',
      onClick: onOpen,
      title,
    },
    pending || hasNew ? h('span', { class: 'dot' }) : null,
    label,
  )
}

/** 更新卡的内容，弹窗和设置页共用一份，免得两处说法不一致。 */
export function UpdateBody({ update }) {
  const data = update.data ?? {}
  const busy = update.phase === 'checking' || update.phase === 'downloading' || update.installing
  const pending = Boolean(update.pendingRestart)
  const doneVersion = update.installed ?? (update.install?.ok === true ? update.install.version : null)

  return h(
    'div',
    { class: 'k-upd' },
    h(
      'div',
      { class: 'k-upd-rows' },
      h('div', null, h('span', { class: 'k' }, '当前版本'), h('span', null, `v${data.current ?? '…'}`)),
      h(
        'div',
        null,
        h('span', { class: 'k' }, '最新版本'),
        h(
          'span',
          { class: update.available ? 'new' : '' },
          data.latest ? `v${data.latest}` : update.phase === 'checking' ? '检查中…' : '—',
        ),
      ),
      h('div', null, h('span', { class: 'k' }, '上次检查'), h('span', null, shortTime(data.checkedAt))),
      data.source
        ? h('div', null, h('span', { class: 'k' }, '清单来源'), h('span', null, hostOf(data.source)))
        : null,
      data.tarball
        ? h('div', null, h('span', { class: 'k' }, '包体积'), h('span', null, sizeText(data.tarball.size)))
        : null,
    ),
    update.available && !pending && data.notes?.length
      ? h('ul', { class: 'k-upd-notes' }, data.notes.map((line, index) => h('li', { key: index }, line)))
      : null,
    update.available && !pending
      ? h(
          'div',
          { class: 'k-upd-act' },
          update.staged
            ? h(
                Button,
                { onClick: () => update.install(), disabled: busy, variant: 'next' },
                update.installing ? '安装中…' : '一键升级',
              )
            : h(CopyButton, { text: `请把 Kmedia 更新到 v${data.latest}`, label: '让助手下载' }),
          update.staged ? h(CopyButton, { text: update.installCommand, label: '复制指令' }) : null,
          update.staged
            ? null
            : h(
                Button,
                { onClick: () => update.download(), disabled: busy },
                update.phase === 'downloading' ? '下载中…' : '下载并校验',
              ),
        )
      : null,
    update.staged && update.available && !pending
      ? h('div', { class: 'k-upd-cmd' }, h('code', null, update.installCommand))
      : null,
    pending && doneVersion
      ? h('div', { class: 'k-ok' }, `已安装 v${doneVersion}，重开 DSH 窗口生效`)
      : null,
    update.install && update.install.ok === false
      ? h(StatusLine, { status: { ok: false, message: update.install.message ?? '安装失败' } })
      : null,
    update.staged && update.available && !pending
      ? h('div', { class: 'k-hint' }, '装完请重开 DSH 窗口：Host 半侧代码已经在进程里，刷新面板换不掉。')
      : null,
    update.serviceStale
      ? h(
          'div',
          { class: 'k-hint warn' },
          `本地服务是 v${update.service}，插件是 v${data.current}；重开 DSH 后统一。`,
        )
      : null,
    update.error ? h(StatusLine, { status: { ok: false, message: update.error } }) : null,
    update.data?.ok === false && Array.isArray(update.data?.tried) && update.data.tried.length > 1
      ? h(
          'div',
          { class: 'k-hint' },
          `已尝试：${update.data.tried.map((entry) => hostOf(entry.source)).join('、')}`,
        )
      : null,
    update.phase === 'checking' ? h('div', { class: 'k-stat' }, h(Spinner, { label: '检查更新' }), '检查中…') : null,
  )
}

export function UpdateSheet({ update, onClose }) {
  const busy = update.phase === 'checking' || update.phase === 'downloading' || update.installing
  return h(
    Modal,
    {
      title: 'Kmedia 更新',
      onClose,
      footer: h(
        'div',
        { class: 'k-upd-foot' },
        h(Button, { onClick: () => update.check(true), disabled: busy }, busy ? '请稍候…' : '立即检查'),
        h(Button, { onClick: onClose }, '关闭'),
      ),
    },
    h(UpdateBody, { update }),
  )
}
