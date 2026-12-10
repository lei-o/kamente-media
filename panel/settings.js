/**
 * `SettingsForm` — the one settings implementation (DEV-SPEC M13).
 *
 * It is pure: `value` in, `onChange`/`onSave`/`onTest` out. Two mounts use it:
 * the plugin page's `plugins.row.config` row and the panel's 设置 tab, and each
 * mount owns its fetch. Fields, wording and state dots follow UI-SPEC §7/§8.
 *
 * 0.2.37 换成**一行一项的参数表**：一行 = 一个设置项（标签 / 控件 / 右侧状态或动作），
 * 节与节之间只用一条发丝线分开，不再往卡片里套卡片。0.2.24 那版是四张卡片、字段竖排，
 * 整页 929px；这一版同一份内容 496px。两条硬规矩：
 *
 *   1. 说明只跟标题**同一行**，任何说明都不许自己占一行（用户反复要求的那一条）；
 *   2. 右侧动作贴在同一个右边缘上，形成一列 —— 状态点、测试连接、安装、打开都在那儿。
 *
 * 三处交互在这一版里是新加的：
 *
 *   - **API Key 掩码**：默认显示真 key 的头尾各 4 位（`sk-demo*******abcd`），输入框
 *     右内侧一枚眼睛；点一下才向本地服务要明文（`GET /api/config/key`），再点一次
 *     只清回掩码。聚焦即清空掩码，按「留空表示不修改」处理。
 *   - **ffmpeg 一键安装**：找不到时轨道里是「安装」，点下去下载 + 解压在服务端后台跑，
 *     面板轮询 `GET /api/ffmpeg` 的 `install.phase/received/total` 把按钮文案变成
 *     「安装中 42%」；装好之后按钮变「重新检测」。
 *   - **输出目录显示完全路径**：`/api/config` 给的 `outputPath` 是 resolve 过的绝对
 *     路径，字段用它起步（配置里存的相对值不动，除非用户真的改了它）。
 */
import { h, useState, useEffect, useRef } from './runtime.js'
import { servedIds } from './data.js'
import { Button, Icon, Pills, Select, Spinner, StatusLine, TextInput } from './ui.js'

/** 一节：标题 + 同一行的说明 + 右侧轨道，下面的行不再套卡片。 */
function Section({ title, desc, rail, children }) {
  const body = Array.isArray(children) ? children : [children]
  return h(
    'section',
    { class: 'kset-sec' },
    h(
      'div',
      { class: 'kset-sec-hd' },
      h('span', { class: 'tt' }, title),
      desc ? h('span', { class: 'ds', title: desc }, desc) : null,
      rail ? h('span', { class: 'kset-rail' }, ...(Array.isArray(rail) ? rail : [rail])) : null,
    ),
    ...body,
  )
}

/** 一行 = 一个设置项。`action` 落在固定 156px 的右轨道里；`wide` 行没有轨道。 */
function Row({ label, control, action = null, wide = false, auto = false }) {
  const controlCells = Array.isArray(control) ? control : [control]
  const actionCells = Array.isArray(action) ? action : action ? [action] : []
  return h(
    'div',
    { class: `kset-row${wide ? ' wide' : ''}` },
    h('span', { class: 'kset-lb' }, label),
    h('span', { class: `kset-cv${auto ? ' auto' : ''}` }, ...controlCells),
    wide ? null : h('span', { class: 'kset-act' }, ...actionCells),
  )
}

const PROTOCOL_TITLE = [
  '原厂：豆包 Seedream / Seedance 原厂协议 · 图片与视频',
  'OPENAI：OpenAI Images 协议（gpt-image-1 / DALL·E）· 仅图片',
].join('\n')

