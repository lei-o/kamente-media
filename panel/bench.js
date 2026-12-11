/**
 * 工作台 — 图片 / 视频 / 编排 in one screen.
 *
 * Layout: the result on the left, the only parameter form on the right (56px
 * label column + controls, one filled primary button, prompt last). Everything
 * selectable comes from the capability table; switching a model keeps what still
 * fits, falls back for what does not, and removes rows the model lacks.
 *
 * 0.2.28 表单顺序改成「先参数、后描述」：模型 → 画面 → 参考图 → 生成 → 生成按钮 →
 * 提示词。提示词原来是整张表的第一块，把 88px 的输入框顶在最上面，尺寸和按钮被
 * 挤到折线以下；它又是写完基本不动的字段，放在按钮正下方更顺手。代价是「按钮在
 * 它依赖的字段之前」——所以按钮不再灰着等人猜：提示词空着时点它，焦点直接进输入框，
 * 分组标题上写一句「先写一句描述」。
 */
import { h, frag, useState, useEffect, useRef, useCallback } from './runtime.js'
import {
  Icon,
  Pills,
  SizeGrid,
  Select,
  Row,
  Value,
  TextInput,
  Button,
  Empty,
} from './ui.js'
import { durationRange, modelsOf, pixelsFor, reconcile, resetForModel, secondsLeft, servedIds, sizeText } from './data.js'
import { PreviewPortal } from './overlay.js'
import { AssetPicker } from './picker.js'
import { pickLocalImage } from './local-file.js'
import { CutPanel } from './cut.js'

const CHIPS = {
  img: [
    { label: '产品白底图', text: '纯白背景，产品居中，柔和顶光，干净边缘。' },
    { label: '人像写真', text: '半身人像，柔光，浅景深，皮肤质感清晰。' },
    { label: '海报底图', text: '大面积留白，左侧放主体，右侧留文字空间。' },
    { label: '电影感', text: '宽银幕构图，低调布光，颗粒细腻。' },
  ],
  vid: [
    { label: '产品特写', text: '产品特写，镜头缓慢推近，背景虚化。' },
    { label: '人物出镜', text: '人物正面出镜，自然走动，半身构图。' },
    { label: '街景空镜', text: '街景空镜，行人稀疏，光线偏冷。' },
    { label: '一镜到底', text: '不切镜头，一次跟随走完整个场景。' },
  ],
}

export function makeImageState(caps, config, served) {
  const options = modelsOf(caps, 'image').filter((entry) => !served || served.includes(entry.id))
  const model = options.some((entry) => entry.id === config?.imageModel) ? config.imageModel : options[0]?.id
  const spec = caps?.[model]
  if (!spec) return null
  const resolution = spec.defaults.resolution
  const ratio = spec.defaults.ratio
  const pair = resolution && ratio ? pixelsFor(spec, resolution, ratio) : null
  const size = pair ?? spec.defaults.size
  // 最低档起步：数量 1、官方最低分辨率、水印关。不读设置里的“上次尺寸/数量”，
  // 否则昨天用过 4K 会让今天第一次打开就按 4K 计费。
  return {
    model,
    prompt: '',
    width: size[0],
    height: size[1],
    ...(resolution ? { resolution } : {}),
    ...(ratio ? { ratio } : {}),
    count: spec.defaults.count,
    format: spec.defaults.format,
    watermark: spec.defaults.watermark,
    seed: '',
    refs: [],
  }
}

export function makeVideoState(caps, config, served) {
  const options = modelsOf(caps, 'video').filter((entry) => !served || served.includes(entry.id))
  const model = options.some((entry) => entry.id === config?.videoModel) ? config.videoModel : options[0]?.id
  const spec = caps?.[model]
  if (!spec) return null
  const resolution = spec.defaults.resolution
  const ratio = spec.defaults.ratio
  const pair = resolution && ratio ? pixelsFor(spec, resolution, ratio) : null
  const size = pair ?? spec.defaults.size
  return {
    model,
    prompt: '',
    width: size[0],
    height: size[1],
    ...(resolution ? { resolution } : {}),
    ...(ratio ? { ratio } : {}),
    duration: spec.defaults.duration,
    count: spec.defaults.count,
    watermark: spec.defaults.watermark,
    seed: '',
    firstFrame: null,
    lastFrame: null,
  }
}

