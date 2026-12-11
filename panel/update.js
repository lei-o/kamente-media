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
   * 安装走的是 Host 的 `pluginManager`，它会把当前插件卸下再装新版——所以这个
   * 请求大概率被热重载掐断。**请求断掉不是失败**：判断结果只看 `/update/check`
   * 报回来的 `current` 有没有变。这样即使这一半中途被换掉，面板也能给出对的结论。
   */
  const install = useCallback(async () => {
    const before = state.data?.current ?? null
    setState((current) => ({ ...current, phase: 'installing', error: null, install: null }))
    try {
      const started = await client.installUpdate()
      if (started?.ok === false) {
        setState((current) => ({
          ...current,
          phase: 'done',
          install: started,
          error: started.message ?? '安装没有开始',
        }))
        return
      }
    } catch {
      /* 热重载掐断了响应：继续看版本号 */
    }
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      try {
        const data = await client.checkUpdate(true)
        if (data?.current && data.current !== before) {
          setState((current) => ({ ...current, phase: 'done', data, install: { ok: true, version: data.current } }))
          return
        }
      } catch {
        /* 重载中，下一轮再问 */
      }
    }
    setState((current) => ({
      ...current,
      phase: 'done',
      install: { ok: false, message: '安装已经发起，但版本号还没变；请重开 DSH 窗口后点「立即检查」确认' },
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
  const serviceStale = Boolean(state.service && state.data?.current && state.service !== state.data.current)

  return {
    ...state,
    available,
    staged,
    installCommand,
    installing,
    serviceStale,
    open,
    setOpen,
    check,
    download,
    install,
  }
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
 * 没有更新时显示当前版本；有更新时换成「有新版本」，点它开更新卡。
 * 更新装完、面板重新挂载后，`current` 变成新版本，这里自动回到版本号。
 * 检查失败或还没查完时退回服务端上报的版本，所以这一小块不会时有时无。
 */
export function VersionChip({ update, onOpen }) {
  const current = update.data?.current ?? update.service ?? null
  const hasNew = Boolean(update.available || update.staged)
  if (!hasNew && !current) return null
  const label = hasNew ? '有新版本' : `v${current}`
  const title = hasNew
    ? update.staged
      ? `v${update.staged.version} 已下载并校验，点开升级`
      : `新版本 v${update.data?.latest ?? ''}，点开查看`
    : `当前版本 v${current}，点开检查更新`
  return h(
    'button',
    {
      class: `k-ver ${update.staged ? 'is-ready' : hasNew ? 'is-new' : 'is-current'}`,
      type: 'button',
      onClick: onOpen,
      title,
    },
    hasNew ? h('span', { class: 'dot' }) : null,
    label,
  )
}

/** 更新卡的内容，弹窗和设置页共用一份，免得两处说法不一致。 */
export function UpdateBody({ update }) {
  const data = update.data ?? {}
  const busy = update.phase === 'checking' || update.phase === 'downloading' || update.installing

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
    update.available && data.notes?.length
      ? h('ul', { class: 'k-upd-notes' }, data.notes.map((line, index) => h('li', { key: index }, line)))
      : null,
    update.available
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
    update.staged ? h('div', { class: 'k-upd-cmd' }, h('code', null, update.installCommand)) : null,
    update.install?.ok === true
      ? h('div', { class: 'k-ok' }, `已装到 v${update.install.version}，重开 DSH 窗口生效`)
      : null,
    update.install && update.install.ok === false
      ? h(StatusLine, { status: { ok: false, message: update.install.message ?? '安装失败' } })
      : null,
    update.staged ? h('div', { class: 'k-hint' }, '装完请重开 DSH 窗口：Host 半侧代码已经在进程里，刷新面板换不掉。') : null,
    update.serviceStale
      ? h('div', { class: 'k-hint warn' }, `本地服务仍是 v${update.service}，重开 DSH 后才会切到 v${data.current}。`)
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
