/**
 * 作品 — every produced file plus images that came from the chat.
 *
 * 0.2.23: deletion moved off the cards and into a selection mode. Every card now
 * has one way to leave the library — select one or more, press 彻底删除, answer
 * the dialog — instead of the card menu's two near-identical entries, one of
 * which only marked the work as missing.
 */
import { h, frag, useState, useEffect, useRef } from './runtime.js'
import { Icon, Empty, Button, Modal, Pills, Spinner } from './ui.js'
import { WorkCard } from './cards.js'
import { PreviewPortal, confirmAction } from './overlay.js'
import { dayText, sizeText, bytesText } from './data.js'

const KINDS = [
  { value: '', label: '全部' },
  { value: 'video', label: '视频' },
  { value: 'image', label: '图片' },
]

const IMPORT_WINDOWS = [
  { value: 6, label: '6 小时' },
  { value: 24, label: '24 小时' },
  { value: 72, label: '3 天' },
]

/**
 * 从对话导入 — pick images out of DSH's attachment store.
 *
 * The chat's built-in image tool writes into that store and never touches
 * `works.json`, so those pictures are invisible here. This dialog lists them
 * (newest first, within a time window), previews them, and copies the chosen
 * ones into the output directory; the originals are left alone.
 */
function ImportDialog({ ws, onClose }) {
  const [hours, setHours] = useState(6)
  const [phase, setPhase] = useState('loading')
  const [items, setItems] = useState([])
  const [picked, setPicked] = useState([])
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let alive = true
    setPhase('loading')
    setNote('')
    ws.api
      .importCandidates({ hours })
      .then((body) => {
        if (!alive) return
        setItems(body.items ?? [])
        setPicked([])
        setPhase('ready')
      })
      .catch((failure) => {
        if (!alive) return
        setNote(String(failure?.message ?? failure))
        setPhase('error')
      })
    return () => {
      alive = false
    }
  }, [hours, ws.api])

  const fresh = items.filter((item) => !item.imported)
  const toggle = (sha) =>
    setPicked((current) => (current.includes(sha) ? current.filter((value) => value !== sha) : [...current, sha]))

  const pickAll = () => setPicked(picked.length === fresh.length ? [] : fresh.map((item) => item.sha))

  const runImport = async () => {
    if (!picked.length || busy) return
    setBusy(true)
    setNote('')
    try {
      const body = await ws.api.importShas(picked)
      const done = body?.imported?.length ?? 0
      const skipped = body?.skipped?.length ?? 0
      ws.works.reload()
      setPicked([])
      setPhase('done')
      setNote(`已导入 ${done} 张${skipped ? `，${skipped} 张已经在作品里` : ''}；作品里从最新一张开始。`)
    } catch (failure) {
      setNote(String(failure?.message ?? failure))
    } finally {
      setBusy(false)
    }
  }

  const head = h(
    'div',
    { class: 'k-imp-head' },
    h(Pills, { label: '时间范围', options: IMPORT_WINDOWS, value: hours, onChange: setHours, dense: true }),
    h(
      'div',
      { class: 'k-imp-note' },
      '这里列出 DSH 对话附件库里的图（含贴进对话的截图），默认只看最近 6 小时。导入只是复制一份进作品，原图不会被移动或删除。',
    ),
  )

  let body
  if (phase === 'loading') {
    body = h('div', { class: 'k-imp-empty' }, h(Spinner, { label: '正在扫描附件' }), '正在扫描对话里的图片…')
  } else if (phase === 'error') {
    body = h('div', { class: 'k-imp-empty' }, note)
  } else if (phase === 'done') {
    body = h('div', { class: 'k-imp-empty' }, note)
  } else if (items.length === 0) {
    body = h(Empty, { icon: 'empty', title: '这段时间没有对话生成的图', hint: '换一个时间范围再试' })
  } else {
    body = items.map((item) => {
      const on = picked.includes(item.sha)
      return h(
        'div',
        {
          key: item.sha,
          // A div, not a button: Chromium lays button children out as inline
          // content, so an aspect-ratio thumbnail inside one collapses to 0px.
          role: 'button',
          tabIndex: item.imported ? -1 : 0,
          'aria-pressed': String(on),
          'aria-disabled': item.imported ? 'true' : undefined,
          class: `k-imp${on ? ' on' : ''}${item.imported ? ' off' : ''}`,
          title: item.imported ? '这张已经在作品里' : on ? '点一下取消' : '点一下选中',
          onClick: () => !item.imported && toggle(item.sha),
          onKeyDown: (event) => {
            if (item.imported) return
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              toggle(item.sha)
            }
          },
        },
        h('img', { class: 'k-imp-img', src: item.url, alt: '', loading: 'lazy' }),
        h('span', { class: 'k-imp-tt' }, `${item.width ? sizeText(item.width, item.height) : item.mime.replace('image/', '')} · ${dayText(item.at)}`),
        item.imported
          ? h('span', { class: 'k-imp-tag' }, '已在作品里')
          : on
            ? h('span', { class: 'k-imp-tick' }, '✓')
            : null,
      )
    })
  }

  return h(
    Modal,
    {
      title: '从对话导入',
      onClose,
      footer: [
        phase === 'ready' && fresh.length
          ? h(Button, { key: 'all', onClick: pickAll }, picked.length === fresh.length ? '取消全选' : `全选 ${fresh.length} 张`)
          : null,
        phase === 'ready'
          ? h(
              Button,
              { key: 'go', variant: 'primary', disabled: !picked.length || busy, onClick: runImport },
              busy ? '导入中…' : `导入 ${picked.length} 张`,
            )
          : null,
        h(Button, { key: 'close', onClick: onClose }, phase === 'done' ? '完成' : '关闭'),
      ],
    },
    head,
    body,
  )
}

