// Shared, presentational primitives. Nothing in this file talks to the API.
import { h, frag, useState, useEffect, useRef, layer } from './runtime.js'
import { posterUrl, mainFiles, mainFile, isPlayable } from './data.js'

const SYMBOLS = {
  bench: '<path d="M3 9h18M6 9v11M18 9v11M6 15h12M9 9V5h6v4"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M4 18l5-4 4 3 3-2 4 3"/>',
  film: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4"/>',
  stack: '<rect x="3" y="9" width="13" height="10" rx="2"/><path d="M7 9V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-1"/>',
  star: '<path d="M12 3.8l2.5 5.2 5.7.8-4.1 4 1 5.6-5.1-2.7-5.1 2.7 1-5.6-4.1-4 5.7-.8z"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1.2l2-1.5-2-3.4-2.3 1a7 7 0 0 0-2.1-1.2L14 3h-4l-.5 2.7a7 7 0 0 0-2.1 1.2l-2.3-1-2 3.4 2 1.5a7.3 7.3 0 0 0 0 2.4l-2 1.5 2 3.4 2.3-1a7 7 0 0 0 2.1 1.2L10 21h4l.5-2.7a7 7 0 0 0 2.1-1.2l2.3 1 2-3.4-2-1.5c.1-.4.1-.8.1-1.2z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  play: '<path d="M8 5l11 7-11 7z" fill="currentColor" stroke="none"/>',
  down: '<path d="M12 4v11M7 12l5 5 5-5M5 20h14"/>',
  redo: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  trash: '<path d="M4 7h16M9 7V5h6v2M6.5 7l.8 12h9.4l.8-12M10 11v5M14 11v5"/>',
  eye: '<path d="M2.5 12S6.3 5.8 12 5.8 21.5 12 21.5 12 17.7 18.2 12 18.2 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.7"/>',
  'eye-off': '<path d="M2.5 12S6.3 5.8 12 5.8c1.5 0 2.8.3 4 .8M21.5 12s-3.8 6.2-9.5 6.2c-1.4 0-2.7-.3-3.9-.8M4 4l16 16"/>',
  arrow: '<path d="M9 5l7 7-7 7"/>',
  expand: '<path d="M9 4H4v5M15 4h5v5M15 20h5v-5M9 20H4v-5"/>',
  spark: '<path d="M12 3l1.8 4.9L19 9.7l-4.2 2.9L15.6 18 12 15.2 8.4 18l.8-5.4L5 9.7l5.2-1.8z"/>',
  bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5A6 6 0 1 0 7.5 11.5C8.3 12.3 8.8 13 9 14M9 18h6M10 21h4"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 7v5l3 2"/>',
}

export function IconSprite() {
  return h(
    'svg',
    { width: 0, height: 0, style: { position: 'absolute' }, 'aria-hidden': 'true' },
    Object.entries(SYMBOLS).map(([name, body]) => h('symbol', { key: name, id: `kc-i-${name}`, viewBox: '0 0 24 24', dangerouslySetInnerHTML: { __html: body } })),
  )
}

export function Icon({ name, size = 16, style }) {
  return h('svg', { className: 'i', width: size, height: size, style, 'aria-hidden': 'true' }, h('use', { href: `#kc-i-${name}` }))
}

const join = (...parts) => parts.filter(Boolean).join(' ')

export function Button({ variant = 'secondary', icon, children, className, ...rest }) {
  const cls = join('btn', variant !== 'secondary' ? variant : '', !children ? 'only-icon' : '', className)
  return h('button', { type: 'button', className: cls, ...rest }, icon ? h(Icon, { name: icon, size: 15 }) : null, children)
}

export function Pills({ label, options, value, onChange, disabled = false, compact = false }) {
  return h(
    'div',
    { className: `seg${compact ? ' compact' : ''}`, role: 'group', 'aria-label': label },
    options.map((option) =>
      h('button', {
        key: String(option.value),
        type: 'button',
        'aria-pressed': String(option.value === value),
        disabled,
        onClick: () => !disabled && onChange(option.value),
      }, option.label),
    ),
  )
}

export function Select({ label, value, options, onChange, disabled = false, ...rest }) {
  return h(
    'select',
    { className: 'sel', 'aria-label': label, value: value ?? '', disabled, onChange: (event) => onChange(event.target.value), ...rest },
    options.map((option) => h('option', { key: String(option.value), value: option.value }, option.label)),
  )
}

export function Input({ label, value, onChange, disabled = false, mono = false, ...rest }) {
  return h('input', {
    className: `inp${mono ? ' mono' : ''}`,
    value: value ?? '',
    'aria-label': label,
    disabled,
    spellCheck: 'false',
    onChange: (event) => onChange(event.target.value),
    ...rest,
  })
}

export function SearchInput({ value, onChange, placeholder, label }) {
  return h(
    'label',
    { className: 'search' },
    h(Icon, { name: 'search', size: 15 }),
    h('input', { value, placeholder, 'aria-label': label ?? placeholder, onChange: (event) => onChange(event.target.value) }),
  )
}

export function Switch({ checked, onChange, label, ariaLabel, title, disabled = false }) {
  return h(
    'button',
    {
      type: 'button',
      role: 'switch',
      'aria-checked': String(Boolean(checked)),
      'aria-label': ariaLabel ?? label,
      title: title ?? ariaLabel ?? label,
      disabled,
      className: `switch${checked ? ' on' : ''}`,
      onClick: () => !disabled && onChange(!checked),
    },
    h('span', { className: 'switch-track', 'aria-hidden': 'true' }, h('span', { className: 'switch-knob' })),
    h('span', { className: 'switch-text' }, label),
  )
}

