/**
 * 编排 — clips, per-clip trim, transition, per-clip subtitles, sound, export size.
 *
 * Subtitle text is typed per clip, one row per clip, numbered like the clips and
 * never folded: an empty row means that segment carries no subtitle (UI-SPEC §2,
 * DEV-SPEC M8). Trim works the same way — one row per clip, blank means "use the
 * whole clip", and each value is seconds inside that clip.
 */
import { h, frag } from './runtime.js'
import { Icon, Pills, Row, SectionHead, Value } from './ui.js'
import { Thumb } from './cards.js'
import { durationText, sizeText } from './data.js'

const EXPORT_SIZES = [
  { value: 'source', label: '跟原片' },
  { value: '1920x1080', label: '1920×1080' },
  { value: '1280x720', label: '1280×720' },
]

/** A clip's own length in seconds (0 when the store has no probe yet). */
function clipSeconds(clip) {
  return Number(clip.durationSec ?? clip.params?.duration ?? 0) || 0
}

/** `{ start, end }` with `null` meaning "not set". */
export function trimOf(clip) {
  const start = clip.in === null || clip.in === undefined || clip.in === '' ? null : Number(clip.in)
  const end = clip.out === null || clip.out === undefined || clip.out === '' ? null : Number(clip.out)
  return {
    start: Number.isFinite(start) ? start : null,
    end: Number.isFinite(end) ? end : null,
  }
}

/**
 * Why a trim is unusable, or an empty string. The same rule the service applies
 * (out must be after in, inside the clip), caught here so 合成 can be disabled
 * instead of failing after a long ffmpeg run.
 */
export function trimProblem(clip) {
  const { start, end } = trimOf(clip)
  const total = clipSeconds(clip)
  if (start !== null && start < 0) return '起点不能是负数'
  if (start !== null && end !== null && end <= start) return '终点必须大于起点'
  if (end !== null && total && end > total + 0.05) return `终点超过片段长度（${total.toFixed(1)} 秒）`
  if (start !== null && total && start >= total) return `起点超过片段长度（${total.toFixed(1)} 秒）`
  return ''
}