export function worksToBench(ws, work) {
  ws.seedBench({
    mode: 'img',
    prompt: work.prompt,
    params: { ...work.params },
    refs: [],
  })
}

export function WorksTab({ ws }) {
  const [playing, setPlaying] = useState(null)
  const [importing, setImporting] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState([])
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState(null)
  const [query, setQuery] = useState(ws.works.q ?? '')
  const sentinel = useRef(null)
  const timer = useRef(null)

  useEffect(() => {
    if (query === (ws.works.q ?? '')) return undefined
    if (timer.current) clearTimeout(timer.current)
    timer.current = setTimeout(() => ws.works.setQuery(query), 250)
    return () => {
      if (timer.current) clearTimeout(timer.current)
    }
  }, [query])

  useEffect(() => {
    const node = sentinel.current
    if (!node || !ws.works.cursor) return undefined
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting) && !ws.works.loading) ws.works.loadMore()
      },
      { root: node.closest('.views') ?? null, rootMargin: '160px' },
    )
    observer.observe(node)
    return () => observer.disconnect()
  }, [ws.works.cursor, ws.works.loading, ws.works.items.length])

  const items = ws.works.items

  // 列表被别处刷新（生成完成、换筛选）时，已经不在的条目不该还挂在选择里。
  useEffect(() => {
    if (!selecting) return
    setPicked((current) => {
      const alive = new Set(items.map((item) => item.id))
      const next = current.filter((id) => alive.has(id))
      return next.length === current.length ? current : next
    })
  }, [items, selecting])

  const endSelect = () => {
    setSelecting(false)
    setPicked([])
  }

  // Esc 退出选择。确认框的 Esc 在捕获阶段并且 stopPropagation，所以它开着的时候
  // 这里（冒泡阶段）收不到那次按键，不会被一起关掉。
  useEffect(() => {
    if (!selecting) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') endSelect()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selecting])

  const regen = (work) => {
    const model = work.model
    ws.seedBench({
      mode: work.kind === 'image' ? 'img' : 'vid',
      prompt: work.prompt,
      params: { ...work.params },
      refs: [],
      model,
    })
  }

  const makeVideo = (work) => {
    ws.seedBench({
      mode: 'vid',
      prompt: work.prompt,
      firstFrame: { value: work.id, url: work.poster?.url ?? work.files?.[0]?.url ?? '', name: work.prompt },
    })
  }

  const togglePick = (work) =>
    setPicked((current) => (current.includes(work.id) ? current.filter((id) => id !== work.id) : [...current, work.id]))

  const pickAll = () => setPicked(picked.length === items.length ? [] : items.map((work) => work.id))

  const remove = async () => {
    if (!picked.length || busy) return
    const count = picked.length
    const yes = await confirmAction({
      title: '彻底删除',
      message: `将删除选中的 ${count} 个作品，连同磁盘上的文件，不经过回收站，删除后无法恢复。`,
      confirmLabel: `彻底删除 ${count} 个`,
      danger: true,
    })
    if (!yes) return
    setBusy(true)
    try {
      const body = await ws.removeWorks(picked, 'both')
      const done = body?.removed?.length ?? count
      const freed = bytesText(body?.bytes)
      setFlash({ ok: true, text: `已彻底删除 ${done} 个作品${freed ? `，释放 ${freed}` : ''}` })
      endSelect()
    } catch (failure) {
      setFlash({ ok: false, text: `删除失败：${String(failure?.message ?? failure)}` })
    } finally {
      setBusy(false)
    }
  }

  const bar = selecting
    ? h(
        'div',
        { class: 'filterbar k-selbar' },
        h('span', { class: 'k-selc' }, picked.length ? `已选 ${picked.length} 个` : '点卡片多选，Esc 退出'),
        h(Button, { onClick: pickAll, disabled: !items.length || busy }, picked.length === items.length ? '取消全选' : `全选 ${items.length}`),
        h('span', { class: 'push' }),
        h(Button, { onClick: endSelect, disabled: busy }, '完成'),
        h(
          Button,
          { variant: 'danger', icon: 'trash', disabled: !picked.length || busy, onClick: remove },
          busy ? '删除中…' : `彻底删除${picked.length ? ` ${picked.length}` : ''}`,
        ),
      )
    : h(
        'div',
        { class: 'filterbar' },
        h(
          'label',
          { class: 'search' },
          h(Icon, { name: 'search' }),
          h('input', {
            value: query,
            placeholder: '搜提示词',
            'aria-label': '搜提示词',
            onChange: (event) => setQuery(event.target.value),
          }),
        ),
        h(
          'div',
          { class: 'seg', role: 'group', 'aria-label': '类型' },
          KINDS.map((kind) =>
            h(
              'button',
              {
                key: kind.value || 'all',
                type: 'button',
                'aria-pressed': String((ws.works.kind ?? '') === kind.value),
                onClick: () => ws.works.setKind(kind.value),
              },
              kind.label,
            ),
          ),
        ),
        h('span', { class: 'push' }),
        h(Button, { onClick: () => setImporting(true) }, '从对话导入'),
        h(
          Button,
          {
            icon: 'select',
            disabled: !items.length,
            onClick: () => {
              setFlash(null)
              setPicked([])
              setSelecting(true)
            },
          },
          '选择',
        ),
      )

  return frag([
    bar,
    ws.works.error ? h('div', { class: 'k-status err' }, ws.works.error) : null,
    flash ? h('div', { class: `k-status ${flash.ok ? 'ok' : 'err'}` }, flash.text) : null,
    items.length === 0 && !ws.works.loading
      ? h(Empty, {
          icon: 'empty',
          title: '还没有产出',
          hint: '在工作台生成后会出现在这里',
          action: h(Button, { class: 'btn', onClick: () => ws.setTab('bench') }, '去工作台'),
        })
      : h(
          'div',
          { class: 'grid' },
          items.map((work) =>
            h(WorkCard, {
              key: work.id,
              work,
              focus: ws.works.focusId === work.id,
              onPlay: setPlaying,
              onOpen: setPlaying,
              onAddClip: ws.addClip,
              onMakeVideo: makeVideo,
              onRegen: regen,
              onFavorite: (target) => ws.toggleFavorite(target),
              selectable: selecting,
              selected: picked.includes(work.id),
              onSelect: togglePick,
            }),
          ),
        ),
    ws.works.cursor
      ? h(
          'div',
          { class: 'row k-more', ref: sentinel },
          h(
            'button',
            {
              class: 'btn',
              type: 'button',
              disabled: ws.works.loading,
              onClick: () => ws.works.loadMore(),
            },
            ws.works.loading ? '加载中…' : '加载更多',
          ),
        )
      : null,
    playing ? h(PreviewPortal, { work: playing, onClose: () => setPlaying(null) }) : null,
    importing ? h(ImportDialog, { ws, onClose: () => setImporting(false) }) : null,
  ])
}
