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
 *   2. 右侧动作贴在同一个右边缘上，形成一列 —— 状态点、测试、安装、打开都在那儿。
 *
 * 三处交互在这一版里是新加的：
 *
 *   - **API Key 掩码**：默认显示真 key 的头尾各 4 位（`sk-demo*******abcd`），输入框
 *     右内侧一枚眼睛；点一下才向本地服务要明文（`GET /api/config/key`），再点一次
 *     只清回掩码。聚焦即清空掩码，按「留空表示不修改」处理。
 *   - **ffmpeg 一键安装**：找不到时轨道里是「安装」，点下去在服务端后台跑（Windows
 *     下载静态包；macOS 先 `brew install ffmpeg`，没有 Homebrew 就下单文件静态构建），
 *     面板轮询 `GET /api/ffmpeg` 的 `install.phase/received/total` 把按钮文案变成
 *     「安装中 42%」；装好之后按钮变「重新检测」。输入框占满整列：**装了就把检测到
 *     的路径写进占位符，没装就是「未检测到ffmpeg」**，不再在旁边写「已找到 ffmpeg 9.0.2」。
 *   - **更新按钮**：服务端顺带问一次 ffmpeg.org 的最新版本（6 小时缓存，失败不报错），
 *     装着的比它旧时「更新」可点，否则是灰的 —— 灰代表「没有可更新的版本」，不是坏了。
 *   - **重新检测每次都真探测**：服务端不吃缓存，自动检测取版本最高的那一个，所以
 *     装完新版点一下就能看到新版号，不用重开窗口。
 *   - **输出目录显示完全路径**：`/api/config` 给的 `outputPath` 是 resolve 过的绝对
 *     路径，字段用它起步（配置里存的相对值不动，除非用户真的改了它）。
 *
 * 0.2.48 把「结果」搬回产生它的那一行：页脚左下角那条常驻的结果提示删掉了 ——
 * 测试结果落在「测试」按钮左边，保存结果落在「保存设置」左边，更新模型的结果跟在
 * 链接后面，ffmpeg 的失败落在「输出」节头。同一版把 API地址 / API Key 两个输入框
 * 收到控件列的 70%（556 → 389），输出目录的输入框与 ffmpeg 等宽（556）—— 省出来的
 * 地方正好让「测试」按钮前面那句话放得下，也让两列输入框的右沿各自对齐。
 *
 * 0.2.49 收干净了右沿：图片行的两颗开关换成「水印 → 对话显示」，视频行也排成满宽行，
 * 两颗开关整组贴到表单右沿 —— 于是两颗「对话显示」上下对齐成列，右沿和通道 / 输出
 * 两节的「测试」「清除」「安装」同一条竖线；输出目录的「打开」也不再跟在输入框尾巴上，
 * 而是贴右沿，和上下两行的按钮对齐。
 *
 * 0.2.52 把「结果」又收回页脚一处：测试、更新模型、安装 / 重新检测、保存说的话都落在
 * 「保存」左边那一格，行内不再各自占位。同时修掉「点重新检测没有任何反馈」——先给一句
 * 「正在重新检测…」，再报这次真探测的结果（已检测到 ffmpeg 9.0.2 / 仍未检测到 ffmpeg）。
 * 保存按钮从「保存设置」缩成「保存」，宽度和它上面那颗「重新检测」一样（76）。
 */
import { h, useState, useEffect, useRef } from './runtime.js'
import { servedIds } from './data.js'
import { confirmAction } from './overlay.js'
import { Button, Icon, Pills, Select, Spinner, TextInput } from './ui.js'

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

/**
 * 一行 = 一个设置项。`action` 落在固定 156px 的右轨道里；`wide` 行没有轨道。
 * `narrow` 把控件列收到 389（API地址 / API Key）；`keyRow` 让右轨道按内容长，
 * 结果文字才有地方停在「测试」按钮左边。
 */
function Row({ label, control, action = null, wide = false, auto = false, narrow = false, keyRow = false }) {
  const controlCells = Array.isArray(control) ? control : [control]
  const actionCells = Array.isArray(action) ? action : action ? [action] : []
  return h(
    'div',
    { class: `kset-row${wide ? ' wide' : ''}${keyRow ? ' keyrow' : ''}` },
    h('span', { class: 'kset-lb' }, label),
    h('span', { class: `kset-cv${auto ? ' auto' : ''}${narrow ? ' narrow' : ''}` }, ...controlCells),
    wide ? null : h('span', { class: 'kset-act' }, ...actionCells),
  )
}