export function BenchTab({ ws }) {
  const caps = ws.caps?.models ?? {}
  // What the endpoint reported in the last 拉取模型; a model outside it is not
  // offered here either, so the bench cannot ask for something it will reject.
  const served = { image: servedIds(ws.caps, 'image'), video: servedIds(ws.caps, 'video') }
  const servedKey = `${(served.image ?? []).join(',')}|${(served.video ?? []).join(',')}`
  const config = ws.config ?? {}
  const [img, setImg] = useState(() => makeImageState(caps, config, served.image))
  const [vid, setVid] = useState(() => makeVideoState(caps, config, served.video))
  const [cut, setCut] = useState({ clips: [], transition: 'cut', transitionSec: 0.5, subtitle: { enabled: false, fontSize: 'medium', texts: {} }, audio: { music: null, keepOriginal: true }, size: 'source' })
  const [jobs, setJobs] = useState({ img: null, vid: null, cut: null })
  const [payloads, setPayloads] = useState({ img: null, vid: null, cut: null })
  const [errors, setErrors] = useState({ img: null, vid: null, cut: null })
  const [busy, setBusy] = useState({ img: false, vid: false, cut: false })
  const [cache, setCache] = useState({})
  const [picker, setPicker] = useState(null)
  const [refNote, setRefNote] = useState('')
  const [selected, setSelected] = useState(0)
  const [viewing, setViewing] = useState(null)

  const mode = ws.mode
  const setMode = ws.setMode

  // A protocol switch replaces the whole capability table. The form state was
  // seeded from the previous table, so its model id may no longer exist — then
  // both forms find no spec and the bench renders as an empty result column.
  const capsKey = Object.keys(caps).sort().join('|')
  useEffect(() => {
    setImg((current) => {
      if (!current || !caps[current.model] || (served.image && !served.image.includes(current.model))) {
        return makeImageState(caps, config, served.image)
      }
      return { ...reconcile(current.model, current, caps), prompt: current.prompt, seed: current.seed }
    })
    setVid((current) => {
      if (!current || !caps[current.model] || (served.video && !served.video.includes(current.model))) {
        return makeVideoState(caps, config, served.video)
      }
      return { ...reconcile(current.model, current, caps), prompt: current.prompt, seed: current.seed }
    })
  }, [capsKey, servedKey])

  // ---- one-shot seed from 作品 / 灵感 -------------------------------------
  useEffect(() => {
    const seed = ws.benchSeed
    if (!seed) return
    if (seed.mode === 'img' && img) {
      setImg((current) => ({
        ...reconcile(seed.model ?? current.model, { ...current, ...(seed.params ?? {}) }, caps),
        prompt:
          seed.prompt !== undefined
            ? seed.prompt
            : seed.appendText
              ? appendText(current.prompt, seed.appendText)
              : seed.removeText
                ? removeText(current.prompt, seed.removeText)
                : current.prompt,
        refs: seed.refs ?? current.refs,
      }))
    }
    if (seed.mode === 'vid' && vid) {
      setVid((current) => ({
        ...reconcile(seed.model ?? current.model, { ...current, ...(seed.params ?? {}) }, caps),
        prompt:
          seed.prompt !== undefined
            ? seed.prompt
            : seed.appendText
              ? appendText(current.prompt, seed.appendText)
              : seed.removeText
                ? removeText(current.prompt, seed.removeText)
                : current.prompt,
        firstFrame: seed.firstFrame ?? current.firstFrame,
      }))
    }
    if (!seed.mode && img) {
      setImg((current) => ({
        ...current,
        prompt: seed.appendText ? appendText(current.prompt, seed.appendText) : seed.removeText ? removeText(current.prompt, seed.removeText) : current.prompt,
      }))
      setVid((current) => current && ({
        ...current,
        prompt: seed.appendText ? appendText(current.prompt, seed.appendText) : seed.removeText ? removeText(current.prompt, seed.removeText) : current.prompt,
      }))
    }
  }, [ws.benchSeed])

  // ---- clips queued from 作品 ---------------------------------------------
  useEffect(() => {
    if (!ws.clipQueue.length) return
    setCut((current) => {
      const known = new Set(current.clips.map((clip) => clip.id))
      const add = ws.clipQueue.filter((work) => !known.has(work.id)).map((work) => ({ ...work, in: null, out: null }))
      return { ...current, clips: [...current.clips, ...add] }
    })
    ws.clearClipQueue()
  }, [ws.clipQueue])

  const taskOf = useCallback((key) => ws.tasks.find((task) => task.id === jobs[key]) ?? null, [ws.tasks, jobs])

  useEffect(() => {
    for (const key of ['img', 'vid', 'cut']) {
      const task = ws.tasks.find((entry) => entry.id === jobs[key])
      const id = task?.phase === 'done' ? task.result?.workId : null
      if (id && !cache[id]) {
        ws.api
          .work(id)
          .then((body) => setCache((current) => ({ ...current, [id]: body.work })))
          .catch(() => {})
      }
    }
  }, [ws.tasks])

  const submit = async (key, payload) => {
    setErrors((current) => ({ ...current, [key]: null }))
    setBusy((current) => ({ ...current, [key]: true }))
    setPayloads((current) => ({ ...current, [key]: payload }))
    try {
      const task = key === 'cut' ? await ws.renderFilm(payload) : await ws.generate(payload)
      setJobs((current) => ({ ...current, [key]: task?.id ?? null }))
    } catch (error) {
      setErrors((current) => ({ ...current, [key]: String(error?.message ?? error) }))
    } finally {
      setBusy((current) => ({ ...current, [key]: false }))
    }
  }

  const retry = (key) => {
    const payload = payloads[key]
    if (payload) submit(key, payload)
  }

  // 0.2.30: 输入框搬到了左边主栏（结果下方），所以「点了生成但还没写描述」这件事
  // 也归这里管：两个模式的 gate 都在这一层，不能再藏在表单组件里。
  const imgGate = usePromptGate(img, setImg, () => submit('img', imagePayload(img)))
  const vidGate = usePromptGate(vid, setVid, () => submit('vid', videoPayload(vid)))

  /**
   * 参考图 / 首帧 / 尾帧：点下去就是操作系统的「打开文件」对话框，选完把 data URL
   * 交给调用方放进表单。取消 = 什么都不发生；选不了（太大 / 读不出来）就在输入框
   * 里那句话下面留一行说明，而不是弹一个 alert 打断。
   */
  const pickInto = async (apply) => {
    const picked = await pickLocalImage()
    if (!picked) return
    if (picked.error) {
      setRefNote(picked.error)
      return
    }
    setRefNote('')
    apply(picked.asset)
  }

  /** 图片模式的参考图：有 index 就替换那一张，没有就往后排，上限仍由能力表决定。 */
  const setRefAt = (index, asset) =>
    setImg((current) => {
      const max = caps[current.model]?.refMax ?? 1
      const refs = [...(current.refs ?? [])]
      if (typeof index === 'number') refs[index] = asset
      else refs.push(asset)
      return { ...current, refs: refs.slice(0, max) }
    })

  if (!img) {
    return h('div', { class: 'hint' }, '能力表还没有加载')
  }
  // A protocol can ship images only (OpenAI Images): keep 图片 usable and say
  // why the other tabs are gone instead of blanking the whole bench.
  const hasVideo = Boolean(vid)
  const activeMode = !hasVideo && mode === 'vid' ? 'img' : mode
  const task = taskOf(activeMode === 'img' ? 'img' : activeMode === 'vid' ? 'vid' : 'cut')
  const work = task?.phase === 'done' && task.result?.workId ? cache[task.result.workId] : null

  const resultProps = (key, kind, title) => ({
    title,
    state: task,
    work,
    error: errors[key],
    onRetry: () => retry(key),
    onCancel: () => ws.cancelTask(task?.id),
    kind,
    selected: kind === 'img' ? selected : 0,
    onSelect: kind === 'img' ? setSelected : () => {},
    onOpen: setViewing,
    workApi: ws,
  })

  // 参考图上限决定了左侧槽位和占位文案：模型不吃参考图时，槽位和「添加参考图」都不出现。
  const refMax = caps[img.model]?.refMax ?? 0
  const imageRefs = img.refs ?? []
  const imageComposer = h(Composer, {
    refs: imageRefs.map((ref, index) =>
      h(RefChip, {
        key: `${ref.value}-${index}`,
        label: `参考图 ${index + 1}`,
        url: ref.url,
        ariaLabel: `参考图 ${index + 1}，点击更换`,
        onClick: () => pickInto((asset) => setRefAt(index, asset)),
        onClear: () => setImg((current) => ({ ...current, refs: (current.refs ?? []).filter((_, i) => i !== index) })),
      }),
    ),
    add: (() => {
      if (refMax <= 0 || imageRefs.length >= refMax) return null
      const label = refMax > 1 ? `添加参考图（最多 ${refMax} 张）` : '添加参考图'
      return h(RefChip, { label, ariaLabel: '添加参考图', onClick: () => pickInto((asset) => setRefAt(undefined, asset)) })
    })(),
    value: img.prompt,
    onChange: imgGate.type,
    hint:
      refMax > 0 ? '选择参考图、输入文字，描述你想生成的图片。' : '输入文字，描述你想生成的图片。',
    chips: CHIPS.img,
    inputRef: imgGate.promptRef,
    need: imgGate.need,
    note: refNote,
    busy: busy.img,
    onGenerate: imgGate.fire,
  })

  const videoComposer = vid
    ? h(Composer, {
        refs: [
          h(RefChip, {
            key: 'firstFrame',
            label: vid.firstFrame ? '首帧' : '添加首帧',
            caption: '首帧',
            url: vid.firstFrame?.url,
            ariaLabel: vid.firstFrame ? '首帧，点击更换' : '添加首帧',
            onClick: () => pickInto((asset) => setVid((current) => ({ ...current, firstFrame: asset }))),
            onClear: vid.firstFrame ? () => setVid((current) => ({ ...current, firstFrame: null })) : null,
          }),
          caps[vid.model]?.lastFrame
            ? h(RefChip, {
                key: 'lastFrame',
                label: vid.lastFrame ? '尾帧' : '添加尾帧',
                caption: '尾帧',
                url: vid.lastFrame?.url,
                ariaLabel: vid.lastFrame ? '尾帧，点击更换' : '添加尾帧',
                onClick: () => pickInto((asset) => setVid((current) => ({ ...current, lastFrame: asset }))),
                onClear: vid.lastFrame ? () => setVid((current) => ({ ...current, lastFrame: null })) : null,
              })
            : null,
        ].filter(Boolean),
        add: null,
        value: vid.prompt,
        onChange: vidGate.type,
        hint: '选择首帧、输入文字，描述你想生成的视频。',
        chips: CHIPS.vid,
        inputRef: vidGate.promptRef,
        need: vidGate.need,
        note: refNote,
        busy: busy.vid,
        onGenerate: vidGate.fire,
      })
    : null

  return frag([
    h(
      'div',
      { class: 'modes', role: 'tablist', 'aria-label': '做什么' },
      [
        { id: 'img', label: '图片', icon: 'image' },
        { id: 'vid', label: '视频', icon: 'film', disabled: !hasVideo },
        { id: 'cut', label: '编排', icon: 'stack' },
      ].map((entry) =>
        h(
          'button',
          {
            key: entry.id,
            class: 'mode',
            type: 'button',
            role: 'tab',
            disabled: Boolean(entry.disabled),
            title: entry.disabled ? '当前协议没有视频模型' : undefined,
            'aria-selected': String(activeMode === entry.id),
            onClick: () => {
              if (!entry.disabled) setMode(entry.id)
            },
          },
          h(Icon, { name: entry.icon }),
          entry.label,
        ),
      ),
    ),
    activeMode === 'cut'
      ? h(
          'div',
          { class: 'bencols' },
          h('div', { class: 'k-stage' }, h(ResultColumn, resultProps('cut', 'cut', '成片'))),
          h(CutPanel, {
            state: cut,
            setState: setCut,
            caps,
            onSubmit: () => submit('cut', filmPayload(cut)),
            busy: busy.cut,
            onPickClip: () => setPicker(true),
            works: ws.works.items,
          }),
        )
      : h(
          'div',
          { class: 'bencols' },
          // 主栏：结果在上、输入框在下。参数是配角，站右边一窄列。
          h(
            'div',
            { class: 'k-stage' },
            h(ResultColumn, resultProps(activeMode, activeMode, '结果')),
            activeMode === 'img' ? imageComposer : videoComposer,
          ),
          activeMode === 'img'
            ? h(ImageForm, { caps, served: served.image, state: img, setState: setImg })
            : h(VideoForm, { caps, served: served.video, state: vid, setState: setVid }),
        ),
    picker
      ? h(AssetPicker, {
          title: '从「作品」里再挑一段',
          works: ws.works.items.filter(
            (work) => (work.kind === 'video' || work.kind === 'film') && work.status === 'succeeded',
          ),
          onPick: (clip) => {
            setCut((current) =>
              current.clips.some((entry) => entry.id === clip.id)
                ? current
                : { ...current, clips: [...current.clips, { ...clip, in: null, out: null }] },
            )
            setPicker(null)
          },
          onClose: () => setPicker(null),
        })
      : null,
    viewing ? h(PreviewPortal, { work: viewing.work, files: viewing.files, index: viewing.index, onClose: () => setViewing(null) }) : null,
  ])
}

