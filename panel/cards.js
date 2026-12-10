/**
 * Work card, thumbnail and player shared by 作品 / 收藏 / 编排.
 *
 * The thumbnail rule is strict: a video's `.mp4` is never put in an `<img>`.
 * Poster first, then an image work's first file, otherwise the gradient
 * placeholder with a play glyph (UI-SPEC §8, works card states).
 */
import { h, useState, useRef, useEffect } from './runtime.js'
import { Icon } from './ui.js'
import { badgeText, dayText, sizeText, durationText } from './data.js'

export function posterUrl(work) {
  if (!work) return ''
  if (work.poster?.url) return work.poster.url
  const file = (work.files ?? []).find((entry) => entry.role === 'poster' && String(entry.mime ?? '').startsWith('image/'))
  if (file?.url) return file.url
  if (work.kind === 'image') {
    const main = (work.files ?? []).find((entry) => entry.role === 'main') ?? (work.files ?? [])[0]
    return main?.url ?? ''
  }
  return ''
}

export function mainFile(work) {
  return (work.files ?? []).find((entry) => entry.role === 'main') ?? (work.files ?? [])[0] ?? null
}

export function isPlayable(work) {
  return work?.kind === 'video' || work?.kind === 'film'
}

/** Thumbnail block used by cards, clip rows and the picker. */
export function Thumb({ work, className = 'thumb', onOpen, children }) {
  const poster = posterUrl(work)
  const playable = isPlayable(work)
  // 0.2.27: a picture is never cropped to fill the frame. cover cut the sides off
  // every 1:1 / 3:4 image, which is what "图片显示不全" was; contain hands the
  // whole image back and the frame's own mat takes the difference.
  const body = [
    poster
      ? h('img', { class: 'k-thumb-fg', src: poster, alt: '', loading: 'lazy' })
      : playable
        ? h('span', { class: 'k-thumbplay', 'aria-hidden': 'true' }, h(Icon, { name: 'play', size: 18 }))
        : null,
    children,
  ]
  // A real button, not a div: the whole thumbnail is clickable and reachable
  // from the keyboard, and the tags underneath still read through it.
  return h(
    'div',
    { class: className },
    body,
    onOpen
      ? h(
          'button',
          { class: 'k-thumb-open', type: 'button', 'aria-label': '放大查看', title: '放大查看', onClick: () => onOpen(work) },
          h(Icon, { name: 'expand', size: 14 }),
        )
      : null,
  )
}

/**
 * The enlarged view: image at its own pixels, video with real controls.
 *
 * `files`/`index` let a four-image result be walked with ←/→ instead of opened
 * one at a time; a video always opens alone.
 */