export function Field({ label, children, hint, className }) {
  return h('div', { className: join('field', className) }, h('div', { className: 'field-label' }, label), h('div', { className: 'field-body' }, children, hint ? h('div', { className: 'field-hint' }, hint) : null))
}

export function Spinner({ label = '处理中' }) {
  return h('span', { className: 'spinner', role: 'status', 'aria-label': label })
}

export function Notice({ tone = 'info', children }) {
  return h('div', { className: `notice ${tone}`, role: tone === 'error' ? 'alert' : 'status' }, children)
}

export function EmptyState({ icon = 'image', title, hint, action }) {
  return h('div', { className: 'empty' }, h('span', { className: 'empty-icon' }, h(Icon, { name: icon, size: 26 })), h('div', { className: 'empty-title' }, title), hint ? h('div', { className: 'empty-hint' }, hint) : null, action)
}

const FOCUSABLE = 'a[href],button:not([disabled]),input:not([disabled]),select:not([disabled]),textarea:not([disabled]),video[controls],[tabindex]:not([tabindex="-1"])'

function useDialog(ref, onClose) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const node = ref.current
    const previous = document.activeElement
    node?.focus?.({ preventScroll: true })
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        closeRef.current?.()
        return
      }
      if (event.key !== 'Tab' || !node) return
      const items = [...node.querySelectorAll(FOCUSABLE)].filter((item) => item.tabIndex >= 0)
      if (!items.length) return event.preventDefault()
      const first = items[0]
      const last = items[items.length - 1]
      if (!items.includes(document.activeElement)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first).focus()
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      try { previous?.focus?.({ preventScroll: true }) } catch { /* the trigger is gone */ }
    }
  }, [])
}

export function Sheet({ title, children, footer, onClose, className }) {
  const ref = useRef(null)
  useDialog(ref, onClose)
  return h(
    'div',
    { className: 'sheet-bg', onMouseDown: (event) => event.target === event.currentTarget && onClose?.() },
    h(
      'div',
      { className: join('sheet', className), role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabIndex: -1, ref },
      h('div', { className: 'sheet-head' }, h('h2', null, title), h(Button, { variant: 'quiet only-icon', icon: 'x', 'aria-label': '关闭', onClick: onClose })),
      h('div', { className: 'sheet-body' }, children),
      footer ? h('div', { className: 'sheet-foot' }, footer) : null,
    ),
  )
}

export function Modal(props) {
  return layer(h(Sheet, props))
}

export function Lightbox({ work, files: given, index = 0, onClose }) {
  const ref = useRef(null)
  useDialog(ref, onClose)
  const list = given?.length ? given : mainFiles(work)
  const [at, setAt] = useState(Math.min(index, Math.max(0, list.length - 1)))
  const file = list[at]
  useEffect(() => setAt(Math.min(index, Math.max(0, list.length - 1))), [work, given, index])
  useEffect(() => {
    const onKey = (event) => {
      if (event.defaultPrevented || !list.length) return
      if (event.key === 'ArrowLeft') setAt((current) => (current - 1 + list.length) % list.length)
      if (event.key === 'ArrowRight') setAt((current) => (current + 1) % list.length)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [list.length])
  if (!file) return null
  const count = list.length > 1 ? `${at + 1} / ${list.length}` : ''
  const move = (delta) => setAt((current) => (current + delta + list.length) % list.length)
  return h(
    'div',
    { className: 'lb', onMouseDown: (event) => event.target === event.currentTarget && onClose?.() },
    h(
      'div',
      { className: 'lb-box', role: 'dialog', 'aria-modal': 'true', 'aria-label': work.prompt || '作品预览', tabIndex: -1, ref },
      h('button', { className: 'lb-close', type: 'button', 'aria-label': '关闭预览（Esc）', title: '关闭预览（Esc）', onClick: onClose }, h(Icon, { name: 'x', size: 18 })),
      h(
        'div',
        { className: 'lb-stage' },
        isPlayable(work)
          ? h('video', { className: 'lb-media', src: file.url, poster: posterUrl(work), controls: true, playsInline: true })
          : h('img', { className: 'lb-media', src: file.url, alt: work.prompt || '' }),
      ),
      h(
        'div',
        { className: 'lb-bar' },
        h('div', { className: 'lb-info' }, h('div', { className: 'lb-prompt', title: work.prompt }, work.prompt || '无提示词'), h('div', { className: 'lb-meta' }, [work.params?.width && work.params?.height ? `${work.params.width}×${work.params.height}` : '', count].filter(Boolean).join(' · '))),
        list.length > 1 ? h(Button, { icon: 'arrow', variant: 'quiet only-icon', 'aria-label': '上一张', style: { transform: 'rotate(180deg)' }, onClick: () => move(-1) }) : null,
        list.length > 1 ? h(Button, { icon: 'arrow', variant: 'quiet only-icon', 'aria-label': '下一张', onClick: () => move(1) }) : null,
        h('a', { className: 'btn', href: file.downloadUrl, download: true }, h(Icon, { name: 'down', size: 15 }), '下载'),
      ),
    ),
  )
}