function imagePayload(state) {
  return {
    kind: 'image',
    model: state.model,
    prompt: state.prompt,
    ...(state.resolution ? { resolution: state.resolution } : {}),
    ...(state.ratio ? { ratio: state.ratio } : {}),
    width: state.width,
    height: state.height,
    format: state.format,
    count: state.count,
    watermark: state.watermark,
    ...(state.seed !== '' && state.seed !== null ? { seed: state.seed } : {}),
    refs: state.refs.map((ref) => ref.value),
    source: 'bench',
  }
}

function videoPayload(state) {
  return {
    kind: 'video',
    model: state.model,
    prompt: state.prompt,
    ...(state.resolution ? { resolution: state.resolution } : {}),
    ...(state.ratio ? { ratio: state.ratio } : {}),
    width: state.width,
    height: state.height,
    duration: state.duration,
    count: state.count,
    watermark: state.watermark,
    ...(state.seed !== '' && state.seed !== null ? { seed: state.seed } : {}),
    ...(state.firstFrame ? { firstFrame: state.firstFrame.value } : {}),
    ...(state.lastFrame ? { lastFrame: state.lastFrame.value } : {}),
    source: 'bench',
  }
}

function filmPayload(state) {
  return {
    clips: state.clips.map((clip) => ({ workId: clip.id, ...(clip.in ? { in: clip.in } : {}), ...(clip.out ? { out: clip.out } : {}) })),
    transition: state.transition,
    transitionSec: state.transitionSec,
    subtitle: {
      enabled: state.subtitle.enabled,
      fontSize: state.subtitle.fontSize,
      texts: state.clips.map((clip) => state.subtitle.texts[clip.id] ?? ''),
    },
    audio: state.audio,
    size: state.size,
  }
}