export function Lightbox({ work, files, index = 0, onClose }) {
  const mains = (files?.length ? files : (work.files ?? []).filter((entry) => entry.role === 'main')).slice()
  const list = mains.length ? mains : [mainFile(work)].filter(Boolean)
  const [at, setAt] = useState(Math.min(index, Math.max(0, list.length - 1)))
  const video = useRef(null)
  const box = useRef(null)
  const file = list[at] ?? null

  useEffect(() => {
    const onKey = (event) => {
      if (event.key === 'Escape') {
        // The preview owns Escape while it is open. Capture phase + stop there:
        // the host's own Esc handling sits on document/window in the bubble
        // phase, so a bubble-phase listener of ours would still let Harness act
        // on the same keystroke.
        event.preventDefault()
        event.stopPropagation()
        onClose()
      }
      if (event.key === 'ArrowLeft' && list.length > 1) setAt((current) => (current - 1 + list.length) % list.length)
      if (event.key === 'ArrowRight' && list.length > 1) setAt((current) => (current + 1) % list.length)
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [onClose, list.length])

  // Autoplay after the click that opened it, and stop the sound on close.
  useEffect(() => {
    const node = video.current
    if (!node) return undefined
    node.play?.().catch(() => {})
    return () => node.pause?.()
  }, [file?.url])

  // A layer on top of the page is not a modal until the keyboard agrees: focus
  // goes in, Tab cycles inside, and closing puts focus back on the thumbnail.
  useEffect(() => {
    const node = box.current
    const previous = document.activeElement
    node?.focus?.({ preventScroll: true })
    const FOCUSABLE = 'a[href], button:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])'
    const onTab = (event) => {
      if (event.key !== 'Tab' || !node) return
      const items = [...node.querySelectorAll(FOCUSABLE)].filter((item) => item.tabIndex >= 0)
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      // Focus starts on the dialog itself (tabIndex -1), which is not in the
      // list: send it to the edge it came from instead of letting the browser
      // walk out of the dialog.
      if (!items.includes(active)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
        return
      }
      if (event.shiftKey && active === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && active === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onTab, true)
    return () => {
      document.removeEventListener('keydown', onTab, true)
      try {
        previous?.focus?.({ preventScroll: true })
      } catch {
        /* the trigger may be gone (regenerated list); nothing to restore */
      }
    }
  }, [])

  if (!file) return null

  const toggle = () => {
    const node = video.current
    if (!node) return
    if (node.paused) node.play?.().catch(() => {})
    else node.pause?.()
  }

  // The dialog itself is a plain fixed layer; where it is *hosted* is what makes
  // it a modal — panel/overlay.js renders it through the host's frame-wide
  // overlay slot, above every column and outside the panel's stacking context.
  return h(
    'div',
    {
      class: 'k-lb',
      onClick: (event) => {
        if (event.target === event.currentTarget) onClose()
      },
    },
    h(
      'div',
      { class: 'k-lb-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': work.prompt || '放大查看', tabIndex: -1, ref: box },
      h(
        'div',
        { class: 'k-lb-stage' },
        isPlayable(work)
          ? h('video', {
              ref: video,
              class: 'k-lb-media',
              src: file.url,
              poster: posterUrl(work),
              controls: true,
              playsInline: true,
              onClick: toggle,
            })
          : h('img', { class: 'k-lb-media', src: file.url, alt: work.prompt || '' }),
      ),
      h(
        'div',
        { class: 'k-lb-bar' },
        h(
          'div',
          { class: 'k-lb-meta' },
          h('div', { class: 't', title: work.prompt }, work.prompt || '（无提示词）'),
          h(
            'div',
            { class: 's' },
            [
              sizeLine(work),
              durationLine(work),
              list.length > 1 ? `${at + 1} / ${list.length}，←→ 切换` : '',
              isPlayable(work) ? '点画面播放 / 暂停' : '',
            ]
              .filter(Boolean)
              .join(' · '),
          ),
        ),
        h('span', { class: 'push' }),
        list.length > 1
          ? h(
              'button',
              {
                class: 'btn icon',
                type: 'button',
                'aria-label': '上一张',
                onClick: () => setAt((current) => (current - 1 + list.length) % list.length),
              },
              h(Icon, { name: 'arrow', size: 14, style: { transform: 'rotate(180deg)' } }),
            )
          : null,
        list.length > 1
          ? h(
              'button',
              {
                class: 'btn icon',
                type: 'button',
                'aria-label': '下一张',
                onClick: () => setAt((current) => (current + 1) % list.length),
              },
              h(Icon, { name: 'arrow', size: 14 }),
            )
          : null,
        h('a', { class: 'btn', href: file.downloadUrl, download: true }, h(Icon, { name: 'down', size: 13 }), '下载'),
      ),
      // One close affordance, inside the box: the bar used to carry a 关闭
      // button too, which read as a second, differently coloured way to do the
      // same thing.
      h(
        'button',
        {
          class: 'k-lb-x',
          type: 'button',
          'aria-label': '关闭预览',
          title: '关闭预览（Esc）',
          onClick: onClose,
        },
        h(Icon, { name: 'x', size: 16 }),
      ),
    ),
  )
}

const STATE_LABEL = {
  missing: '文件已不在',
  failed: '生成失败',
  interrupted: '已中断',
  cancelled: '已取消',
  partial: '部分失败',
}

export function WorkCard({
  work,
  focus = false,
  onPlay,
  onAddClip,
  onMakeVideo,
  onRegen,
  onFavorite,
  onOpen,
  selectable = false,
  selected = false,
  onSelect,
}) {
  const dead = work.status === 'missing' || work.status === 'failed' || work.status === 'interrupted' || work.status === 'cancelled'
  const file = mainFile(work)
  const label = STATE_LABEL[work.status]

  // 0.2.20: every action is an icon, so the row can share the meta line with the
  // timestamp — a text button ("用这张做视频") needed a second line and left the
  // bottom of every card looking half-empty. The label moved to title/aria-label.
  const iconAction = (name, label, onClick) =>
    h(
      'button',
      { class: 'next', type: 'button', title: label, 'aria-label': label, onClick },
      h(Icon, { name, size: 13 }),
    )

  // 0.2.23: 选择模式。整张卡就是复选框——缩略图上不再有放大按钮、底部操作行也不
  // 出现，免得点"下载"顺手把选择取消了。删除只走批量这一条路：卡片上的 ⋯
  // 菜单（移出作品库 / 删除文件）在 0.2.23 去掉了。
  if (selectable) {
    return h(
      'article',
      {
        class: `card k-pickable${selected ? ' on' : ''}${dead ? ' k-dead' : ''}`,
        role: 'checkbox',
        'aria-checked': String(selected),
        'aria-label': work.prompt || '选择这个作品',
        tabIndex: 0,
        onClick: () => onSelect?.(work),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect?.(work)
          }
        },
      },
      h(
        Thumb,
        { work, onOpen: null },
        h('span', { class: 'k-selm', 'aria-hidden': 'true' }, selected ? h(Icon, { name: 'check', size: 13 }) : null),
        label ? h('span', { class: 'tag k-tag-dead' }, label) : null,
        h('span', { class: 'pill' }, badgeText(work)),
      ),
      h(
        'div',
        { class: 'body' },
        // 0.2.27: 提示词不再上卡——网格里一排截断的句子既读不完也帮不上挑选，
        // 卡片只留时间与操作；提示词仍在放大查看和搜索（搜提示词）里。
        h('div', { class: 'm' }, h('span', { class: 'k-when' }, dayText(work.createdAt))),
      ),
    )
  }

  const primary = dead
    ? iconAction('redo', '重新生成', () => onRegen?.(work))
    : isPlayable(work)
      ? iconAction('play', '播放', () => onPlay?.(work))
      : iconAction('motion', '用这张做视频', () => onMakeVideo?.(work))

  const canClip = !dead && isPlayable(work)

  return h(
    'article',
    {
      class: `card${focus ? ' k-focus' : ''}${dead ? ' k-dead' : ''}`,
    },
    h(
      Thumb,
      { work, onOpen },
      label
        ? h('span', { class: 'tag k-tag-dead' }, label)
        : work.source === 'chat'
          ? h('span', { class: 'tag chat' }, work.kind === 'image' ? '图片' : '来自对话')
          : work.kind === 'film'
            ? h('span', { class: 'tag' }, '成片')
            : null,
      h('span', { class: 'pill' }, badgeText(work)),
    ),
    h(
      'div',
      { class: 'body' },
      h(
        'div',
        { class: 'm' },
        h(
          'span',
          { class: 'k-when' },
          [dayText(work.createdAt), work.kind === 'film' && work.clips?.length ? `${work.clips.length} 段` : '']
            .filter(Boolean)
            .join(' · '),
        ),
        h(
          'div',
          { class: 'acts' },
          canClip && !dead ? iconAction('plus', '加入编排', () => onAddClip?.(work)) : primary,
          file
            ? h(
                'a',
                {
                  class: 'k-act',
                  href: file.downloadUrl,
                  download: true,
                  'aria-label': '下载',
                  title: '下载',
                  onClick: (event) => event.stopPropagation(),
                },
                h(Icon, { name: 'down', size: 13 }),
              )
            : null,
          h(
            'button',
            {
              type: 'button',
              'aria-label': work.favorite ? '取消收藏' : '收藏',
              'aria-pressed': String(!!work.favorite),
              title: work.favorite ? '取消收藏' : '收藏',
              class: work.favorite ? 'k-fav' : undefined,
              onClick: () => onFavorite?.(work),
            },
            h(Icon, { name: 'star', size: 13 }),
          ),
        ),
      ),
    ),
  )
}

export function sizeLine(work) {
  return sizeText(work?.params?.width ?? 0, work?.params?.height ?? 0)
}

export function durationLine(work) {
  return durationText(work?.durationSec ?? work?.params?.duration)
}
