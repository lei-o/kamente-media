/**
 * Shared presentational primitives for the React panel.
 *
 * Markup follows `docs/ui/v5.html` class-for-class so `panel/theme.css` (generated
 * from `web/styles.css`) styles it unchanged. No component here talks to the API.
 */
import { h, frag, useState, useEffect, useRef, layer } from './runtime.js'

const SYMBOLS = {
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 18l5-4 4 3 3-2 4 3"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M16 16l4 4"/>',
  play: '<path d="M8 5l11 7-11 7z" fill="currentColor" stroke="none"/>',
  down: '<path d="M12 4v11M7 12l5 5 5-5M5 20h14"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  star: '<path d="M12 4l2.4 5.2 5.6.7-4.1 3.9 1 5.6-4.9-2.7-4.9 2.7 1-5.6L4 9.9l5.6-.7z"/>',
  motion: '<path d="M4 12h10M10 8l4 4-4 4M16 6l4 6-4 6"/>',
  spark: '<path d="M12 3l1.8 4.9L19 9.7l-4.2 2.9L15.6 18 12 15.2 8.4 18l.8-5.4L5 9.7l5.2-1.8z"/>',
  // 工作台：台面 + 两条腿 + 一块下板 + 台面上放着的料箱。名字直译成图形，而不是
  // 用 ✨ 那种「灵感」的语义——它是一张能动手放东西的台子。料箱画得比台面窄一点、
  // 底边压在台面线上，16px 下剩下的还是一张桌子 + 一个箱子的剪影。
  bench:
    '<path d="M2.8 9h18.4"/><path d="M6.4 9v10.4M17.6 9v10.4"/><path d="M6.4 14.6h11.2"/><path d="M8.8 9V6h6.4v3"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  stack: '<rect x="3" y="9" width="13" height="10" rx="2"/><path d="M7 9V6.5A1.5 1.5 0 0 1 8.5 5H19a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-1.5"/>',
  // 齿轮：一圈齿 + 中间的轴孔。原来那一版是「小圆 + 六条散开的短线」，16px 下读起来
  // 更像亮度/太阳图标，而不是设置；齿要贴着轮缘长出来才像齿轮。
  gear:
    '<circle cx="12" cy="12" r="6.2"/><circle cx="12" cy="12" r="2.6"/><path d="M18.2 12h3.1M16.38 16.38l2.2 2.2M12 18.2v3.1M7.62 16.38l-2.2 2.2M5.8 12H2.7M7.62 7.62L5.42 5.42M12 5.8V2.7M16.38 7.62l2.2-2.2"/>',
  more: '<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  empty: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M9 10l3 2.2L15 10v5H9z"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  expand: '<path d="M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5"/>',
  arrow: '<path d="M9 5l7 7-7 7"/>',
  redo: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  select: '<rect x="3.5" y="3.5" width="17" height="17" rx="3.5"/><path d="M8 12.4l2.9 2.9L16.5 9"/>',
  trash: '<path d="M4 7h16M9.5 7V5.4A1.4 1.4 0 0 1 10.9 4h2.2a1.4 1.4 0 0 1 1.4 1.4V7"/><path d="M6.6 7l.7 12.1a2 2 0 0 0 2 1.9h5.4a2 2 0 0 0 2-1.9L17.4 7"/><path d="M10 11v6M14 11v6"/>',
  link: '<path d="M10.2 13.8a3.6 3.6 0 0 0 5.1 0l2.6-2.6a3.6 3.6 0 0 0-5.1-5.1L11.5 7.4"/><path d="M13.8 10.2a3.6 3.6 0 0 0-5.1 0l-2.6 2.6a3.6 3.6 0 0 0 5.1 5.1l1.3-1.3"/>',
  eye: '<path d="M2.4 12S6.2 5.8 12 5.8 21.6 12 21.6 12 17.8 18.2 12 18.2 2.4 12 2.4 12z"/><circle cx="12" cy="12" r="2.7"/>',
  'eye-off': '<path d="M2.4 12S6.2 5.8 12 5.8 21.6 12 21.6 12 17.8 18.2 12 18.2 2.4 12 2.4 12z"/><circle cx="12" cy="12" r="2.7"/><path d="M4.2 4.2l15.6 15.6"/>',
}