function appendText(prompt, text) {
  const current = String(prompt ?? '').trim()
  return current ? `${current}${/[，。；]$/.test(current) ? '' : '，'}${text}` : text
}

function removeText(prompt, text) {
  const current = String(prompt ?? '')
  const index = current.lastIndexOf(text)
  if (index === -1) return current
  return current
    .slice(0, index)
    .replace(/[，,\s]+$/, '')
    .trim()
}

// ---------------------------------------------------------------- forms

function ModelRow({ caps, model, kind, onChange, served }) {
  const options = modelsOf(caps, kind)
    .filter((entry) => !served || served.includes(entry.id) || entry.id === model)
    .map((entry) => ({ value: entry.id, label: entry.label ?? entry.id }))
  return h(
    'div',
    { class: 'prow head' },
    h('span', { class: 'pk' }, '模型'),
    h('div', { class: 'pv' }, h(Select, { label: kind === 'image' ? '图片模型' : '视频模型', value: model, options, onChange })),
  )
}

/**
 * 提示词 —— 表单最后一块，紧跟在生成按钮下方。
 *
 * 0.2.29：「提示词 + 参考图 + 生成」合成一个输入框（composer）。参考图从原来的
 * 独立分组搬进框内左上角，变成一个「＋ 添加参考图」的占位；主按钮挪到框内右下角，
 * 文字收成「生成」。这样三件事在一处：给什么料、写什么话、按下去。
 */

