/**
 * Kmedia — the React workspace.
 *
 * Shell: the design's five-tab strip (作品 / 工作台 / 灵感 / 收藏 / 设置) and one
 * panel body. Each tab keeps its own state because every view stays mounted;
 * switching tabs never loses a prompt, a clip list or a running task.
 */
import { h, useEffect } from './runtime.js'
import { useWorkspace } from './store.js'
import { Icon, IconSprite, Spinner, Button } from './ui.js'
import { WorksTab } from './works.js'
import { BenchTab } from './bench.js'
import { IdeasTab } from './ideas.js'
import { FavoritesTab } from './favorites.js'
import { SettingsTab } from './settings-tab.js'
import { useUpdate, VersionChip, UpdateSheet } from './update.js'

const TABS = [
  { id: 'work', label: '作品', icon: 'film' },
  { id: 'bench', label: '工作台', icon: 'bench' },
  { id: 'insp', label: '灵感', icon: 'star' },
  { id: 'fav', label: '收藏', icon: 'folder' },
  { id: 'set', label: '设置', icon: 'gear' },
]

export function App({ initialTab = 'work', initialMode = 'img', initialWorkId = null, theme = 'dark' } = {}) {
  const ws = useWorkspace({ initialTab, initialMode, initialWorkId })
  const update = useUpdate(ws.api)

  // Without a key the panel lands on 设置 with a banner (UI-SPEC §8).
  const missingKey = ws.phase === 'ready' && !(ws.key && ws.key.configured)
  useEffect(() => {
    if (missingKey) ws.setTab('set')
  }, [ws.phase])

  // The design's tokens live under `.kc-root`; everything the panel renders sits
  // inside it, so none of these generic variable names leak into the host page.
  const shell = (children) => h('div', { className: 'kc-root', 'data-theme': theme }, h(IconSprite), children)

  if (ws.phase === 'loading') {
    return shell(
      h(
        'div',
        { class: 'k-boot' },
        h(Spinner, { label: '读取配置' }),
        h('span', null, '读取配置…'),
      ),
    )
  }

  if (ws.phase === 'error') {
    return shell(
      h(
        'div',
        { class: 'k-boot' },
        h('div', { class: 'k-boot-t' }, '本地服务没有响应'),
        h('div', { class: 'k-muted' }, ws.error ?? ''),
        h(Button, { onClick: () => ws.bootstrap() }, '重试'),
      ),
    )
  }

  return shell(
    h(
      'div',
      { class: 'panel' },
      h(
        'div',
        { class: 'panel-head' },
        h(VersionChip, { update, onOpen: () => update.setOpen(true) }),
        h(
          'div',
          { class: 'tabs', role: 'tablist', 'aria-label': 'Kmedia' },
          TABS.map((entry) =>
            h(
              'button',
              {
                key: entry.id,
                class: 'tab',
                type: 'button',
                role: 'tab',
                'aria-selected': String(ws.tab === entry.id),
                onClick: () => ws.setTab(entry.id),
              },
              h(Icon, { name: entry.icon }),
              entry.label,
            ),
          ),
        ),
      ),
      missingKey
        ? h(
            'div',
            { class: 'k-banner' },
            h('span', null, '还没有配置 API Key'),
            h(
              'button',
              {
                class: 'btn',
                type: 'button',
                onClick: () => ws.setTab('set'),
              },
              '去设置',
            ),
          )
        : null,
      h(
        'div',
        { class: 'views' },
        h(
          'section',
          { class: `view${ws.tab === 'work' ? ' is-on' : ''}`, role: 'tabpanel', 'aria-hidden': String(ws.tab !== 'work') },
          h(WorksTab, { ws }),
        ),
        h(
          'section',
          // view-bench: 工作台要占满可视高度——结果在上、输入框贴底（见 extra.css）。
          { class: `view view-bench${ws.tab === 'bench' ? ' is-on' : ''}`, role: 'tabpanel', 'aria-hidden': String(ws.tab !== 'bench') },
          h(BenchTab, { ws }),
        ),
        h(
          'section',
          { class: `view${ws.tab === 'insp' ? ' is-on' : ''}`, role: 'tabpanel', 'aria-hidden': String(ws.tab !== 'insp') },
          h(IdeasTab, { ws }),
        ),
        h(
          'section',
          { class: `view${ws.tab === 'fav' ? ' is-on' : ''}`, role: 'tabpanel', 'aria-hidden': String(ws.tab !== 'fav') },
          h(FavoritesTab, { ws }),
        ),
        h(
          'section',
          { class: `view${ws.tab === 'set' ? ' is-on' : ''}`, role: 'tabpanel', 'aria-hidden': String(ws.tab !== 'set') },
          h(SettingsTab, { ws }),
        ),
      ),
      update.open ? h(UpdateSheet, { update, onClose: () => update.setOpen(false) }) : null,
    ),
  )
}
