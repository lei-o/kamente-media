/**
 * 灵感 — the built-in prompt fragments (lib/ideas.json).
 * Chips filter by category, search matches title and body, 用这句 appends the
 * body to the workbench prompt and offers one-step undo.
 */
import { h, frag, useState, useEffect, useRef } from './runtime.js'
import { Icon, Empty } from './ui.js'

const CATEGORIES = [
  { value: '', label: '全部' },
  { value: 'camera', label: '镜头怎么走' },
  { value: 'shot', label: '拍多远' },
  { value: 'tempo', label: '快慢' },
  { value: 'style', label: '风格' },
]

const CATEGORY_NAME = { camera: '镜头怎么走', shot: '拍多远', tempo: '快慢', style: '风格' }

export function IdeasTab({ ws }) {
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const [undo, setUndo] = useState(null)
  const timer = useRef(null)

  useEffect(() => () => timer.current && clearTimeout(timer.current), [])

  const ideas = ws.ideas ?? []
  const counts = ideas.reduce((acc, idea) => {
    acc[idea.category] = (acc[idea.category] ?? 0) + 1
    return acc
  }, {})

  const needle = query.trim().toLowerCase()
  const visible = ideas.filter((idea) => {
    if (category && idea.category !== category) return false
    if (!needle) return true
    return `${idea.title} ${idea.body}`.toLowerCase().includes(needle)
  })

  const use = (idea) => {
    const mode = idea.bestFor === 'image' ? 'img' : 'vid'
    ws.seedBench({ mode, appendText: idea.body })
    setUndo({ title: idea.title, body: idea.body })
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => setUndo(null), 6000)
  }

  const undoLast = () => {
    if (!undo) return
    ws.seedBench({ mode: undefined, removeText: undo.body })
    setUndo(null)
    if (timer.current) clearTimeout(timer.current)
  }

  return frag([
    h(
      'div',
      { class: 'filterbar' },
      CATEGORIES.map((entry) => {
        const count = entry.value ? counts[entry.value] ?? 0 : ideas.length
        return h(
          'button',
          {
            key: entry.value || 'all',
            class: 'chip',
            type: 'button',
            'aria-pressed': String(category === entry.value),
            onClick: () => setCategory(entry.value),
          },
          `${entry.label} ${count}`,
        )
      }),
      h('span', { class: 'push' }),
      h(
        'label',
        { class: 'search' },
        h(Icon, { name: 'search' }),
        h('input', {
          value: query,
          placeholder: '搜关键词',
          'aria-label': '搜关键词',
          onChange: (event) => setQuery(event.target.value),
        }),
      ),
    ),
    undo
      ? h(
          'div',
          { class: 'k-undo', role: 'status' },
          h('span', null, `已把「${undo.title}」加进提示词`),
          h(
            'button',
            { class: 'btn', type: 'button', onClick: undoLast },
            '撤销',
          ),
        )
      : null,
    visible.length
      ? h(
          'div',
          { class: 'inp-grid' },
          visible.map((idea) =>
            h(
              'article',
              { class: 'idea', key: idea.id },
              h('div', { class: 'k' }, idea.title),
              h('div', { class: 'v' }, idea.body),
              h(
                'div',
                { class: 'f' },
                `${CATEGORY_NAME[idea.category] ?? idea.category} · ${idea.duration ? `${idea.duration} 秒` : '通用'}`,
                h('button', { type: 'button', onClick: () => use(idea) }, '用这句'),
              ),
            ),
          ),
        )
      : h(Empty, { icon: 'star', title: '没有匹配的灵感', hint: '换个关键词或分类' }),
  ])
}