/**
 * 参考图槽位：空着是一个方形 ＋，有图就是缩略图。
 *
 * 0.2.32：从「虚线小胶囊 + 一行说明文字」收成方形槽位。说明文字不再挤在槽位里——
 * 它搬到输入框的占位文案（「选择参考图、输入文字…」），槽位只留一个 ＋，
 * 高度和一行字对齐，不再把输入框往下压一行。
 *
 * 0.2.40：取消 0.2.33 的「相片摞」（旋转、错位、负边距互相压住）。一摞歪着的照片
 * 在输入框里读起来像随手摊开的一堆素材，而不是「这次要生成的输入」。现在就是
 * 一排等大的方格，边对齐输入框顶边；点方格换图，角上的 × 移除。
 */
function RefChip({ label, caption, url, onClick, onClear, ariaLabel }) {
  const key = (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onClick?.()
    }
  }
  if (!url) {
    return h(
      'button',
      {
        class: 'k-ref k-ref-add',
        type: 'button',
        'aria-label': ariaLabel ?? label,
        title: label,
        onClick,
      },
      h(Icon, { name: 'plus', size: 14 }),
      // 图片模式只有一个槽位，写着「参考图」是废话；视频模式有两个（首帧/尾帧），
      // 光凭两个 ＋ 分不出哪个是开头，才给一行小字。
      caption ? h('span', { class: 'k-ref-cap' }, caption) : null,
    )
  }
  return h(
    'div',
    {
      class: 'k-ref filled',
      role: 'button',
      tabIndex: 0,
      style: { backgroundImage: `url("${url}")` },
      'aria-label': ariaLabel ?? label,
      title: '点击更换',
      onClick,
      onKeyDown: key,
    },
    onClear
      ? h(
          'button',
          {
            class: 'k-ref-x',
            type: 'button',
            'aria-label': `${label} 移除`,
            onClick: (event) => {
              event.stopPropagation()
              onClear()
            },
          },
          '×',
        )
      : null,
  )
}

/**
 * composer：左边一列参考图槽位，右边提示词，底下（换个写法 | 生成）。
 *
 * 按钮在框内右下角：它读起来是「这段话的执行键」，而不是表尾的一条通栏。空提示词
 * 时点它仍然走 gate —— 焦点进输入框、框内补一句「先写一句描述」。
 *
 * 占位文案里的「@」画成一枚键帽：纯文字的 @ 在占位里读过去像标点。textarea 的
 * placeholder 不能只给一个字符上样式，所以占位不交给浏览器，自己画一层（value 一有
 * 内容就撤掉）。
 *
 * 0.2.54：三条占位都不再写 `@主体`（那个写法当时并没有真的实现），这条分支留着兜底——
 * 以后哪个 hint 里带 @，仍然画成键帽而不是一个光秃秃的符号。
 */
function Composer({ refs, add, value, onChange, hint, chips, inputRef, need, note, busy, onGenerate }) {
  const hintNodes = []
  const at = hint.indexOf('@')
  if (at < 0) hintNodes.push(hint)
  else hintNodes.push(hint.slice(0, at), h('kbd', { key: 'at' }, '@'), hint.slice(at + 1))
  return h(
    'div',
    { class: `k-compose${need ? ' is-req' : ''}` },
    h(
      'div',
      { class: 'k-compose-main' },
      refs.length || add ? h('div', { class: 'k-compose-refs' }, refs, add) : null,
      h(
        'div',
        { class: 'k-compose-input' },
        h('textarea', {
          class: 'promptbox k-compose-box',
          ref: inputRef,
          value,
          'aria-invalid': need ? 'true' : undefined,
          'aria-label': '提示词',
          'aria-describedby': value ? undefined : 'k-compose-hint',
          onInput: (event) => onChange(event.target.value),
        }),
        value ? null : h('div', { class: 'k-compose-ph', id: 'k-compose-hint' }, hintNodes),
        // 提示挂在文字列下面，而不是框的左边缘：它说的是这里要写东西。
        note
          ? h('div', { class: 'k-compose-note is-err', role: 'alert' }, note)
          : need
            ? h('div', { class: 'k-compose-note' }, '先写一句描述')
            : null,
      ),
    ),
    h(
      'div',
      { class: 'k-compose-foot' },
      h(
        'div',
        { class: 'chipsrow' },
        h('span', { class: 'hint' }, '换个写法'),
        chips.map((chip) =>
          h(
            'button',
            {
              key: chip.label,
              class: 'chip',
              type: 'button',
              onClick: () => onChange(appendText(value, chip.text)),
            },
            chip.label,
          ),
        ),
      ),
      h(
        'button',
        { class: 'btn primary gen', type: 'button', disabled: busy, onClick: onGenerate },
        h(Icon, { name: 'spark', size: 13 }),
        busy ? '生成中…' : '生成',
      ),
    ),
  )
}

/**
 * 空提示词时的统一处理：焦点进输入框、框内补一句提示，而不是让主按钮灰着。
 */
function usePromptGate(state, setState, onSubmit) {
  const promptRef = useRef(null)
  const [need, setNeed] = useState(false)
  const type = (prompt) => {
    setNeed(false)
    setState((current) => ({ ...current, prompt }))
  }
  const fire = () => {
    // state 可能还没加载（能力表没到），这里不假设它存在。
    if (!String(state?.prompt ?? '').trim()) {
      setNeed(true)
      promptRef.current?.focus?.()
      return
    }
    setNeed(false)
    onSubmit()
  }
  return { promptRef, need, type, fire }
}

