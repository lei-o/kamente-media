// Library: works, favorites, ideas and dialogs shared by the library and the cut studio.
import { h, frag, useState, useEffect, useRef } from './runtime.js'
import { Icon, Button, Pills, SearchInput, Modal, EmptyState, Notice, Spinner, Input } from './ui.js'
import { PreviewPortal, confirmAction } from './overlay.js'
import { RegenerateDialog, regeneratePayload } from './regenerate.js'
import { badgeText, bytesText, dayText, mainFile, posterUrl, isPlayable, sizeText, durationText } from './data.js'

const KINDS = [
  { value: '', label: '全部' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
]
const STATE_LABEL = { missing: '文件已不在', failed: '生成失败', interrupted: '已中断', cancelled: '已取消', partial: '部分失败' }

export function Thumb({ work, className = '' }) {
  const poster = posterUrl(work)
  return h(
    'div',
    { className: `thumb ${className}`.trim() },
    poster ? h('img', { src: poster, alt: '', loading: 'lazy' }) : h(Icon, { name: isPlayable(work) ? 'film' : 'image', size: 24 }),
    isPlayable(work) ? h('span', { className: 'thumb-play', 'aria-hidden': 'true' }, h(Icon, { name: 'play', size: 15 })) : null,
  )
}

export function WorkCard({ work, focus = false, onPlay, onAddClip, onMakeVideo, onRegen, onFavorite, onOpen, selectable = false, selected = false, onSelect }) {
  const dead = ['missing', 'failed', 'interrupted', 'cancelled', 'partial'].includes(work.status)
  const file = mainFile(work)
  const label = STATE_LABEL[work.status]
  const Playable = isPlayable(work)

  if (selectable) {
    return h(
      'article',
      {
        className: `work-card pickable${selected ? ' selected' : ''}${dead ? ' dead' : ''}`,
        role: 'checkbox', 'aria-checked': String(selected), 'aria-label': work.prompt || '选择这个作品', tabIndex: 0,
        onClick: () => onSelect?.(work),
        onKeyDown: (event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault()
            onSelect?.(work)
          }
        },
      },
      h('div', { className: 'work-media' }, h(Thumb, { work }),
        h('span', { className: 'pick-mark', 'aria-hidden': 'true' }, selected ? h(Icon, { name: 'check', size: 16 }) : null),
        h('span', { className: 'work-badge' }, badgeText(work))),
    )
  }

  return h(
    'article',
    { className: `work-card${focus ? ' focus' : ''}${dead ? ' dead' : ''}` },
    h(
      'div',
      { className: 'work-media' },
      h('button', { type: 'button', className: 'work-open', 'aria-label': work.prompt ? `查看：${work.prompt}` : '查看作品', title: '打开预览', onClick: () => onOpen?.(work) },
        h(Thumb, { work })),
      label ? h('span', { className: 'work-tag error' }, label) : work.kind === 'film' ? h('span', { className: 'work-tag' }, '成片') : work.source === 'chat' ? h('span', { className: 'work-tag' }, '来自对话') : null,
      h('span', { className: 'work-badge' }, badgeText(work)),
    ),
    h(
      'div',
      { className: 'work-foot' },
      h('div', { className: 'work-row' },
        !dead && Playable && onAddClip ? h(Button, { className: 'work-act', icon: 'plus', 'aria-label': '加入编排', title: '加入编排', onClick: () => onAddClip(work) }) : null,
        !dead && work.kind === 'image' && onMakeVideo ? h(Button, { className: 'work-act', icon: 'film', 'aria-label': '做视频', title: '用这张图生成视频', onClick: () => onMakeVideo(work) }) : null,
        h('span', { className: 'push' }),
        work.kind !== 'film' && onRegen ? h(Button, {
          variant: dead ? 'secondary' : 'quiet', className: `work-regen${dead ? ' work-act' : ''}`, icon: 'redo',
          'aria-label': `重新生成：${work.prompt || '这个作品'}`, title: '重新生成', onClick: () => onRegen(work),
        }) : null,
        file && !dead ? h('a', { className: 'btn quiet only-icon', href: file.downloadUrl, download: true, 'aria-label': '下载', title: '下载' }, h(Icon, { name: 'down', size: 15 })) : null,
        h(Button, { variant: 'quiet only-icon', icon: 'star', className: work.favorite ? 'active' : '', 'aria-label': work.favorite ? '取消收藏' : '收藏', title: work.favorite ? '取消收藏' : '收藏', 'aria-pressed': String(!!work.favorite), onClick: () => onFavorite?.(work) }),
      ),
    ),
  )
}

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
    ws.api.importCandidates({ hours }).then((body) => {
      if (!alive) return
      setItems(body.items ?? [])
      setPicked([])
      setPhase('ready')
    }).catch((failure) => {
      if (!alive) return
      setNote(String(failure?.message ?? failure))
      setPhase('error')
    })
    return () => { alive = false }
  }, [hours, ws.api])

  const fresh = items.filter((item) => !item.imported)
  const toggle = (sha) => setPicked((current) => current.includes(sha) ? current.filter((value) => value !== sha) : [...current, sha])
  const runImport = async () => {
    if (!picked.length || busy) return
    setBusy(true)
    try {
      const body = await ws.api.importShas(picked)
      const done = body?.imported?.length ?? 0
      const skipped = body?.skipped?.length ?? 0
      await ws.works.reload()
      setPicked([])
      setPhase('done')
      setNote(`已导入 ${done} 张${skipped ? `，${skipped} 张已经在作品里` : ''}。`)
    } catch (failure) {
      setNote(String(failure?.message ?? failure))
      setPhase('error')
    } finally {
      setBusy(false)
    }
  }

  let content
  if (phase === 'loading') content = h('div', { className: 'modal-state' }, h(Spinner, { label: '扫描对话图片' }), '正在查看最近的对话图片…')
  else if (phase === 'error' || phase === 'done') content = h('div', { className: 'modal-state' }, phase === 'done' ? h(Icon, { name: 'check', size: 22 }) : null, note)
  else if (!items.length) content = h(EmptyState, { icon: 'image', title: '这段时间没有对话图片', hint: '换一个时间范围再试' })
  else {
    content = h('div', { className: 'import-grid' }, items.map((item) => {
      const on = picked.includes(item.sha)
      return h('button', {
        key: item.sha, type: 'button', className: `import-item${on ? ' selected' : ''}`, 'aria-pressed': String(on), disabled: item.imported,
        title: item.imported ? '这张已经在作品里' : on ? '点一下取消' : '点一下选中', onClick: () => toggle(item.sha),
      }, h('img', { src: item.url, alt: '', loading: 'lazy' }), h('span', { className: 'import-meta' }, item.imported ? '已导入' : on ? '已选中' : item.width ? sizeText(item.width, item.height) : dayText(item.at)))
    }))
  }

  return h(Modal, {
    title: '从对话导入', onClose, className: 'sheet-import',
    footer: [
      phase === 'ready' && fresh.length ? h(Button, { key: 'all', onClick: () => setPicked(picked.length === fresh.length ? [] : fresh.map((item) => item.sha)) }, picked.length === fresh.length ? '取消全选' : `全选 ${fresh.length} 张`) : null,
      phase === 'ready' ? h(Button, { key: 'go', variant: 'primary', disabled: !picked.length || busy, onClick: runImport }, busy ? '导入中…' : `导入 ${picked.length} 张`) : null,
      phase === 'error' ? h(Button, { key: 'retry', variant: 'primary', disabled: busy, onClick: runImport }, busy ? '导入中…' : '重试导入') : null,
      h(Button, { key: 'close', onClick: onClose }, phase === 'done' ? '完成' : '关闭'),
    ],
  },
    h('p', { className: 'sheet-lead' }, '把 DeepSeek Harness 对话附件里的图片复制一份进作品库，原图不会移动或删除。'),
    h('div', { className: 'import-tools' }, h(Pills, { label: '时间范围', value: hours, compact: true, disabled: phase === 'loading' || busy, options: [{ value: 6, label: '近 6 小时' }, { value: 24, label: '近 24 小时' }, { value: 72, label: '近 3 天' }], onChange: setHours })),
    content,
  )
}