export function SettingsForm({
  value = {},
  caps = { models: {}, available: { image: [], video: [] } },
  keyState = { configured: false },
  ffmpeg = null,
  outputPath = '',
  onChange = () => {},
  onSave = async () => {},
  onTest = async () => ({ ok: false, message: '' }),
  onClearKey = async () => {},
  onRefreshCaps = async () => {},
  onRevealOutput = async () => {},
  onRevealKey = async () => ({ key: '' }),
  onInstallFfmpeg = async () => ({}),
  onFfmpegStatus = async () => null,
  busy = null,
  dirty = false,
  heading = null,
  version = null,
}) {
  const [apiKey, setApiKey] = useState('')
  const [revealed, setRevealed] = useState(null)
  const [keyFocus, setKeyFocus] = useState(false)
  const [status, setStatus] = useState(null)
  const [outputDraft, setOutputDraft] = useState(null)
  const [ffmpegView, setFfmpegView] = useState(ffmpeg)
  // The poll below reads `value` from the tick, not from its own closure.
  const valueRef = useRef(value)
  valueRef.current = value

  // ---- ffmpeg 安装：状态完全由服务端数据驱动 --------------------------
  // 面板刷新之后下载可能还在跑，所以「正在安装」不是本地开关，而是 GET /api/ffmpeg
  // 带回来的 phase —— 这样重开窗口也能接着看进度。
  const install = ffmpegView?.install ?? null
  const installingNow = install?.phase === 'downloading' || install?.phase === 'extracting'
  const percent = installingNow && install.total > 0 ? Math.min(100, Math.round((install.received / install.total) * 100)) : 0
  const installText = install?.phase === 'extracting' ? '解压中' : percent ? `安装中 ${percent}%` : '安装中'

  // Options follow the protocol being *edited*, not the one the service is
  // currently running: otherwise switching the pill leaves an empty select
  // until the next save round trip.
  const protocol = value.protocol === 'openai' ? 'openai' : 'kamente'
  const protocolTable = caps.protocols ?? {}
  const chosen = protocolTable[protocol]
  // Once 更新模型 has told us what the endpoint serves, offer only that — plus
  // the id currently in the form, so the select never shows blank. Only valid
  // while the caps on screen belong to the protocol being edited.
  const live = caps.protocol === protocol
  const servedImage = live ? servedIds(caps, 'image') : null
  const servedVideo = live ? servedIds(caps, 'video') : null
  const imageOptions = (chosen?.image ?? []).filter(
    (entry) => !servedImage || servedImage.includes(entry.id) || entry.id === value.imageModel,
  ).map((entry) => ({ value: entry.id, label: entry.label ?? entry.id }))
  const videoOptions = (chosen?.video ?? []).filter(
    (entry) => !servedVideo || servedVideo.includes(entry.id) || entry.id === value.videoModel,
  ).map((entry) => ({ value: entry.id, label: entry.label ?? entry.id }))

  // Switching also moves the model ids and (only while the address is still the
  // untouched default) the endpoint. 模型自动匹配 —— 落到新协议列表的第一个模型上
  // （服务端已把 OpenAI 原生模型排在最前）；尺寸/数量不再随协议保存，生成端缺省
  // 时取模型自己的 defaults。
  const switchProtocol = (next) => {
    if (next === protocol) return
    const from = protocolTable[protocol] ?? {}
    const to = protocolTable[next] ?? {}
    const patch = { protocol: next }
    if (!value.baseURL || (from.baseURL && value.baseURL === from.baseURL)) {
      if (to.baseURL) patch.baseURL = to.baseURL
    }
    const nextImage = to.image?.[0]
    if (nextImage?.id && nextImage.id !== value.imageModel) patch.imageModel = nextImage.id
    // OpenAI 协议没有视频模型：显式清空，保存后这一行会显示「（无）」。
    const nextVideo = to.video?.[0]
    if (!nextVideo?.id) patch.videoModel = ''
    else if (nextVideo.id !== value.videoModel) patch.videoModel = nextVideo.id
    update(patch)
  }
  // Only a model we actually know about can promise a watermark switch.
  const imageSpec = caps.models?.[value.imageModel]
  const watermarkSupported = imageSpec?.watermark === true
  const hasVideo = videoOptions.length > 0

  useEffect(() => {
    setFfmpegView(ffmpeg)
  }, [ffmpeg])

  // 安装期间每 700ms 问一次进度：下载在服务端后台跑，面板只负责把 phase 画成字。
  useEffect(() => {
    if (!installingNow) return undefined
    let alive = true
    const tick = async () => {
      let next = null
      try {
        next = await onFfmpegStatus()
      } catch {
        return // 一次取不到不代表安装失败，继续等下一拍
      }
      if (!alive || !next) return
      setFfmpegView(next)
      // 服务端把找到的路径写进了配置；本地草稿也跟上，否则下一次「保存设置」
      // 会用空值把刚装好的路径抹掉。
      if (next.found && next.path && next.path !== valueRef.current.ffmpegPath) update({ ffmpegPath: next.path })
      if (next.install?.phase === 'error') setStatus({ ok: false, message: next.install.message || '安装失败' })
    }
    const id = setInterval(tick, 700)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [installingNow])

  const update = (patch) => onChange(patch)

  const save = async () => {
    if (busy !== null) return
    // 保存按钮不再「没改动就灰着」：灰按钮既不说为什么，也把「我到底改了没有」
    // 藏了起来。点一下给一句「没有改动」更清楚。
    if (!dirty && !apiKey) {
      setStatus({ ok: true, message: '没有改动' })
      return
    }
    setStatus(null)
    try {
      const body = await onSave({ ...value, ...(apiKey ? { apiKey } : {}) })
      setApiKey('')
      setRevealed(null)
      setOutputDraft(null)
      // The local copy is what runs; the host mirror (cordis.patch.yml) can be
      // refused by DSH after an in-place plugin reload, and saying "已保存" flat
      // out would hide a setting that only survives until the next window start.
      setStatus(
        body?.patch?.ok === false
          ? { ok: true, message: '已保存；插件配置要重开窗口后同步' }
          : { ok: true, message: '已保存' },
      )
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }

  const test = async () => {
    setStatus(null)
    try {
      const result = await onTest({ baseURL: value.baseURL, apiKey })
      setStatus({ ok: !!result?.ok, message: result?.message ?? '' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }

  const clearKey = async () => {
    setStatus(null)
    try {
      await onClearKey()
      setRevealed(null)
      setApiKey('')
      setStatus({ ok: true, message: '已保存' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }

  // 眼睛：一次点击换一次明文，不做缓存；再点一次只是清回掩码。
  const toggleReveal = async () => {
    if (revealed !== null) {
      setRevealed(null)
      return
    }
    setStatus(null)
    try {
      const body = await onRevealKey()
      const key = String(body?.key ?? '')
      setRevealed(key)
      if (!key) setStatus({ ok: false, message: '没有读到已保存的 Key' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }

  const refreshModels = async () => {
    try {
      const result = await onRefreshCaps()
      // Only models this plugin knows how to drive: the endpoint may list ids
      // (chat models, a newer Seedream) with no size/count table here, and
      // offering them would produce a request that cannot be built.
      const known = (id) => Boolean(result?.models?.[id])
      const image = (result?.available?.image ?? []).filter(known)
      const video = (result?.available?.video ?? []).filter(known)
      // The endpoint decides what it can serve. If the chosen ids are missing
      // from that list, follow the list — otherwise the save sticks a model the
      // very next request answers 404 for.
      const patch = {}
      if (image.length && !image.includes(value.imageModel)) patch.imageModel = image[0]
      if (video.length && !video.includes(value.videoModel)) patch.videoModel = video[0]
      if (Object.keys(patch).length) update(patch)
      setStatus({ ok: true, message: `共 ${image.length + video.length} 个` })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }

  const startInstall = async () => {
    setStatus(null)
    try {
      const body = await onInstallFfmpeg()
      // 返回的 install 里已经有 phase，`installingNow` 会跟着变成 true，轮询随即接上。
      if (body?.install) setFfmpegView((current) => ({ ...(current ?? {}), install: body.install }))
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }

  const recheck = async () => {
    try {
      const next = await onFfmpegStatus()
      if (next) setFfmpegView(next)
      setStatus(
        next?.found
          ? { ok: true, message: `已找到 ffmpeg ${next.version || ''}`.trim() }
          : { ok: false, message: '仍然找不到 ffmpeg' },
      )
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error) })
    }
  }

  // ---- Key 掩码：掩码 / 明文 / 用户正在输入的三态 ----------------
  const hint = keyState?.hint || ''
  const keyShown = apiKey !== '' ? apiKey : revealed !== null ? revealed : keyFocus ? '' : hint
  const keyPlaceholder = keyState.configured ? '留空表示不修改' : '粘贴 API Key'

  // ---- 输出目录：绝对路径起步，用户一改就以他改的为准 -------------
  const shownOutput = outputDraft ?? (outputPath || value.outputDir || '')

  return h(
    'div',
    { class: 'kset' },
    heading
      ? h(
          'div',
          { class: 'kset-hd' },
          h('span', { class: 'kset-title' }, heading),
          version?.label ? h('span', { class: 'kset-ver', title: version.title ?? '' }, version.label) : null,
        )
      : null,

    // -------- 通道：地址、协议、钥匙都在一起，「测试连接」和「更新模型」也属于这里
    h(
      Section,
      {
        title: '通道',
        rail: [
          keyState.configured
            ? h('span', { key: 's', class: 'kset-st ok' }, h('span', { class: 'd' }), '凭据已保存')
            : h('span', { key: 's', class: 'kset-st warn' }, h('span', { class: 'd' }), '尚未保存'),
          h('span', { key: 'sep', 'aria-hidden': 'true', style: { color: 'var(--border)' } }, '|'),
          h(
            'button',
            { key: 'a', type: 'button', class: 'kset-link', disabled: busy !== null, onClick: refreshModels },
            '更新模型',
          ),
        ],
      },
      h(Row, {
        label: '接口协议',
        auto: true,
        control: h(
          'span',
          { title: PROTOCOL_TITLE },
          h(Pills, {
            label: '接口协议',
            value: protocol,
            options: [
              { value: 'kamente', label: '原厂' },
              { value: 'openai', label: 'OPENAI' },
            ],
            onChange: switchProtocol,
          }),
        ),
      }),
      h(Row, {
        label: 'API地址',
        control: h(TextInput, {
          value: value.baseURL ?? '',
          label: 'API地址',
          mono: true,
          placeholder: protocol === 'openai' ? 'https://api.openai.com/v1' : 'https://www.kamente.com/api/v3',
          onChange: (next) => update({ baseURL: next }),
        }),
      }),
      h(Row, {
        label: 'API Key',
        control: h(
          'span',
          { class: 'kset-key' },
          h('input', {
            class: 'inp mono',
            type: 'text',
            value: keyShown,
            placeholder: keyPlaceholder,
            spellcheck: 'false',
            autocomplete: 'off',
            'aria-label': 'API Key',
            onFocus: () => setKeyFocus(true),
            onBlur: () => setKeyFocus(false),
            onChange: (event) => setApiKey(event.target.value),
          }),
          h(
            'button',
            {
              class: 'kset-eye',
              type: 'button',
              'aria-label': revealed !== null ? '隐藏完整 Key' : '显示完整 Key',
              'aria-pressed': String(revealed !== null),
              disabled: !keyState.configured && revealed === null,
              title: revealed !== null ? '隐藏' : '显示完整 Key',
              onClick: toggleReveal,
            },
            h(Icon, { name: revealed !== null ? 'eye-off' : 'eye' }),
          ),
        ),
        action: [
          h(Button, {
            key: 'test',
            disabled: busy !== null,
            onClick: test,
            children: busy === 'test' ? [h(Spinner, { key: 's' }), '测试中'] : '测试连接',
          }),
          keyState.configured
            ? h('button', { key: 'clear', type: 'button', class: 'kset-link', disabled: busy !== null, onClick: clearKey }, '清除')
            : null,
        ],
      }),
    ),

    // -------- 默认模型
    h(
      Section,
      { title: '默认模型', desc: '设置默认使用模型' },
      h(Row, {
        label: '图片模型',
        control: h(Select, {
          value: value.imageModel ?? '',
          options: imageOptions,
          label: '图片模型',
          onChange: (next) => update({ imageModel: next }),
        }),
        action: watermarkSupported
          ? [
              h('span', { key: 'n', class: 'kset-note' }, '水印'),
              h(Pills, {
                key: 'p',
                label: '水印',
                value: value.watermark === true,
                options: [
                  { value: false, label: '关' },
                  { value: true, label: '开' },
                ],
                onChange: (next) => update({ watermark: next }),
              }),
            ]
          : null,
      }),
      h(Row, {
        label: '视频模型',
        control: h(Select, {
          value: value.videoModel ?? '',
          options: videoOptions.length ? videoOptions : [{ value: '', label: '（无）' }],
          label: '视频模型',
          disabled: !hasVideo,
          onChange: (next) => update({ videoModel: next }),
        }),
      }),
    ),

    // -------- 输出
    h(
      Section,
      { title: '输出', desc: '设置素材保存目录' },
      h(Row, {
        label: '输出目录',
        wide: true,
        control: [
          h(TextInput, {
            key: 'p',
            value: shownOutput,
            label: '输出目录',
            mono: true,
            placeholder: '留空则用默认目录',
            style: { flex: '1 1 0', minWidth: 0 },
            title: shownOutput,
            onChange: (next) => {
              setOutputDraft(next)
              update({ outputDir: next })
            },
          }),
          h(Button, { key: 'o', onClick: () => onRevealOutput(), children: '打开' }),
        ],
      }),
      h(Row, {
        label: 'ffmpeg',
        control: h(TextInput, {
          value: value.ffmpegPath ?? '',
          label: 'ffmpeg 路径',
          mono: true,
          placeholder: '自动检测；找不到时手填 D:\\tools\\ffmpeg.exe',
          onChange: (next) => update({ ffmpegPath: next }),
        }),
        action: [
          // 安装期间按钮本身就是状态（「安装中 42%」），再挤一个「找不到」进
          // 156px 的轨道就会被裁掉半个点。
          installingNow
            ? null
            : ffmpegView?.found
              ? h('span', { key: 'st', class: 'kset-st ok' }, h('span', { class: 'd' }), ffmpegView.version || '已找到')
              : ffmpegView
                ? h('span', { key: 'st', class: 'kset-st err' }, h('span', { class: 'd' }), '找不到')
                : null,
          installingNow
            ? h(Button, { key: 'b', disabled: true, children: [h(Spinner, { key: 's' }), installText] })
            : ffmpegView?.found
              ? h(Button, { key: 'b', disabled: busy !== null, onClick: recheck, children: '重新检测' })
              : h(Button, { key: 'b', disabled: busy !== null, onClick: startInstall, children: '安装' }),
        ],
      }),
    ),

    h(
      'div',
      { class: 'kset-foot' },
      dirty ? h('span', { class: 'k-dirty' }, h('span', { class: 'dot' }), '有改动未保存') : null,
      h(Button, {
        variant: 'primary',
        disabled: busy !== null,
        onClick: save,
        className: 'save',
        children: busy === 'save' ? [h(Spinner, { key: 's' }), '保存中'] : '保存设置',
      }),
    ),
    h(StatusLine, { status }),
  )
}