function ResolutionRow({ spec, state, onChange }) {
  return h(
    Row,
    { label: '分辨率', className: 'k-res-row' },
    h(
      'div',
      { class: `k-res-grid${spec.resolutions.length === 3 ? ' c3' : ''}`, role: 'group', 'aria-label': '分辨率' },
      spec.resolutions.map((entry) => {
        const pair = pixelsFor(spec, entry.id, state.ratio)
        return h(
          'button',
          {
            key: entry.id,
            type: 'button',
            class: 'k-res-opt',
            'aria-pressed': String(state.resolution === entry.id),
            onClick: () => onChange(entry.id),
          },
          h('span', { class: 'k-res-t' }, entry.id),
          pair ? h('span', { class: 'k-res-d' }, sizeText(pair[0], pair[1])) : null,
        )
      }),
    ),
  )
}

function RatioRow({ spec, state, onChange }) {
  return h(
    Row,
    { label: '画幅' },
    h(
      'div',
      { class: `k-ratio-grid${spec.kind === 'image' ? ' c4' : ' c6'}`, role: 'group', 'aria-label': '画幅' },
      spec.ratios.map((ratio) => {
        const [rw, rh] = ratio.split(':').map(Number)
        const maxW = 12
        const maxH = 9
        let gw = maxW
        let gh = (maxW * rh) / rw
        if (gh > maxH) {
          gh = maxH
          gw = (maxH * rw) / rh
        }
        return h(
          'button',
          {
            key: ratio,
            type: 'button',
            class: 'k-ratio-chip',
            'aria-pressed': String(state.ratio === ratio),
            onClick: () => onChange(ratio),
          },
          h('span', {
            class: 'k-ratio-g',
            style: { width: `${gw.toFixed(1)}px`, height: `${gh.toFixed(1)}px` },
          }),
          ratio,
        )
      }),
    ),
  )
}

function DurationRow({ spec, state, onChange }) {
  const range = durationRange(spec)
  if (!range) return null
  if (range.min === range.max) return h(Row, { label: '时长' }, h(Value, null, `${range.min} 秒`))
  const pct = ((state.duration - range.min) / (range.max - range.min)) * 100
  return h(
    Row,
    { label: '时长' },
    h(
      'div',
      { class: 'k-range-wrap' },
      h('span', { class: 'k-range-cap' }, `${range.min}s`),
      h('input', {
        class: 'k-range',
        type: 'range',
        min: range.min,
        max: range.max,
        step: range.step,
        value: state.duration,
        'aria-label': '时长（秒）',
        style: {
          background: `linear-gradient(to right, var(--brand) 0 ${pct}%, var(--surface-3) ${pct}% 100%)`,
        },
        onInput: (event) => onChange(Number(event.target.value)),
      }),
      h('span', { class: 'k-range-cap' }, `${range.max}s`),
      h('span', { class: 'k-range-val' }, `${state.duration} 秒`),
    ),
  )
}

function AdvancedRows({ spec, state, set, adv, setAdv }) {
  const summary = [
    `水印 ${state.watermark ? '开' : '关'}`,
    spec.seed ? (state.seed ? `种子 ${state.seed}` : '种子 自动') : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return [
    h(
      Row,
      { key: 'adv', label: '高级' },
      h(
        'button',
        {
          class: 'k-adv',
          type: 'button',
          'aria-expanded': String(adv),
          onClick: () => setAdv(!adv),
        },
        h(Icon, { name: 'arrow', size: 12, style: { transform: adv ? 'rotate(90deg)' : 'none' } }),
        adv ? '收起' : '展开',
      ),
      adv ? null : h('span', { class: 'k-adv-note' }, summary),
    ),
    adv && spec.watermark
      ? h(
          Row,
          { key: 'watermark', label: '水印' },
          h(Pills, {
            label: '水印',
            value: state.watermark,
            options: [
              { value: false, label: '关' },
              { value: true, label: '开' },
            ],
            onChange: (watermark) => set({ watermark }),
          }),
        )
      : null,
    adv && spec.seed
      ? h(
          Row,
          { key: 'seed', label: '种子' },
          h(TextInput, {
            numeric: true,
            value: state.seed,
            label: '种子',
            placeholder: '留空由服务端生成',
            onChange: (seed) => set({ seed }),
          }),
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              style: { height: '30px' },
              onClick: () => set({ seed: String(Math.floor(Math.random() * 900000) + 100000) }),
            },
            '随机',
          ),
        )
      : null,
  ].filter(Boolean)
}

function ParamPreview({ kind, state }) {
  const list = []
  if (kind === 'video') {
    if (state.resolution) list.push(['resolution', state.resolution])
    if (state.ratio) list.push(['ratio', state.ratio])
    list.push(['duration', `${state.duration}s`])
  } else {
    list.push(['size', sizeText(state.width, state.height)])
    if (state.ratio) list.push(['ratio', state.ratio])
    list.push(['format', state.format])
  }
  list.push(['n', state.count])
  return h(
    'div',
    { class: 'k-param-preview' },
    h('div', { class: 'k-param-preview-h' }, h('span', { class: 'd' }), '本次请求'),
    h(
      'div',
      { class: 'k-param-preview-code' },
      list.map(([key, value]) => h('span', { key, class: 'k-kv' }, key, ' ', h('b', null, String(value)))),
    ),
  )
}

