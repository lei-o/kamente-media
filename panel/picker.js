/**
 * Asset picker: choose one of the produced works as a 编排 clip.
 *
 * 参考图 / 首帧 / 尾帧 不走这里了（0.2.40）：那三处点下去直接开系统的文件对话框，
 * 见 `panel/local-file.js`。这里只剩「从作品里再挑一段」——它挑的是已经生成好的
 * 视频片段，本来就该看见缩略图和时长再决定。
 */
import { h } from './runtime.js'
import { Modal, Button, Empty } from './ui.js'
import { Thumb } from './cards.js'
import { badgeText, dayText } from './data.js'

export function AssetPicker({ title, works, onPick, onClose }) {
  return h(
    Modal,
    {
      title,
      onClose,
      footer: [h(Button, { key: 'close', onClick: onClose }, '取消')],
    },
    works.length
      ? works.map((work) =>
          h(
            'button',
            {
              key: work.id,
              class: 'k-pick',
              type: 'button',
              onClick: () => onPick(work),
            },
            h(Thumb, { work, className: 'th' }),
            h('div', { class: 'nm' }, work.prompt || '（无提示词）'),
            h('div', { class: 'dd' }, `${badgeText(work)} · ${dayText(work.createdAt)}`),
          ),
        )
      : h('div', { style: { gridColumn: '1 / -1' } }, h(Empty, { icon: 'empty', title: '没有可选的素材', hint: '先在工作台生成一个' })),
  )
}