/** Sprite rendered once per panel (ids prefixed so they cannot clash with DSH). */
export function IconSprite() {
  return h(
    'svg',
    { width: 0, height: 0, style: { position: 'absolute' }, 'aria-hidden': 'true' },
    Object.entries(SYMBOLS).map(([name, body]) =>
      h('symbol', {
        key: name,
        id: `kc-i-${name}`,
        viewBox: '0 0 24 24',
        dangerouslySetInnerHTML: { __html: body },
      }),
    ),
  )
}

export function Icon({ name, size, style }) {
  return h(
    'svg',
    {
      class: 'i',
      style: size || style ? { ...(size ? { width: size, height: size } : {}), ...style } : undefined,
      'aria-hidden': 'true',
    },
    h('use', { href: `#kc-i-${name}` }),
  )
}

/** The panel root: theme attribute, sprite, and the design's token scope. */
export function Root({ theme = 'dark', className, style, children }) {
  return h(
    'div',
    { class: `kc-root${className ? ` ${className}` : ''}`, 'data-theme': theme, style },
    h(IconSprite),
    children,
  )
}

export function Button({ variant = 'plain', icon, children, className, ...rest }) {
  const classes = [
    'btn',
    variant === 'next' ? 'next' : '',
    variant === 'primary' ? 'primary' : '',
    variant === 'danger' ? 'danger' : '',
    variant === 'icon' ? 'icon' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')
  return h('button', { type: 'button', class: classes, ...rest }, icon ? h(Icon, { name: icon, size: 13 }) : null, children)
}

export function SectionHead({ children, style }) {
  return h('div', { class: 'pg-h', style }, children)
}

export function Row({ label, children, wide = false, off = false, block = false, className }) {
  const classes = ['prow', wide ? 'wide' : '', off ? 'is-off' : '', block ? 'block' : '', className ?? '']
    .filter(Boolean)
    .join(' ')
  return h('div', { class: classes }, wide ? null : h('span', { class: 'pk' }, label), h('div', { class: 'pv' }, children))
}

export function Pills({ label, options, value, onChange, disabled = false, dense = false }) {
  return h(
    'div',
    { class: `pills${dense ? ' dense' : ''}`, role: 'group', 'aria-label': label },
    options.map((option) =>
      h(
        'button',
        {
          key: String(option.value),
          type: 'button',
          'aria-pressed': String(option.value === value),
          disabled: disabled,
          onClick: () => {
            if (!disabled) onChange(option.value)
          },
        },
        option.label,
      ),
    ),
  )
}

/**
 * 单选卡片 —— 一组互斥选项，每个选项是一张带标题和说明的卡。
 *
 * 与 `Pills` 的差别在语义而不只是样式：两个以上的「对接协议」这类一次性选择，
 * 用户要读说明才能选对，用radio（role=radiogroup / aria-checked）表达互斥；
 * Pills 留给开/关这种一眼可定的切换。键盘上四个方向键即可在卡间移动，
 * Tab/Shift+Tab 出入整组。
 */
export function RadioCards({ label, options, value, onChange, disabled = false, name }) {
  const groupName = name ?? `radio-${String(label ?? 'group')}`
  return h(
    'div',
    { class: 'k-radio', role: 'radiogroup', 'aria-label': label },
    options.map((option) => {
      const on = option.value === value
      return h(
        'button',
        {
          key: String(option.value),
          type: 'button',
          role: 'radio',
          name: groupName,
          'aria-checked': String(on),
          class: `k-radio-opt${on ? ' on' : ''}`,
          disabled,
          onClick: () => {
            if (!disabled && !on) onChange(option.value)
          },
        },
        h('span', { class: 'k-radio-dot', 'aria-hidden': 'true' }),
        h(
          'span',
          { class: 'k-radio-tx' },
          h('span', { class: 'k-radio-t' }, option.label),
          option.desc ? h('span', { class: 'k-radio-d' }, option.desc) : null,
        ),
      )
    }),
  )
}

export function Value({ children }) {
  return h('span', { class: 'pval' }, children)
}

export function SizeGrid({ label, sizes, value, count, onChange }) {
  const columns = count === 6 ? 'c3' : 'c2'
  return h(
    'div',
    { class: `sizes ${columns}`, role: 'group', 'aria-label': label || '尺寸' },
    sizes.map(([width, height]) =>
      h(
        'button',
        {
          key: `${width}x${height}`,
          type: 'button',
          'aria-pressed': String(Number(value.width) === width && Number(value.height) === height),
          onClick: () => onChange(width, height),
        },
        `${width}×${height}`,
      ),
    ),
  )
}

export function Select({ label, value, options, onChange, wide = false, disabled = false, style }) {
  return h(
    'select',
    {
      class: 'sel',
      'aria-label': label,
      value,
      disabled,
      style: wide ? { width: '100%', ...style } : style,
      onChange: (event) => onChange(event.target.value),
    },
    options.map((option) => h('option', { key: option.value, value: option.value }, option.label)),
  )
}

export function TextInput({ value, onChange, placeholder, numeric = false, mono = false, label, style, disabled, title }) {
  return h('input', {
    class: `inp${numeric ? ' num' : ''}${mono ? ' mono' : ''}`,
    value: value ?? '',
    placeholder,
    title,
    spellcheck: 'false',
    'aria-label': label,
    disabled,
    style,
    onChange: (event) => onChange(event.target.value),
  })
}

export function Slot({ text, url, onClick, onClear, filled, ariaLabel, style }) {
  return h(
    'div',
    {
      class: `slot${url ? ' filled' : ''}`,
      role: 'button',
      tabIndex: 0,
      'aria-label': ariaLabel ?? text,
      style: url ? { backgroundImage: `url("${url}")`, ...style } : style,
      onClick,
      onKeyDown: (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onClick?.()
        }
      },
      title: url && onClear ? '再次点击可移除' : undefined,
    },
    url ? null : h(Icon, { name: 'plus', size: 14 }),
    url ? null : h('span', null, text),
    url && onClear
      ? h(
          'button',
          {
            type: 'button',
            class: 'slot-x',
            'aria-label': `${text} 清除`,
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

export function Empty({ icon = 'empty', title, hint, action }) {
  return h(
    'div',
    { class: 'empty' },
    h(Icon, { name: icon, size: 24 }),
    title ? h('div', { class: 'big' }, title) : null,
    hint ? h('div', null, hint) : null,
    action ?? null,
  )
}

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])'

/**
 * The sheet frame, without deciding where it hangs.
 *
 * `Modal` portals it to `<body>`; the confirm dialog in overlay.js puts the very
 * same frame in the host's frame-wide layer. The keyboard contract lives here so
 * both get it: focus goes in, Tab cycles inside, Esc closes, and closing hands
 * focus back to whatever opened it.
 */
export function Sheet({ title, children, footer, onClose, bodyClass, className }) {
  const ref = useRef(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const node = ref.current
    const previous = document.activeElement
    node?.focus?.({ preventScroll: true })
    const onKey = (event) => {
      if (event.key === 'Escape') {
        // Capture phase, like the preview: the host also listens for Esc, and a
        // sheet must close instead of letting the same keystroke reach the page.
        event.preventDefault()
        event.stopPropagation()
        closeRef.current?.()
        return
      }
      if (event.key !== 'Tab' || !node) return
      const items = [...node.querySelectorAll(FOCUSABLE)].filter((item) => item.tabIndex >= 0)
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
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
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      try {
        previous?.focus?.({ preventScroll: true })
      } catch {
        /* the trigger may be gone; nothing to restore */
      }
    }
  }, [])
  return h(
    'div',
    {
      class: 'k-sheet-bg',
      onClick: (event) => {
        if (event.target === event.currentTarget) closeRef.current?.()
      },
    },
    h(
      'div',
      {
        class: `k-sheet${className ? ` ${className}` : ''}`,
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': title,
        tabIndex: -1,
        ref,
      },
      h(
        'div',
        { class: 'k-sheet-h' },
        h('span', { class: 'k-sheet-t' }, title),
        h(Button, { variant: 'icon', 'aria-label': '关闭', onClick: () => closeRef.current?.(), icon: 'x' }),
      ),
      h('div', { class: `k-sheet-b${bodyClass ? ` ${bodyClass}` : ''}` }, children),
      footer ? h('div', { class: 'k-sheet-f' }, footer) : null,
    ),
  )
}

export function Modal({ title, children, onClose, footer }) {
  // Sheets get the same treatment as the preview: portalled to <body> so they
  // float above the host chrome instead of being clipped to the chat pane.
  return layer(h(Sheet, { title, onClose, footer }, children))
}

export function Spinner({ label }) {
  return h('span', { class: 'k-spin', role: 'status', 'aria-label': label ?? '处理中' })
}

export function StatusLine({ status }) {
  if (!status) return null
  return h('div', { class: `k-status ${status.ok ? 'ok' : 'err'}` }, status.ok ? h('span', { class: 'dotok' }) : null, status.message)
}