function ImageForm({ caps, served, state, setState }) {
  const spec = caps[state.model]
  if (!spec) return null
  const [adv, setAdv] = useState(false)
  const set = (patch) => setState((current) => ({ ...current, ...patch }))
  const setResolution = (resolution) => {
    const pair = pixelsFor(spec, resolution, state.ratio)
    set({ resolution, ...(pair ? { width: pair[0], height: pair[1] } : {}) })
  }
  const setRatio = (ratio) => {
    const pair = pixelsFor(spec, state.resolution, ratio)
    set({ ratio, ...(pair ? { width: pair[0], height: pair[1] } : {}) })
  }
  return h(
    'div',
    { class: 'pform k-flat' },
    h(ModelRow, {
      caps,
      served,
      model: state.model,
      kind: 'image',
      onChange: (model) => setState((current) => resetForModel(model, current, caps)),
    }),
    spec.resolutions
      ? h(ResolutionRow, { spec, state, onChange: setResolution })
      : h(
          Row,
          { label: '尺寸' },
          h(SizeGrid, {
            label: '尺寸',
            sizes: spec.sizes,
            count: spec.sizes.length,
            value: state,
            onChange: (width, height) => set({ width, height }),
          }),
        ),
    spec.ratios ? h(RatioRow, { spec, state, onChange: setRatio }) : null,
    spec.formats.length > 1
      ? h(
          Row,
          { label: '格式' },
          h(Pills, {
            label: '格式',
            value: state.format,
            options: spec.formats.map((format) => ({ value: format, label: format })),
            onChange: (format) => set({ format }),
          }),
        )
      : h(Row, { label: '格式' }, h(Value, null, spec.formats[0])),
    h(
      Row,
      { label: '数量', className: 'k-group' },
      h(Pills, {
        label: '数量',
        dense: true,
        value: state.count,
        options: range(spec.count.min, spec.count.max).map((n) => ({ value: n, label: String(n) })),
        onChange: (count) => set({ count }),
      }),
      h(Value, null, '张'),
    ),
    ...AdvancedRows({ spec, state, set, adv, setAdv }),
    h(ParamPreview, { kind: 'image', state }),
  )
}

function VideoForm({ caps, served, state, setState }) {
  const spec = caps[state.model]
  if (!spec) return null
  const [adv, setAdv] = useState(false)
  const set = (patch) => setState((current) => ({ ...current, ...patch }))
  const setResolution = (resolution) => {
    const pair = pixelsFor(spec, resolution, state.ratio)
    set({ resolution, ...(pair ? { width: pair[0], height: pair[1] } : {}) })
  }
  const setRatio = (ratio) => {
    const pair = pixelsFor(spec, state.resolution, ratio)
    set({ ratio, ...(pair ? { width: pair[0], height: pair[1] } : {}) })
  }
  return h(
    'div',
    { class: 'pform k-flat' },
    h(ModelRow, {
      caps,
      served,
      model: state.model,
      kind: 'video',
      onChange: (model) => setState((current) => resetForModel(model, current, caps)),
    }),
    spec.resolutions
      ? h(ResolutionRow, { spec, state, onChange: setResolution })
      : h(
          Row,
          { label: '尺寸' },
          h(SizeGrid, {
            label: '尺寸',
            sizes: spec.sizes,
            count: spec.sizes.length,
            value: state,
            onChange: (width, height) => set({ width, height }),
          }),
        ),
    spec.ratios ? h(RatioRow, { spec, state, onChange: setRatio }) : null,
    h(DurationRow, { spec, state, onChange: (duration) => set({ duration }) }),
    h(
      Row,
      { label: '数量', className: 'k-group' },
      h(Pills, {
        label: '数量',
        dense: true,
        value: state.count,
        options: range(spec.count.min, spec.count.max).map((n) => ({ value: n, label: String(n) })),
        onChange: (count) => set({ count }),
      }),
      h(Value, null, '条'),
    ),
    ...AdvancedRows({ spec, state, set, adv, setAdv }),
    h(ParamPreview, { kind: 'video', state }),
  )
}

// ------------------------------------------------------------- result side

function phaseText(task) {
  if (task.kind === 'film') return task.phase === 'downloading' ? '收尾中' : '合成中'
  if (task.phase === 'queued') return '排队中'
  if (task.phase === 'downloading') return '下载中'
  return '生成中'
}