export function CutPanel({ state, setState, onSubmit, busy, onPickClip }) {
  const set = (patch) => setState((current) => ({ ...current, ...patch }))
  const clips = state.clips
  const fade = state.transition === 'fade'
  const subs = state.subtitle
  const problems = clips.map(trimProblem)
  const anyProblem = problems.some(Boolean)

  const setText = (id, text) =>
    setState((current) => ({
      ...current,
      subtitle: { ...current.subtitle, texts: { ...current.subtitle.texts, [id]: text } },
    }))

  const setTrim = (id, field, raw) =>
    setState((current) => ({
      ...current,
      clips: current.clips.map((clip) => {
        if (clip.id !== id) return clip
        const value = raw === '' ? null : Math.max(0, Number(raw))
        return { ...clip, [field]: Number.isFinite(value) ? value : null }
      }),
    }))

  const removeClip = (id) =>
    setState((current) => ({
      ...current,
      clips: current.clips.filter((clip) => clip.id !== id),
      subtitle: { ...current.subtitle, texts: Object.fromEntries(Object.entries(current.subtitle.texts).filter(([key]) => key !== id)) },
    }))

  return h(
    'div',
    { class: 'pform' },
    h(SectionHead, { style: { marginTop: 0 } }, '片段'),
    h(
      'div',
      { class: 'cliplist' },
      clips.length
        ? clips.map((clip, index) =>
            h(
              'div',
              { class: 'clip', key: clip.id },
              h('span', { class: 'num' }, String(index + 1).padStart(2, '0')),
              h(Thumb, { work: clip, className: 'pic' }),
              h(
                'div',
                { class: 'cn' },
                h('span', { class: 'tt', title: clip.prompt }, clip.prompt || '（无提示词）'),
                h(
                  'span',
                  { class: 'dd' },
                  [durationText(clip.durationSec ?? clip.params?.duration), sizeText(clip.params?.width, clip.params?.height)]
                    .filter(Boolean)
                    .join(' · '),
                ),
              ),
              h(
                'button',
                {
                  class: 'x',
                  type: 'button',
                  'aria-label': `移出第 ${index + 1} 段`,
                  onClick: () => removeClip(clip.id),
                },
                '×',
              ),
            ),
          )
        : h('div', { class: 'hint' }, '还没有片段'),
    ),
    h(
      'button',
      { class: 'addrow', type: 'button', onClick: onPickClip },
      h(Icon, { name: 'plus', size: 14 }),
      '从「作品」里再挑一段',
    ),
    h(SectionHead, null, '裁剪'),
    clips.length
      ? clips.map((clip, index) =>
          h(
            Row,
            { key: clip.id, label: String(index + 1).padStart(2, '0') },
            h(
              'div',
              { style: { display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' } },
              h('input', {
                class: 'inp',
                type: 'number',
                min: 0,
                step: 0.1,
                style: { width: '84px' },
                value: trimOf(clip).start ?? '',
                placeholder: '0.0',
                'aria-label': `第 ${index + 1} 段起点（秒）`,
                onChange: (event) => setTrim(clip.id, 'in', event.target.value),
              }),
              h('span', { class: 'mini' }, '→'),
              h('input', {
                class: 'inp',
                type: 'number',
                min: 0,
                step: 0.1,
                style: { width: '84px' },
                value: trimOf(clip).end ?? '',
                placeholder: clipSeconds(clip) ? clipSeconds(clip).toFixed(1) : '结尾',
                'aria-label': `第 ${index + 1} 段终点（秒）`,
                onChange: (event) => setTrim(clip.id, 'out', event.target.value),
              }),
              h('span', { class: 'mini' }, clipSeconds(clip) ? `共 ${clipSeconds(clip).toFixed(1)} 秒` : '长度未知'),
              problems[index] ? h('span', { class: 'mini', style: { color: 'var(--danger, #cf222e)' } }, problems[index]) : null,
            ),
          ),
        )
      : h(Row, { label: '—' }, h(Value, null, '先挑片段')),
    h(SectionHead, null, '接缝'),
    h(
      Row,
      { label: '过渡' },
      h(Pills, {
        label: '过渡',
        value: state.transition,
        options: [
          { value: 'cut', label: '直接切' },
          { value: 'fade', label: '淡入淡出' },
        ],
        onChange: (transition) => set({ transition }),
      }),
    ),
    h(
      Row,
      { label: '过渡时长', off: !fade },
      h(Pills, {
        label: '过渡时长',
        value: state.transitionSec,
        disabled: !fade,
        options: [
          { value: 0.3, label: '0.3 秒' },
          { value: 0.5, label: '0.5 秒' },
          { value: 1, label: '1 秒' },
        ],
        onChange: (transitionSec) => set({ transitionSec }),
      }),
    ),
    h(SectionHead, null, '字幕'),
    h(
      Row,
      { label: '字幕' },
      h(Pills, {
        label: '字幕',
        value: subs.enabled,
        options: [
          { value: false, label: '不加' },
          { value: true, label: '加' },
        ],
        onChange: (enabled) => setState((current) => ({ ...current, subtitle: { ...current.subtitle, enabled } })),
      }),
    ),
    h(
      Row,
      { label: '字号', off: !subs.enabled },
      h(Pills, {
        label: '字号',
        value: subs.fontSize,
        disabled: !subs.enabled,
        options: [
          { value: 'small', label: '小' },
          { value: 'medium', label: '中' },
          { value: 'large', label: '大' },
        ],
        onChange: (fontSize) => setState((current) => ({ ...current, subtitle: { ...current.subtitle, fontSize } })),
      }),
    ),
    clips.length
      ? clips.map((clip, index) =>
          h(
            Row,
            { key: clip.id, label: String(index + 1).padStart(2, '0'), off: !subs.enabled },
            h('input', {
              class: 'inp',
              value: subs.texts[clip.id] ?? '',
              placeholder: '这一段不写字幕',
              'aria-label': `第 ${index + 1} 段字幕`,
              disabled: !subs.enabled,
              onChange: (event) => setText(clip.id, event.target.value),
            }),
          ),
        )
      : h(Row, { label: '—' }, h(Value, null, '先挑片段')),
    h(SectionHead, null, '声音'),
    h(Row, { label: '配乐' }, h(Value, null, '无')),
    h(
      Row,
      { label: '原声' },
      h(Pills, {
        label: '原声',
        value: state.audio.keepOriginal,
        options: [
          { value: true, label: '保留' },
          { value: false, label: '静音' },
        ],
        onChange: (keepOriginal) => setState((current) => ({ ...current, audio: { ...current.audio, keepOriginal } })),
      }),
    ),
    h(SectionHead, null, '导出'),
    h(
      Row,
      { label: '尺寸' },
      h(
        'div',
        { class: 'sizes c3', role: 'group', 'aria-label': '导出尺寸' },
        EXPORT_SIZES.map((option) =>
          h(
            'button',
            {
              key: option.value,
              type: 'button',
              'aria-pressed': String(state.size === option.value),
              onClick: () => set({ size: option.value }),
            },
            option.label,
          ),
        ),
      ),
    ),
    anyProblem
      ? h(
          Row,
          { label: '检查' },
          h('span', { class: 'hint', style: { color: 'var(--danger, #cf222e)' } }, '裁剪时间有误，先改上面的起点/终点'),
        )
      : null,
    h(
      'button',
      {
        class: 'btn primary gen',
        type: 'button',
        // 一段也能按：单段走的是「剪一条视频」（裁掉头尾、配乐、字幕、换尺寸），
        // 不是拼接，所以没有「至少两段」这条门槛。
        disabled: busy || clips.length < 1 || anyProblem,
        onClick: onSubmit,
      },
      h(Icon, { name: 'stack' }),
      // 一段是「剪」，多段才是「合成」：同一个按钮，两种说法，免得用户以为非要两段。
      busy
        ? clips.length > 1
          ? '合成中…'
          : '处理中…'
        : clips.length > 1
          ? '合成成片'
          : '剪这条视频',
    ),
  )
}