function EmptyLibrary({ filtered, ws, onClear }) {
  if (filtered) {
    return h(EmptyState, { icon: 'search', title: '没有匹配的作品', hint: '换一个关键词，或清除筛选。', action: h(Button, { onClick: onClear }, '清除筛选') })
  }
  return h(EmptyState, { icon: 'image', title: '作品库还是空的', hint: '写一句描述，在工作台生成第一张图片或第一段视频。', action: h(Button, { variant: 'primary', icon: 'spark', onClick: () => ws.setTab('bench') }, '去工作台') })
}

export function WorksTab({ ws }) {
  const [playing, setPlaying] = useState(null)
  const [importing, setImporting] = useState(false)
  const [selecting, setSelecting] = useState(false)
  const [picked, setPicked] = useState([])
  const [busy, setBusy] = useState(false)
  const [flash, setFlash] = useState(null)
  const [regen, setRegen] = useState(null)
  const [query, setQuery] = useState(ws.works.filter.q ?? '')
  const timer = useRef(null)
  const items = ws.works.items
  const filtered = Boolean(ws.works.filter.kind || ws.works.filter.q)

  useEffect(() => {
    if (query === (ws.works.filter.q ?? '')) return undefined
    timer.current = setTimeout(() => ws.works.setFilter({ q: query }), 250)
    return () => clearTimeout(timer.current)
  }, [query])

  useEffect(() => {
    if (!selecting) return undefined
    const onKey = (event) => {
      if (event.key === 'Escape') { setSelecting(false); setPicked([]) }
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [selecting])

  useEffect(() => {
    if (selecting) setPicked((current) => current.filter((id) => items.some((item) => item.id === id)))
  }, [items, selecting])

  const endSelect = () => { setSelecting(false); setPicked([]) }
  const makeVideo = (work) => ws.seedBench({ mode: 'vid', prompt: work.prompt, firstFrame: { value: work.id, url: posterUrl(work), name: work.prompt } })
  const favorite = (work) => ws.toggleFavorite(work).then(() => setFlash(null)).catch((error) => setFlash({ ok: false, text: `收藏失败：${error.message ?? error}` }))

  const remove = async () => {
    if (!picked.length || busy) return
    const yes = await confirmAction({ title: '彻底删除', message: `将删除选中的 ${picked.length} 个作品，连同磁盘上的文件，不经过回收站，删除后无法恢复。`, confirmLabel: `彻底删除 ${picked.length} 个`, danger: true })
    if (!yes) return
    setBusy(true)
    try {
      const body = await ws.removeWorks(picked, 'both')
      const freed = bytesText(body?.bytes)
      setFlash({ ok: true, text: `已删除 ${body?.removed?.length ?? picked.length} 个作品${freed ? `，释放 ${freed}` : ''}。` })
      endSelect()
    } catch (error) {
      setFlash({ ok: false, text: `删除失败：${error.message ?? error}` })
    } finally {
      setBusy(false)
    }
  }

  const toolbar = selecting
    ? h('div', { className: 'toolbar selection-bar' },
        h('span', { className: 'selection-count' }, picked.length ? `已选 ${picked.length} 个` : '点卡片选择，Esc 退出'),
        h(Button, { onClick: () => setPicked(picked.length === items.length ? [] : items.map((item) => item.id)), disabled: !items.length || busy }, picked.length === items.length ? '取消全选' : `全选 ${items.length}`),
        h('span', { className: 'push' }),
        h(Button, { onClick: endSelect, disabled: busy }, '完成'),
        h(Button, { variant: 'danger', icon: 'trash', disabled: !picked.length || busy, onClick: remove }, busy ? '删除中…' : `彻底删除${picked.length ? ` ${picked.length}` : ''}`))
    : h('div', { className: 'toolbar' },
        h(SearchInput, { value: query, onChange: setQuery, placeholder: '搜索提示词或模型' }),
        h(Pills, { label: '作品类型', value: ws.works.filter.kind, compact: true, options: KINDS, onChange: (kind) => ws.works.setFilter({ kind }) }),
        h('span', { className: 'push' }),
        h(Button, { icon: 'folder', onClick: () => setImporting(true) }, '从对话导入'),
        h(Button, { icon: 'check', disabled: !items.length, onClick: () => { setFlash(null); setPicked([]); setSelecting(true) } }, '选择'))

  return h('div', { className: 'page library-page' },
    h('header', { className: 'page-head' }, h('div', null, h('h1', null, '作品'), h('p', null, '所有生成结果都在本地。点击画面预览，或把作品继续用于视频和编排。'))),
    toolbar,
    ws.works.error ? h(Notice, { tone: 'error' }, ws.works.error) : null,
    flash ? h(Notice, { tone: flash.ok ? 'success' : 'error' }, flash.text) : null,
    !items.length && !ws.works.loading ? h(EmptyLibrary, { filtered, ws, onClear: () => { setQuery(''); ws.works.clearFilter() } }) : null,
    items.length ? h('div', { className: 'work-grid' }, items.map((work) => h(WorkCard, {
      key: work.id, work, focus: false,
      onPlay: setPlaying, onOpen: setPlaying, onAddClip: ws.addClip, onMakeVideo: makeVideo, onRegen: (work) => { setFlash(null); setRegen(work) }, onFavorite: favorite,
      selectable: selecting, selected: picked.includes(work.id), onSelect: (target) => setPicked((current) => current.includes(target.id) ? current.filter((id) => id !== target.id) : [...current, target.id]),
    }))) : null,
    ws.works.loading && items.length ? h('div', { className: 'list-foot' }, h(Spinner, { label: '读取作品' }), '正在加载…') : null,
    ws.works.cursor && !ws.works.loading ? h('div', { className: 'list-foot' }, h(Button, { onClick: ws.works.loadMore }, '加载更多')) : null,
    playing ? h(PreviewPortal, { work: playing, onClose: () => setPlaying(null) }) : null,
    importing ? h(ImportDialog, { ws, onClose: () => setImporting(false) }) : null,
    regen ? h(RegenerateDialog, {
      key: regen.id, work: regen, caps: ws.caps?.models ?? {}, onClose: () => setRegen(null),
      onSubmit: async (work, prompt) => {
        await ws.generate(regeneratePayload(work, prompt))
        setFlash({ ok: true, text: '已提交重新生成任务，完成后会出现在作品里。' })
      },
    }) : null,
  )
}

const CATEGORY_LABEL = { camera: '镜头', shot: '景别', tempo: '节奏', style: '风格' }
const IDEA_CATEGORIES = [{ value: '', label: '全部' }, { value: 'camera', label: '镜头' }, { value: 'shot', label: '景别' }, { value: 'tempo', label: '节奏' }, { value: 'style', label: '风格' }]

export function IdeasTab({ ws }) {
  const [category, setCategory] = useState('')
  const [query, setQuery] = useState('')
  const ideas = ws.ideas ?? []
  const needle = query.trim().toLowerCase()
  const visible = ideas.filter((idea) => (!category || idea.category === category) && (!needle || `${idea.title} ${idea.body}`.toLowerCase().includes(needle)))

  return h('div', { className: 'page ideas-page' },
    h('header', { className: 'page-head' }, h('div', null, h('h1', null, '灵感'), h('p', null, '现成的镜头、节奏与风格片段，挑一句放进提示词，再按你的想法修改。'))),
    h('div', { className: 'toolbar' },
      h(Pills, { label: '灵感分类', value: category, compact: true, options: IDEA_CATEGORIES.map((entry) => ({ ...entry, label: `${entry.label}${entry.value ? ` ${ideas.filter((idea) => idea.category === entry.value).length}` : ''}` })), onChange: setCategory }),
      h('span', { className: 'push' }),
      h(SearchInput, { value: query, onChange: setQuery, placeholder: '搜索关键词', label: '搜索灵感' })),
    visible.length
      ? h('div', { className: 'idea-grid' }, visible.map((idea) => h('article', { key: idea.id, className: 'idea-card' },
          h('div', { className: 'idea-head' }, h('h2', null, idea.title), h('span', { className: 'idea-meta' }, [CATEGORY_LABEL[idea.category] ?? idea.category, idea.bestFor === 'image' ? '图片' : '视频'].filter(Boolean).join(' · '))),
          h('p', null, idea.body),
          h('div', { className: 'idea-foot' }, h(Button, { variant: 'primary', icon: 'spark', onClick: () => ws.seedBench({ mode: idea.bestFor === 'image' ? 'img' : 'vid', appendText: idea.body }) }, '放进工作台')))))
      : h(EmptyState, { icon: 'bulb', title: '没有匹配的灵感', hint: '换个关键词或分类再试。', action: h(Button, { onClick: () => { setCategory(''); setQuery('') } }, '清除筛选') }),
  )
}

export function FavoritesTab({ ws }) {
  const [kind, setKind] = useState('')
  const [folder, setFolder] = useState('')
  const [items, setItems] = useState([])
  const [folders, setFolders] = useState([])
  const [loading, setLoading] = useState(true)
  const [playing, setPlaying] = useState(null)
  const [adding, setAdding] = useState(false)
  const [newName, setNewName] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [regen, setRegen] = useState(null)

  const reload = async (nextKind = kind) => {
    setLoading(true)
    setError('')
    try {
      const body = await ws.api.favorites({ kind: nextKind })
      setItems(body.items ?? [])
      setFolders(body.folders ?? [])
    } catch (failure) {
      setError(String(failure?.message ?? failure))
      setItems([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { reload(kind) }, [kind, ws.favTick])

  const visible = items.filter((work) => !folder || (folder === '__none' ? !work.folder : work.folder === folder))
  const addFolder = async () => {
    const name = newName.trim()
    if (!name) { setAdding(false); return }
    try {
      await ws.api.createFolder(name)
      setNewName('')
      setAdding(false)
      await reload()
    } catch (failure) {
      setError(String(failure?.message ?? failure))
    }
  }
  const favorite = (work) => ws.toggleFavorite(work).catch((failure) => setError(String(failure?.message ?? failure)))
  const makeVideo = (work) => ws.seedBench({ mode: 'vid', prompt: work.prompt, firstFrame: { value: work.id, url: posterUrl(work), name: work.prompt } })

  return h('div', { className: 'page favorites-page' },
    h('header', { className: 'page-head' }, h('div', null, h('h1', null, '收藏'), h('p', null, '按文件夹整理要复用的视频和图片。收藏只做标记，不会移动或复制文件。'))),
    h('div', { className: 'fav-layout' },
      h('aside', { className: 'folder-list', 'aria-label': '收藏文件夹' },
        h('button', { type: 'button', className: 'folder-item', 'aria-pressed': String(folder === ''), onClick: () => setFolder('') }, h(Icon, { name: 'star', size: 15 }), '全部'),
        folders.filter((name) => name !== '未分组').map((name) => h('button', { key: name, type: 'button', className: 'folder-item', 'aria-pressed': String(folder === name), onClick: () => setFolder(name) }, h(Icon, { name: 'folder', size: 15 }), name)),
        h('button', { type: 'button', className: 'folder-item', 'aria-pressed': String(folder === '__none'), onClick: () => setFolder('__none') }, h(Icon, { name: 'folder', size: 15 }), '未分组'),
        adding
          ? h('div', { className: 'folder-new' }, h(Input, { label: '文件夹名', value: newName, placeholder: '文件夹名', autoFocus: true, onChange: setNewName, onKeyDown: (event) => { if (event.key === 'Enter') addFolder(); if (event.key === 'Escape') { setAdding(false); setNewName('') } } }), h(Button, { variant: 'primary', onClick: addFolder }, '创建'))
          : h(Button, { variant: 'quiet', icon: 'plus', className: 'folder-add', onClick: () => setAdding(true) }, '新建文件夹')),
      h('div', { className: 'fav-content' },
        h('div', { className: 'toolbar' }, h(Pills, { label: '收藏类型', value: kind, compact: true, options: [{ value: '', label: '全部' }, { value: 'video', label: '视频' }, { value: 'prompt', label: '图片' }], onChange: setKind })),
        error ? h(Notice, { tone: 'error' }, error) : null,
        notice ? h(Notice, { tone: 'success' }, notice) : null,
        loading ? h('div', { className: 'list-foot' }, h(Spinner, { label: '读取收藏' }), '正在读取…')
          : visible.length
            ? h('div', { className: 'work-grid' }, visible.map((work) => h(WorkCard, {
                key: work.id, work, onPlay: setPlaying, onOpen: setPlaying, onAddClip: ws.addClip, onMakeVideo: makeVideo, onRegen: (work) => { setNotice(''); setRegen(work) }, onFavorite: favorite,
              })))
            : h(EmptyState, { icon: 'star', title: folder ? '这个文件夹还没有收藏' : '还没有收藏', hint: '在作品卡片上点星标，就能把它收进这里。', action: h(Button, { onClick: () => ws.setTab('work') }, '去作品') }))),
    playing ? h(PreviewPortal, { work: playing, onClose: () => setPlaying(null) }) : null,
    regen ? h(RegenerateDialog, {
      key: regen.id, work: regen, caps: ws.caps?.models ?? {}, onClose: () => setRegen(null),
      onSubmit: async (work, prompt) => {
        await ws.generate(regeneratePayload(work, prompt))
        setNotice('已提交重新生成任务，完成后会出现在作品里。')
      },
    }) : null,
  )
}

export function AssetPicker({ works, onPick, onClose }) {
  return h(Modal, { title: '添加片段', onClose, className: 'sheet-picker', footer: h(Button, { onClick: onClose }, '关闭') },
    works.length
      ? h('div', { className: 'pick-grid' }, works.map((work) => h('button', { key: work.id, type: 'button', className: 'pick-item', onClick: () => onPick(work) },
          h(Thumb, { work }), h('span', { className: 'pick-title' }, work.prompt || '无提示词'), h('span', { className: 'pick-meta' }, `${durationText(work.durationSec ?? work.params?.duration) || '长度未知'} · ${dayText(work.createdAt)}`))))
      : h(EmptyState, { icon: 'film', title: '还没有可用片段', hint: '先在工作台生成一段视频。' }))
}