function ResultColumn({ title, state, work, error, onRetry, onCancel, kind, selected, onSelect, onOpen, workApi }) {
  const active = state && ['queued', 'running', 'downloading'].includes(state.phase)
  const failed = state && ['failed', 'cancelled', 'interrupted'].includes(state.phase)

  return h(
    'div',
    { class: 'k-result' },
    h(
      'div',
      { class: 'col-h' },
      h('span', { class: 't' }, title),
      h(
        'span',
        { class: 'h push' },
        work
          ? work.kind === 'film'
            ? `刚合成 · ${Math.max(1, Math.round(work.params?.duration ?? 0))} 秒`
            : `刚生成 · ${work.kind === 'video' ? '已就绪' : `${(work.files ?? []).filter((f) => f.role === 'main').length} 张`}`
          : '',
      ),
    ),
    // 结果体的高度是有限的：它只是「刚生成的那一次」，下方要给输入框留位置。
    // 内容比上限高时在框内滚动，而不是把整页顶长。
    h(
      'div',
      { class: 'k-result-body' },
      active
        ? h(
            'div',
            { class: 'k-progress' },
            h(
              'div',
              { class: 'ln' },
              h('span', null, `${phaseText(state)} ${Math.round((state.progress ?? 0) * 100)}%`),
              h('span', { class: 'push' }, secondsLeft(state.etaMs)),
              h('button', { class: 'btn', type: 'button', onClick: onCancel }, '取消'),
            ),
            h('div', { class: 'bar' }, h('span', { style: { width: `${Math.round((state.progress ?? 0) * 100)}%` } })),
          )
        : failed || error
          ? h(
              'div',
              { class: 'k-error' },
              h('div', { class: 'm' }, error ?? state?.error ?? '生成失败'),
              h(
                'div',
                { class: 'row' },
                h('button', { class: 'btn', type: 'button', onClick: onRetry }, '重试'),
              ),
            )
          : work
            ? h(ResultWork, { work, kind, selected, onSelect, onOpen, workApi })
            : h(
                'div',
                { class: 'result-empty' },
                h(Icon, { name: 'empty', size: 22 }),
                h('div', null, kind === 'cut' ? '合成后成片出现在这里' : '生成后出现在这里'),
              ),
    ),
  )
}

function ResultWork({ work, kind, selected, onSelect, onOpen, workApi }) {
  if (kind === 'img') {
    const files = (work.files ?? []).filter((file) => file.role === 'main')
    const current = files[Math.min(selected, files.length - 1)] ?? files[0]
    return frag([
      h(
        'div',
        { class: 'imgrid' },
        files.map((file, index) =>
          h(
            'button',
            {
              key: file.rel,
              class: 'imgpick',
              type: 'button',
              'aria-selected': String(index === Math.min(selected, files.length - 1)),
              title: '点开放大',
              onClick: () => {
                onSelect(index)
                onOpen?.({ work, files, index })
              },
            },
            h('img', { src: file.url, alt: '' }),
            h('span', { class: 'k-pick-zoom', 'aria-hidden': 'true' }, h(Icon, { name: 'expand', size: 13 })),
            h('span', { class: 'pin' }, `第 ${index + 1} 张`),
          ),
        ),
      ),
      h(
        'div',
        { class: 'outacts' },
        h(
          'button',
          {
            class: 'btn next',
            type: 'button',
            onClick: () =>
              workApi.seedBench({
                mode: 'vid',
                prompt: work.prompt,
                firstFrame: { value: work.id, url: work.poster?.url ?? work.files?.[0]?.url ?? '', name: work.prompt },
              }),
          },
          h(Icon, { name: 'motion', size: 13 }),
          '用这张做视频',
        ),
        h(
          'button',
          {
            class: 'btn',
            type: 'button',
            onClick: () => workApi.seedBench({ mode: 'img', prompt: work.prompt, params: { ...work.params } }),
          },
          '重新生成',
        ),
        current
          ? h('a', { class: 'btn icon', href: current.downloadUrl, download: true, 'aria-label': '下载' }, h(Icon, { name: 'down' }))
          : null,
      ),
    ])
  }

  const file = (work.files ?? []).find((entry) => entry.role === 'main')
  if (!file) return h('div', { class: 'result-empty' }, '文件已不在')
  const poster = work.poster?.url

  return frag([
    h(
      'div',
      { class: 'frame' },
      h(
        'div',
        { class: 'pic', style: { aspectRatio: `${work.params?.width || 16} / ${work.params?.height || 9}` } },
        h('video', { src: file.url, poster, controls: true, playsInline: true, preload: 'metadata' }),
        h(
          'button',
          {
            class: 'k-pic-open',
            type: 'button',
            'aria-label': '放大查看',
            title: '放大查看',
            onClick: () => onOpen?.({ work, files: [file], index: 0 }),
          },
          h(Icon, { name: 'expand', size: 13 }),
        ),
      ),
    ),
    h(
      'div',
      { class: 'outacts' },
      kind === 'cut'
        ? h(
            'button',
            { class: 'btn next', type: 'button', onClick: () => workApi.setTab('work') },
            h(Icon, { name: 'down', size: 13 }),
            '下载成片',
          )
        : h(
            'button',
            { class: 'btn next', type: 'button', onClick: () => workApi.addClip(work) },
            h(Icon, { name: 'plus', size: 13 }),
            '加入编排',
          ),
      h(
        'button',
        {
          class: 'btn',
          type: 'button',
          onClick: () => workApi.seedBench({ mode: kind === 'cut' ? 'cut' : 'vid', prompt: work.prompt, params: { ...work.params } }),
        },
        kind === 'cut' ? '重新合成' : '再生成一条',
      ),
      h('a', { class: 'btn icon', href: file.downloadUrl, download: true, 'aria-label': '下载' }, h(Icon, { name: 'down' })),
    ),
  ])
}

function range(min, max) {
  const out = []
  for (let value = min; value <= max; value += 1) out.push(value)
  return out
}