const PROTOCOL_TITLE = [
  '原厂：豆包 Seedream / Seedance 原厂协议 · 图片与视频',
  'OpenAI：OpenAI Images 协议（gpt-image-1 / DALL·E）· 仅图片',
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
  onDeleteWorks = async () => ({}),
  busy = null,
  dirty = false,
  heading = null,
}) {
  const [apiKey, setApiKey] = useState('')
  const [revealed, setRevealed] = useState(null)
  const [keyFocus, setKeyFocus] = useState(false)
  // `status` 带着 `where`：一句话只出现在产生它的那一行，不再有页脚那条常驻提示。
  const [status, setStatus] = useState(null)
  const [outputDraft, setOutputDraft] = useState(null)
  const [deleting, setDeleting] = useState(false)
  const [ffmpegView, setFfmpegView] = useState(ffmpeg)
  // The poll below reads `value` from the tick, not from its own closure.
  const valueRef = useRef(value)
  valueRef.current = value

  // ---- ffmpeg 安装：状态完全由服务端数据驱动 --------------------------
  // 面板刷新之后下载可能还在跑，所以「正在安装」不是本地开关，而是 GET /api/ffmpeg
  // 带回来的 phase —— 这样重开窗口也能接着看进度。
  const install = ffmpegView?.install ?? null
  const installingNow = install?.phase === 'downloading' || install?.phase === 'extracting' || install?.phase === 'installing'
  const percent = installingNow && install.total > 0 ? Math.min(100, Math.round((install.received / install.total) * 100)) : 0
  const installText = install?.phase === 'extracting' ? '解压中' : percent ? `安装中 ${percent}%` : '安装中'

  // ffmpeg 行：占位符和「能不能点安装」都按服务端报的平台走。空字符串是旧服务，
  // 那时只有 Windows 分支，就按 Windows 说。
  const ffmpegPlatform = ffmpegView?.platform ?? ''
  const ffmpegFound = ffmpegView?.found === true
  const canInstallFfmpeg = ffmpegPlatform === '' || ffmpegPlatform === 'win32' || ffmpegPlatform === 'darwin'
  // 装了就把**检测到的路径**写进占位符 —— 它只是「现在用的是哪个」，用户真填了值才算覆盖，
  // 所以不代填、不弄脏草稿。没装就是「未检测到ffmpeg」。
  const ffmpegPlaceholder = !ffmpegView ? '检测中…' : ffmpegFound ? ffmpegView.path : '未检测到ffmpeg'
  const ffmpegHint = !ffmpegView
    ? '正在检测 ffmpeg'
    : ffmpegFound
      ? `ffmpeg ${ffmpegView.version || ''}\n${ffmpegView.path}`.trim()
      : canInstallFfmpeg
        ? '未检测到 ffmpeg，点右侧「安装」下载一个'
        : '未检测到 ffmpeg：用系统包管理器装好，再把路径填进来'
  // 更新：服务端问过 ffmpeg.org 才知道有没有新版。pending 时先灰着，问到了再说。
  const ffmpegUpdate = ffmpegView?.update ?? null
  const ffmpegNewer = ffmpegUpdate?.newer === true
  const ffmpegUpdateTitle = ffmpegNewer
    ? `更新到 ${ffmpegUpdate.latest}（当前 ${ffmpegView?.version || '未知'}）`
    : ffmpegUpdate?.pending
      ? '正在检查新版本…'
      : ffmpegUpdate?.latest
        ? `已是最新版本（${ffmpegUpdate.latest}）`
        : ffmpegUpdate?.error
          ? `检查更新失败：${ffmpegUpdate.error}`
          : '没有可更新的版本'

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
      if (next.install?.phase === 'error') setStatus({ ok: false, message: next.install.message || '安装失败', where: 'ffmpeg' })
      if (next.install?.phase === 'done')
        setStatus({ ok: true, message: `已安装 ffmpeg${next.version ? ` ${next.version}` : ''}`, where: 'ffmpeg' })
    }
    const id = setInterval(tick, 700)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [installingNow])

  // 「有没有新版本」是服务端后台去问 ffmpeg.org 的：第一次 GET 只回 `pending`，
  // 所以这里补几拍，问到了就把「更新」点亮（最多问 6 次，之后等下次打开设置）。
  const updatePending = ffmpegView?.update?.pending === true
  useEffect(() => {
    if (!updatePending || installingNow) return undefined
    let alive = true
    let left = 6
    const id = setInterval(async () => {
      if (!alive) return
      left -= 1
      if (left <= 0) {
        clearInterval(id)
        return
      }
      let next = null
      try {
        next = await onFfmpegStatus()
      } catch {
        return
      }
      if (!alive || !next) return
      setFfmpegView(next)
    }, 1500)
    return () => {
      alive = false
      clearInterval(id)
    }
  }, [updatePending, installingNow])

  const update = (patch) => onChange(patch)

  // 一句话只出现在一个地方：页脚「保存」按钮的左边（0.2.52 把各行的结果都收到这儿）。
  // `where` 还留着 —— 用来判断某个动作是不是还在跑（比如保存中），不再决定画在哪。
  // 三态：ok → 绿、false → 红、null → 中性灰（「正在…」这种进行中的话）。
  const resultAt = (where) => (status && status.where === where ? status : null)
  const resultText = (entry, key = 'r') =>
    entry
      ? h(
          'span',
          { key, class: `kset-res ${entry.ok === true ? 'ok' : entry.ok === false ? 'err' : ''}`, title: entry.message },
          entry.message,
        )
      : null

  const save = async () => {
    if (busy !== null) return
    // 保存按钮不再「没改动就灰着」：灰按钮既不说为什么，也把「我到底改了没有」
    // 藏了起来。点一下给一句「没有改动」更清楚。
    if (!dirty && !apiKey) {
      setStatus({ ok: true, message: '没有改动', where: 'save' })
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
          ? { ok: true, message: '已保存；插件配置要重开窗口后同步', where: 'save' }
          : { ok: true, message: '已保存', where: 'save' },
      )
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'save' })
    }
  }

  const test = async () => {
    setStatus(null)
    try {
      // 输入框空着时测的是已保存的 Key：服务端要求显式说 `useSaved`，免得一个
      // 不带 key 的请求被当成「随便拿哪把钥匙都行」。
      const result = await onTest({ baseURL: value.baseURL, ...(apiKey ? { apiKey } : { useSaved: true }) })
      setStatus({
        ok: !!result?.ok,
        message: result?.message || (result?.ok ? '连接成功' : '测试失败'),
        where: 'test',
      })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'test' })
    }
  }

  const clearKey = async () => {
    setStatus(null)
    try {
      await onClearKey()
      setRevealed(null)
      setApiKey('')
      setStatus({ ok: true, message: '已清除', where: 'key' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'key' })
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
      if (!key) setStatus({ ok: false, message: '没有读到已保存的 Key', where: 'key' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'key' })
    }
  }

  const refreshModels = async () => {
    setStatus(null)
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
      setStatus({ ok: true, message: `共 ${image.length + video.length} 个`, where: 'models' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'models' })
    }
  }

  // 安装与更新是同一条后台作业，区别只在 `upgrade`：更新会强制重新下载（Windows）
  // 或在 Homebrew 上走 `brew upgrade`，而不是遇到已安装就直接返回。
  const startInstall = async (options = {}) => {
    setStatus(null)
    try {
      const body = await onInstallFfmpeg(options)
      // 返回的 install 里已经有 phase，`installingNow` 会跟着变成 true，轮询随即接上。
      if (body?.install) setFfmpegView((current) => ({ ...(current ?? {}), install: body.install }))
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'ffmpeg' })
    }
  }

  // 重新检测：先给一句「正在…」，再把这次真探测的结果说出来 —— 以前成功时什么都没变，
  // 看起来就像按钮坏了。
  const recheck = async () => {
    setStatus({ ok: null, message: '正在重新检测…', where: 'ffmpeg' })
    try {
      const next = await onFfmpegStatus()
      if (next) setFfmpegView(next)
      if (!next) setStatus({ ok: false, message: '检测没有返回结果', where: 'ffmpeg' })
      else if (next.found)
        setStatus({ ok: true, message: `已检测到 ffmpeg${next.version ? ` ${next.version}` : ''}`, where: 'ffmpeg' })
      else setStatus({ ok: false, message: '仍未检测到 ffmpeg', where: 'ffmpeg' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'ffmpeg' })
    }
  }

  // 删除作品目录：卸载默认保留它，所以这是唯一会删作品的入口，必须先确认。
  const deleteWorks = async () => {
    const yes = await confirmAction({
      title: '删除作品目录',
      message: `将删除 ${outputPath || '作品目录'} 下的全部图片、视频和作品记录，不经过回收站，删除后无法恢复。\n\n卸载插件不会自动删除这个目录；只有在这里确认才会删。`,
      confirmLabel: '删除作品目录',
      danger: true,
    })
    if (!yes) return
    setDeleting(true)
    try {
      const result = await onDeleteWorks()
      if (result?.ok === false) throw new Error(result.message ?? '删除失败')
      setStatus({ ok: true, message: '作品目录已删除', where: 'works' })
    } catch (error) {
      setStatus({ ok: false, message: String(error?.message ?? error), where: 'works' })
    } finally {
      setDeleting(false)
    }
  }

  // ---- Key 掩码：掩码 / 明文 / 用户正在输入的三态 ----------------
  const hint = keyState?.hint || ''
  const keyShown = apiKey !== '' ? apiKey : revealed !== null ? revealed : keyFocus ? '' : hint
  const keyPlaceholder = keyState.configured ? '留空表示不修改' : '粘贴 API Key'

  // ---- 输出目录：绝对路径起步，用户一改就以他改的为准 -------------
  const shownOutput = outputDraft ?? (outputPath || value.outputDir || '')

  /**
   * 行内开关：一颗「小标题 + 关/开」贴在控件右侧。
   * 「对话显示」和「水印」共用这一套结构 —— 挨着排在同一行时，
   * 高度、标签宽度、间距才是同一套，不会一个高一脚一个低一脚。
   */
  const inlineSwitch = ({ key, text, aria, title, field, on = true }) =>
    h(
      'span',
      { key, class: 'kset-pillsw', title },
      h('span', { class: 'kset-note' }, text),
      h(Pills, {
        label: aria,
        value: value[field] === on,
        options: [
          { value: false, label: '关' },
          { value: true, label: '开' },
        ],
        onChange: (next) => update({ [field]: next }),
      }),
    )

  /**
   * 「对话显示」开关：图片、视频各一颗，挂在各自模型下拉的同一行右侧，
   * 分别控制输入框里那一颗胶囊；关掉只是不渲染，不是变灰。
   */
  const showPillSwitch = (field, kindLabel) =>
    inlineSwitch({
      key: `show-${field}`,
      text: '对话显示',
      aria: `对话显示（${kindLabel}胶囊）`,
      title: `在对话输入框右侧显示${kindLabel}模型胶囊，切换后立即生效`,
      field,
    })

  /** 水印紧接「对话显示」，同一行连着读；不支持水印的图片通道不出这一颗。 */
  const watermarkSwitch = watermarkSupported
    ? inlineSwitch({
        key: 'watermark',
        text: '水印',
        aria: '水印',
        title: '生成的图片带可见水印',
        field: 'watermark',
      })
    : null

  return h(
    'div',
    { class: 'kset' },
    heading
      ? h(
          'div',
          { class: 'kset-hd' },
          h('span', { class: 'kset-title' }, heading),
        )
      : null,

    // -------- 通道：地址、协议、钥匙都在一起，「测试」和「更新模型」也属于这里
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
              { value: 'openai', label: 'OpenAI' },
            ],
            onChange: switchProtocol,
          }),
        ),
      }),
      h(Row, {
        label: 'API地址',
        // 地址与 Key 两个输入框收到控件列的 70%（556 → 389）：整条 URL 依然一眼看得见，
        // 另一半让给 Key 行「测试」按钮前面那句结果。
        narrow: true,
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
        narrow: true,
        // 这一行的轨道按内容长，结果文字才停得下、且停在「测试」按钮左边。
        keyRow: true,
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
          // 结果统一在页脚：这一格只剩「测试」和「清除」，轨道不用再给一句话让位。
          h(Button, {
            key: 'test',
            disabled: busy !== null,
            onClick: test,
            children: busy === 'test' ? [h(Spinner, { key: 's' }), '测试中'] : '测试',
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
        // 下拉守左沿，两颗开关整体贴右沿（下拉 → 水印 → 对话显示）：右沿和「通道」
        // 「输出」两节里的动作按钮落在同一条竖线上，两颗「对话显示」上下对齐成
        // 一列。`wide` 让控件列吃掉右侧轨道那 156px，开关才够走到表单右沿。
        wide: true,
        control: [
          h(Select, {
            key: 's',
            value: value.imageModel ?? '',
            options: imageOptions,
            label: '图片模型',
            onChange: (next) => update({ imageModel: next }),
          }),
          watermarkSwitch,
          showPillSwitch('showImagePill', '图片'),
        ],
      }),
      h(Row, {
        label: '视频模型',
        // 和图片行同一条右沿：`wide` 才有那 728 的控件列，开关走到表单右边。
        wide: true,
        control: [
          h(Select, {
            key: 's',
            value: value.videoModel ?? '',
            options: videoOptions.length ? videoOptions : [{ value: '', label: '（无）' }],
            label: '视频模型',
            disabled: !hasVideo,
            onChange: (next) => update({ videoModel: next }),
          }),
          showPillSwitch('showVideoPill', '视频'),
        ],
      }),
    ),

    // -------- 输出
    h(
      Section,
      {
        title: '输出',
        desc: '设置素材保存目录',
        // 节头不再挂一句结果：安装/重新检测的话也去页脚（统一在一处说）。
      },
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
            // 与下面 ffmpeg 那一行的输入框等宽（556）：两行的右沿在同一条线上；
            // 「打开」不再跟在输入框尾巴上，而是贴到表单右沿，和上下两行的
            // 「测试 / 安装」对齐（输入框因此不必拉成 728 的一片）。
            style: { flex: '0 1 556px', width: 556, minWidth: 0 },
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
        control: h(
          'span',
          { class: 'kset-fw' },
          h(TextInput, {
            value: value.ffmpegPath ?? '',
            label: 'ffmpeg 路径',
            mono: true,
            // 装了 → 显示检测到的路径；没装 → 「未检测到ffmpeg」。
            placeholder: ffmpegPlaceholder,
            title: ffmpegHint,
            onChange: (next) => update({ ffmpegPath: next }),
          }),
        ),
        // 装了才有「更新 / 重新检测」两个动作；没装就只剩「安装」——检测按钮换成安装，
        // 不用先点一下才知道该装。Linux 没有一键安装，给一句怎么装。
        action: installingNow
          ? h(Button, { key: 'b', disabled: true, children: [h(Spinner, { key: 's' }), installText] })
          : ffmpegFound
            ? [
                h(Button, {
                  key: 'u',
                  disabled: busy !== null || !ffmpegNewer,
                  title: ffmpegUpdateTitle,
                  onClick: () => startInstall({ upgrade: true }),
                  children: '更新',
                }),
                h(Button, { key: 'b', disabled: busy !== null, onClick: recheck, children: '重新检测' }),
              ]
            : canInstallFfmpeg
              ? h(Button, { key: 'b', disabled: busy !== null, onClick: () => startInstall(), children: '安装' })
              : h('span', { key: 'b', class: 'kset-note', title: '这个平台没有一键安装，请用系统包管理器安装' }, '用包管理器安装'),
      }),
    ),

    // 卸载会清掉整个状态目录，只留作品；所以作品只能从这里显式确认删除。
    h(
      Section,
      {
        title: '本机数据',
        desc: '卸载会删除整个 Kmedia 状态目录（配置、密钥、缓存、ffmpeg）；作品目录默认保留',
      },
      h(Row, {
        label: '作品目录',
        control: h('span', { class: 'kset-note', title: outputPath }, outputPath || '默认目录'),
        action: h(Button, {
          variant: 'danger',
          disabled: deleting || busy !== null,
          onClick: deleteWorks,
          children: deleting ? '删除中…' : '删除作品目录…',
        }),
      }),
    ),

    // 页脚：一句话 + 一颗「保存」。所有动作的结果都落在按钮左边这一处 ——
    // 测试、更新模型、安装/重新检测、保存自己说的话，都在同一个位置读。
    h(
      'div',
      { class: 'kset-foot' },
      h(
        'span',
        { class: 'kset-foot-end' },
        resultText(status, 'status'),
        h(Button, {
          variant: 'primary',
          disabled: busy !== null,
          onClick: save,
          className: 'save',
          children: busy === 'save' ? [h(Spinner, { key: 's' }), '保存中'] : '保存',
        }),
      ),
    ),
  )
}
