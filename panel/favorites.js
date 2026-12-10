/**
 * 收藏 — folders on the left, the stored clips / prompt works on the right.
 * Read-only per UI-SPEC §1: a favorite never edits the work, it just links back
 * to it (播放 / 加入编排 / 用这张做视频).
 */
import { h, frag, useState, useEffect } from './runtime.js'
import { Icon, Empty, Button } from './ui.js'
import { WorkCard } from './cards.js'
import { PreviewPortal } from './overlay.js'

export function FavoritesTab({ ws }) {
  const client = ws.api
  const [folder, setFolder] = useState('')
  const [kind, setKind] = useState('video')
  const [playing, setPlaying] = useState(null)
  const [newFolder, setNewFolder] = useState(null)
  const [items, setItems] = useState([])
  const [folders, setFolders] = useState([])
  const [loading, setLoading] = useState(true)

  const load = async (nextKind = kind) => {
    setLoading(true)
    try {
      const body = await client.favorites({ kind: nextKind })
      setItems(body.items ?? [])
      setFolders(body.folders ?? [])
    } catch {
      setItems([])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load(kind)
  }, [kind])

  const visible = items.filter((work) => {
    if (!folder) return true
    if (folder === '__none') return !work.folder
    return work.folder === folder
  })

  const createFolder = async (name) => {
    const value = String(name ?? '').trim()
    if (!value) {
      setNewFolder(null)
      return
    }
    await client.createFolder(value)
    setNewFolder(null)
    load()
  }

  const folderButton = (label, value, iconName, current) =>
    h(
      'button',
      {
        key: value || 'all',
        type: 'button',
        'aria-current': String(current === value),
        onClick: () => setFolder(value),
      },
      h(Icon, { name: iconName }),
      label,
    )

  return frag([
    h(
      'div',
      { class: 'fav' },
      h(
        'div',
        { class: 'folders' },
        folderButton('全部', '', 'star', folder),
        folders
          .filter((name) => name !== '未分组')
          .map((name) => folderButton(name, name, 'folder', folder)),
        folderButton('未分组', '__none', 'folder', folder),
        newFolder === null
          ? h(
              'button',
              { type: 'button', onClick: () => setNewFolder('') },
              h(Icon, { name: 'plus' }),
              '新建文件夹',
            )
          : h(
              'div',
              { class: 'k-newfolder' },
              h('input', {
                class: 'inp',
                autoFocus: true,
                placeholder: '文件夹名',
                'aria-label': '文件夹名',
                value: newFolder,
                onChange: (event) => setNewFolder(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === 'Enter') createFolder(newFolder)
                  if (event.key === 'Escape') setNewFolder(null)
                },
              }),
              h('button', { class: 'btn', type: 'button', onClick: () => createFolder(newFolder) }, '建'),
            ),
      ),
      h(
        'div',
        null,
        h(
          'div',
          { class: 'row', style: { marginBottom: '10px' } },
          h(
            'div',
            { class: 'seg', role: 'group', 'aria-label': '类型' },
            [
              { value: 'video', label: '视频' },
              { value: 'prompt', label: '提示词' },
            ].map((entry) =>
              h(
                'button',
                {
                  key: entry.value,
                  type: 'button',
                  'aria-pressed': String(kind === entry.value),
                  onClick: () => setKind(entry.value),
                },
                entry.label,
              ),
            ),
          ),
        ),
        loading
          ? h('div', { class: 'hint' }, '读取中…')
          : visible.length === 0
            ? h(Empty, {
                icon: 'star',
                title: '这个文件夹还没有收藏',
                hint: folder === '__none' ? '在作品卡片上点星标即可收藏' : '',
                action: h(Button, { class: 'btn', onClick: () => ws.setTab('work') }, '去作品'),
              })
            : h(
                'div',
                { class: 'grid' },
                visible.map((work) =>
                  h(WorkCard, {
                    key: work.id,
                    work,
                    onPlay: setPlaying,
                    onOpen: setPlaying,
                    onAddClip: ws.addClip,
                    onMakeVideo: (target) =>
                      ws.seedBench({ mode: 'vid', prompt: target.prompt, firstFrame: target.id }),
                    onRegen: (target) =>
                      ws.seedBench({
                        mode: target.kind === 'image' ? 'img' : 'vid',
                        prompt: target.prompt,
                        params: { ...target.params },
                      }),
                    onFavorite: (target) => {
                      ws.toggleFavorite(target)
                      load()
                    },
                  }),
                ),
              ),
      ),
    ),
    playing ? h(PreviewPortal, { work: playing, onClose: () => setPlaying(null) }) : null,
  ])
}
