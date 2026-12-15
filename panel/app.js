// Kmedia workspace shell: five persistent views under a right-aligned top nav.
import { h, useEffect } from './runtime.js'
import { useWorkspace } from './store.js'
import { Icon, IconSprite, Spinner, Button } from './ui.js'
import { Workbench } from './workbench.js'
import { WorksTab, FavoritesTab, IdeasTab } from './works.js'
import { SettingsTab } from './settings.js'
import { useUpdate, UpdateSheet } from './update.js'

const NAV = [
  { id: 'bench', label: '工作台', icon: 'bench' },
  { id: 'work', label: '作品', icon: 'image' },
  { id: 'insp', label: '灵感', icon: 'bulb' },
  { id: 'fav', label: '收藏', icon: 'star' },
]

export function App({ initialTab = 'bench', initialMode = 'img', initialWorkId = null, theme = 'dark' } = {}) {
  const ws = useWorkspace({ initialTab, initialMode, initialWorkId })
  const update = useUpdate(ws.api)
  const missingKey = ws.phase === 'ready' && !ws.key?.configured

  useEffect(() => {
    if (missingKey) ws.setTab('set')
  }, [missingKey])

  const root = (children) => h('div', { className: 'kc-root', 'data-theme': theme }, h(IconSprite), children)

  if (ws.phase === 'loading') {
    return root(h('div', { className: 'boot' }, h(Spinner, { label: '读取配置' }), h('span', null, '正在打开工作台…')))
  }
  if (ws.phase === 'error') {
    return root(
      h('div', { className: 'boot' },
        h('div', { className: 'boot-title' }, '没有连接到本地服务'),
        h('div', { className: 'boot-text' }, ws.error ?? '请确认 DeepSeek Harness 仍在运行。'),
        h(Button, { variant: 'primary', onClick: ws.bootstrap }, '重试')),
    )
  }

  const views = [
    ['work', h(WorksTab, { ws })],
    ['bench', h(Workbench, { ws })],
    ['insp', h(IdeasTab, { ws })],
    ['fav', h(FavoritesTab, { ws })],
    ['set', h(SettingsTab, { ws, update })],
  ]

  return root(
    h('div', { className: 'shell' },
      h('header', { className: 'topbar' },
        h('nav', { className: 'nav', 'aria-label': 'Kmedia 导航' },
          NAV.map((entry) => h('button', {
            key: entry.id, type: 'button', className: 'nav-item', 'aria-current': ws.tab === entry.id ? 'page' : undefined,
            onClick: () => ws.setTab(entry.id),
          }, h(Icon, { name: entry.icon, size: 16 }), h('span', null, entry.label))),
          h('button', { type: 'button', className: 'nav-item', 'aria-current': ws.tab === 'set' ? 'page' : undefined, onClick: () => ws.setTab('set') },
            h(Icon, { name: 'gear', size: 16 }), h('span', null, '设置')),
        ),
      ),
      h('main', { className: 'main' },
        missingKey && ws.tab !== 'set'
          ? h('div', { className: 'key-banner', role: 'status' }, h('span', null, '还没有配置 API Key，暂时不能生成。'), h(Button, { variant: 'primary', onClick: () => ws.setTab('set') }, '去设置'))
          : null,
        views.map(([id, view]) => h('section', { key: id, className: `view view-${id}`, hidden: ws.tab !== id, 'aria-label': id === 'set' ? '设置' : undefined }, view)),
      ),
    ),
    update.open ? h(UpdateSheet, { update, onClose: () => update.setOpen(false) }) : null,
  )
}
